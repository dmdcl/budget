// Firestore adapter tests (js/firestore-repository.js) and the A1c migration
// (js/migration.js) on the Firestore emulator with the real rules, plus the
// emulator-only seed script. js/
// imports 'firebase/firestore' by bare name (the browser maps it to the CDN);
// tests/resolve-firebase.mjs, preloaded by npm test, maps it to node_modules.
// Run from firebase/: npm test. Test files run one at a time: they share the
// emulator and each one clears it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { createBackup } from '../../js/backup.js';
import { createFirestoreRepository, PRINCIPAL_ID as P } from '../../js/firestore-repository.js';
import { finishMigration, migrateAll, migrationReport, runMigration, verifyBackup } from '../../js/migration.js';
import { legacyMovements, totals } from '../scripts/seed.mjs';

const FIREBASE_DIR = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-dirgocloud',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
  });
});
after(() => env.cleanup());
// Fake UIDs only. alice is on the allowlist; bob's data is someone else's;
// carol is not on the allowlist.
beforeEach(async () => {
  await env.clearFirestore();
  await seed('allowlist/alice', { note: 'test' });
});

// Writes or reads a document with the rules disabled (setup and checks).
const seed = (path, data) => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), path), data));
async function stored(path) {
  let data;
  await env.withSecurityRulesDisabled(async (ctx) => {
    data = (await getDoc(doc(ctx.firestore(), path))).data();
  });
  return data;
}

// The app's repository for `uid`, signed in as `as` (the same user by default).
const repoFor = (uid, as = uid) => createFirestoreRepository(env.authenticatedContext(as).firestore(), uid);

// Polls until check() returns something truthy (listeners are asynchronous).
async function waitFor(check, timeout = 5000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out waiting for the listener');
    await sleep(20);
  }
}

// Migration states, seeded with the rules off (P = the Principal account id).
const ACCOUNT = `users/alice/accounts/${P}`;
const MARKER = 'users/alice/settings/migration';
const EMPTY_ACCOUNT = { name: 'Principal', kind: 'debit', opening: 0, balance: 0, archived: false, lastTxId: null };
async function seedDone({ opening = 0, balance = 0 } = {}) {
  await seed(MARKER, {
    state: 'done', accountId: P, backupSha256: 'a'.repeat(64), startedAt: new Date('2026-12-01T12:00:00Z'),
    doneAt: new Date('2026-12-01T12:05:00Z'), migratedCount: 0, migratedSum: balance - opening,
  });
  await seed(ACCOUNT, { ...EMPTY_ACCOUNT, opening, balance });
}
// Old-shape movements (before accounts), like the seed script writes.
async function seedOld(count) {
  const all = legacyMovements({ count, months: 3, today: '2026-11-22' });
  await env.withSecurityRulesDisabled(async (ctx) => {
    for (const { id, data } of all) await setDoc(doc(ctx.firestore(), `users/alice/transactions/${id}`), data);
  });
  return totals(all);
}
// Everything the rehearsal reports, read with the rules off.
async function snapshot() {
  let out;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const repo = createFirestoreRepository(ctx.firestore(), 'alice');
    const { transactions, accounts, settings } = await repo.exportData();
    const sum = (f) => transactions.reduce((s, t) => s + f(t), 0);
    const account = accounts.find((a) => a.id === P);
    out = {
      count: transactions.length,
      old: transactions.filter((t) => !('accountId' in t)).length,
      income: sum((t) => (t.type === 'income' ? t.amount : 0)),
      expense: sum((t) => (t.type === 'expense' ? t.amount : 0)),
      sumDelta: sum((t) => t.delta ?? 0),
      opening: account?.opening ?? null,
      balance: account?.balance ?? null,
      state: settings.find((d) => d.id === 'migration')?.state ?? 'none',
    };
  });
  return out;
}
const backupText = async (repo, uid = 'alice') => (await createBackup(repo, uid)).text;

describe('transactions', () => {
  test('add, update and delete move the Principal balance in the same batch and store only the model fields', async () => {
    await seedDone({ opening: 100000, balance: 100000 });
    const repo = repoFor('alice');
    const id = await repo.addTransaction(
      { date: '2026-11-21', type: 'expense', amount: 12550, accountId: P, id: 'ui-only', extra: true });
    assert.deepEqual(await stored(`users/alice/transactions/${id}`), {
      date: '2026-11-21', type: 'expense', amount: 12550, categoryId: null, description: '', accountId: P, delta: -12550,
    });
    assert.deepEqual(await stored(ACCOUNT), { ...EMPTY_ACCOUNT, opening: 100000, balance: 87450, lastTxId: id });

    let previous = { id, accountId: P, delta: -12550 };
    await repo.updateTransaction(id, { date: '2026-11-22', type: 'income', amount: 100, description: 'Venta', ui: 1 }, previous);
    assert.deepEqual(await stored(`users/alice/transactions/${id}`), {
      date: '2026-11-22', type: 'income', amount: 100, categoryId: null, description: 'Venta', accountId: P, delta: 100,
    });
    assert.equal((await stored(ACCOUNT)).balance, 100100);

    previous = { id, accountId: P, delta: 100 };
    await repo.updateTransaction(id, { date: '2026-11-22', type: 'income', amount: 100, description: 'Otra' }, previous);
    assert.equal((await stored(`users/alice/transactions/${id}`)).description, 'Otra');
    assert.equal((await stored(ACCOUNT)).balance, 100100);

    await repo.deleteTransaction(id, previous);
    assert.equal(await stored(`users/alice/transactions/${id}`), undefined);
    assert.equal((await stored(ACCOUNT)).balance, 100000);
  });

  test('a stale edit is rejected and leaves the balance as it was', async () => {
    await seedDone({ opening: 0, balance: -12550 });
    await seed('users/alice/transactions/t1',
      { date: '2026-11-21', type: 'expense', amount: 12550, categoryId: null, description: '', accountId: P, delta: -12550 });
    const stale = { id: 't1', accountId: P, delta: -10000 }; // another device changed it since
    await assert.rejects(repoFor('alice').updateTransaction('t1',
      { date: '2026-11-21', type: 'expense', amount: 15100 }, stale), (err) => err.code === 'permission-denied');
    assert.equal((await stored(ACCOUNT)).balance, -12550);
    assert.equal((await stored('users/alice/transactions/t1')).amount, 12550);
  });

  test('watchTransactions sends the month newest first, then every change, until unsubscribed', async () => {
    await seedDone();
    const v2 = (date, type, amount) =>
      ({ date, type, amount, categoryId: null, description: '', accountId: P, delta: type === 'income' ? amount : -amount });
    await seed('users/alice/transactions/oct31', v2('2026-10-31', 'expense', 1));
    await seed('users/alice/transactions/nov01', v2('2026-11-01', 'expense', 2));
    await seed('users/alice/transactions/nov30', v2('2026-11-30', 'income', 3));
    await seed('users/alice/transactions/dec01', v2('2026-12-01', 'expense', 4));
    const repo = repoFor('alice');
    const lists = [];
    const errors = [];
    const unsubscribe = repo.watchTransactions('2026-11', (items) => lists.push(items), (err) => errors.push(err));

    const first = await waitFor(() => lists[0]);
    assert.deepEqual(first, [{ id: 'nov30', ...v2('2026-11-30', 'income', 3) }, { id: 'nov01', ...v2('2026-11-01', 'expense', 2) }]);

    const added = await repo.addTransaction({ date: '2026-11-15', type: 'expense', amount: 500, accountId: P });
    await waitFor(() => lists.at(-1).some((t) => t.id === added));
    await repo.updateTransaction(added, { date: '2026-11-15', type: 'expense', amount: 700 }, { accountId: P, delta: -500 });
    await waitFor(() => lists.at(-1).some((t) => t.id === added && t.amount === 700));
    await repo.deleteTransaction('nov01', first[1]);
    await waitFor(() => !lists.at(-1).some((t) => t.id === 'nov01'));
    assert.deepEqual(lists.at(-1).map((t) => t.id), ['nov30', added]);

    unsubscribe();
    const seen = lists.length;
    await repo.addTransaction({ date: '2026-11-16', type: 'expense', amount: 600, accountId: P });
    await sleep(300);
    assert.equal(lists.length, seen, 'no lists after unsubscribing');
    assert.deepEqual(errors, []);
    // Seeded movements bypass the balance; only the repository's writes move it.
    assert.equal((await stored(ACCOUNT)).balance, -500 - 200 + 2 - 600);
  });

  test('watchTransactions reads old-shape movements with accountId and delta null', async () => {
    await seed('users/alice/transactions/old', { date: '2026-11-02', type: 'expense', amount: 300 });
    const lists = [];
    const unsubscribe = repoFor('alice').watchTransactions('2026-11', (items) => lists.push(items), () => {});
    assert.deepEqual(await waitFor(() => lists[0]), [{
      id: 'old', date: '2026-11-02', type: 'expense', amount: 300, categoryId: null, description: '', accountId: null, delta: null,
    }]);
    unsubscribe();
  });

  test('watchTransactions reports permission-denied off the allowlist or for another user', async () => {
    // The UI turns this error into "Cuenta no autorizada." and signs out.
    for (const repo of [repoFor('carol'), repoFor('bob', 'alice')]) {
      const errors = [];
      const unsubscribe = repo.watchTransactions('2026-11', () => errors.push('unexpected data'), (err) => errors.push(err));
      const err = await waitFor(() => errors[0]);
      assert.equal(err.code, 'permission-denied');
      unsubscribe();
    }
  });
});

describe('accounts and the migration marker', () => {
  test('watchAccount follows the balance; adjustBalance moves opening and balance together', async () => {
    await seedDone({ opening: 50000, balance: 20000 });
    const repo = repoFor('alice');
    const seen = [];
    const unsubscribe = repo.watchAccount(P, (a) => seen.push(a), (err) => seen.push(err));
    await waitFor(() => seen[0]);
    await repo.adjustBalance(P, -1500);
    const last = await waitFor(() => seen.at(-1).balance === 18500 && seen.at(-1));
    assert.deepEqual(last, { id: P, ...EMPTY_ACCOUNT, opening: 48500, balance: 18500 });
    unsubscribe();
    assert.equal((await repo.getAccount(P)).opening, 48500);
  });

  test('watchMigration reports none, then running and done; permission-denied for another user', async () => {
    const states = [];
    const unsubscribe = repoFor('alice').watchMigration((m) => states.push(m.state), (err) => states.push(err.code));
    await waitFor(() => states[0] === 'none');
    await repoFor('alice').startMigration({ backupSha256: 'b'.repeat(64) });
    await waitFor(() => states.at(-1) === 'running');
    await repoFor('alice').finishMigration({ accountId: P, opening: 0, balance: 0, migratedCount: 0, migratedSum: 0 });
    await waitFor(() => states.at(-1) === 'done');
    unsubscribe();
    assert.deepEqual(await repoFor('alice').getMigration(), { state: 'done', accountId: P, migratedCount: 0, migratedSum: 0 });

    const errors = [];
    const stop = repoFor('alice', 'bob').watchMigration(() => errors.push('unexpected'), (err) => errors.push(err.code));
    assert.equal(await waitFor(() => errors[0]), 'permission-denied');
    stop();
  });
});

describe('exportData (backup)', () => {
  test("returns every one of the user's documents exactly as stored", async () => {
    await seedDone({ opening: 1000, balance: 700 });
    await seed('users/alice/transactions/a',
      { date: '2026-11-02', type: 'expense', amount: 300, categoryId: null, description: '', accountId: P, delta: -300 });
    await seed('users/alice/categories/c1', { name: 'Sueldo', type: 'income', budget: 0 });
    await seed('users/bob/transactions/x', { date: '2026-11-03', type: 'expense', amount: 1 });
    const data = await repoFor('alice').exportData();
    assert.deepEqual(data.accounts, [{ id: P, ...EMPTY_ACCOUNT, opening: 1000, balance: 700 }]);
    assert.deepEqual(data.transactions, [
      { id: 'a', date: '2026-11-02', type: 'expense', amount: 300, categoryId: null, description: '', accountId: P, delta: -300 },
    ]);
    assert.deepEqual(data.categories, [{ id: 'c1', name: 'Sueldo', type: 'income', budget: 0 }]);
    assert.deepEqual(data.settings.map((d) => [d.id, d.state]), [['migration', 'done']]);
  });

  test('fails off the allowlist', async () => {
    await assert.rejects(repoFor('carol').exportData(), (err) => err.code === 'permission-denied');
  });
});

describe('migration (js/migration.js on the emulator)', () => {
  test('verifyBackup accepts a fresh backup of the same account and rejects a stale, edited or foreign one', async () => {
    await seedOld(20);
    const repo = repoFor('alice');
    const text = await backupText(repo);
    const ok = await verifyBackup(repo, 'alice', text);
    assert.equal(ok.ok, true);
    assert.equal(ok.summary.transactions.count, 20);

    const edited = JSON.parse(text);
    edited.data.transactions[0].amount += 1;
    assert.equal((await verifyBackup(repo, 'alice', JSON.stringify(edited))).ok, false);
    assert.match((await verifyBackup(repo, 'bob', text)).reason, /otra cuenta/);
    await seed('users/alice/transactions/extra', { date: '2026-11-20', type: 'expense', amount: 1 });
    assert.match((await verifyBackup(repo, 'alice', text)).reason, /no coincide con tus datos de ahora/);
  });

  test('runMigration moves every old movement to Principal: balance = real balance, opening = real - sum', async () => {
    const before = await seedOld(120);
    const repo = repoFor('alice');
    const { sha256 } = await verifyBackup(repo, 'alice', await backupText(repo));
    const progress = [];
    const report = await runMigration(repo,
      { uid: 'alice', backupSha256: sha256, realBalance: 1234567, batchSize: 50, onProgress: (p) => progress.push(p.done) });
    const net = before.income - before.expense;
    assert.deepEqual(progress, [50, 100, 120]);
    assert.deepEqual(report, { state: 'done', count: 120, all: 120, sum: net, opening: 1234567 - net, balance: 1234567, diff: net, ok: true });
    assert.deepEqual(await snapshot(), {
      count: 120, old: 0, income: before.income, expense: before.expense, sumDelta: net,
      opening: 1234567 - net, balance: 1234567, state: 'done',
    });
  });

  test('runMigration refuses to start if the data changed after the backup', async () => {
    await seedOld(10);
    const repo = repoFor('alice');
    const { sha256 } = await verifyBackup(repo, 'alice', await backupText(repo));
    await seed('users/alice/transactions/late', { date: '2026-11-20', type: 'expense', amount: 1 });
    await assert.rejects(runMigration(repo, { uid: 'alice', backupSha256: sha256, realBalance: 0 }),
      (err) => err.code === 'stale-backup');
    assert.equal((await snapshot()).state, 'none');
  });

  test('an interrupted migration resumes where it stopped', async () => {
    const before = await seedOld(90);
    const repo = repoFor('alice');
    const { sha256 } = await verifyBackup(repo, 'alice', await backupText(repo));
    const stop = new Error('stop');
    await assert.rejects(runMigration(repo, {
      uid: 'alice', backupSha256: sha256, realBalance: 500, batchSize: 40,
      onProgress: ({ done }) => { if (done >= 40) throw stop; },
    }), stop);
    const mid = await snapshot();
    assert.deepEqual([mid.count, mid.old, mid.opening, mid.balance, mid.state], [90, 50, 0, 0, 'running']);
    // Resume (no backup needed once running).
    const report = await runMigration(repo, { uid: 'alice', realBalance: 500, batchSize: 40 });
    assert.equal(report.ok, true);
    assert.equal(report.sum, before.income - before.expense);
    assert.equal(report.opening, 500 - report.sum);
  });

  test('two clients at once count every movement once', async () => {
    const before = await seedOld(150);
    const a = repoFor('alice');
    const b = repoFor('alice');
    const { sha256 } = await verifyBackup(a, 'alice', await backupText(a));
    const [ra, rb] = await Promise.all([
      runMigration(a, { uid: 'alice', backupSha256: sha256, realBalance: 1000, batchSize: 20 }),
      runMigration(b, { uid: 'alice', backupSha256: sha256, realBalance: 1000, batchSize: 20 }),
    ]);
    const net = before.income - before.expense;
    for (const r of [ra, rb]) assert.deepEqual(r, { state: 'done', count: 150, all: 150, sum: net, opening: 1000 - net, balance: 1000, diff: net, ok: true });
  });

  test('a re-run after done changes nothing', async () => {
    await seedOld(30);
    const repo = repoFor('alice');
    const { sha256 } = await verifyBackup(repo, 'alice', await backupText(repo));
    const first = await runMigration(repo, { uid: 'alice', backupSha256: sha256, realBalance: 777 });
    const again = await runMigration(repo, { uid: 'alice', backupSha256: sha256, realBalance: 999 });
    assert.deepEqual(again, first);
    assert.equal((await snapshot()).balance, 777);
  });

  test('migrateAll halves the batch and retries when a batch is rejected', async () => {
    await seedOld(25);
    await repoFor('alice').startMigration({ backupSha256: 'c'.repeat(64) });
    const real = repoFor('alice');
    const sizes = [];
    // Rejects batches over 6, the way a rules limit would.
    const repo = {
      ...real,
      async migrateTransactions(items, accountId) {
        sizes.push(items.length);
        if (items.length > 6) throw Object.assign(new Error('too big'), { code: 'resource-exhausted' });
        return real.migrateTransactions(items, accountId);
      },
    };
    const { done, total } = await migrateAll(repo, { batchSize: 25 });
    assert.deepEqual({ done, total }, { done: 25, total: 25 });
    assert.deepEqual(sizes.slice(0, 3), [25, 12, 6]);
    assert.equal((await snapshot()).old, 0);
  });

  test('finishMigration refuses while old movements remain', async () => {
    await seedOld(5);
    const repo = repoFor('alice');
    await repo.startMigration({ backupSha256: 'd'.repeat(64) });
    await assert.rejects(finishMigration(repo, { realBalance: 0 }), (err) => err.code === 'not-ready');
    assert.equal((await migrationReport(repo)).state, 'running');
  });
});

describe('seed script (emulator only)', () => {
  test('generates a deterministic old-shape mix over the last months, never in the future', () => {
    const today = '2026-11-22';
    const movements = legacyMovements({ count: 1000, months: 12, today });
    assert.deepEqual(movements, legacyMovements({ count: 1000, months: 12, today }));
    assert.equal(new Set(movements.map((m) => m.id)).size, 1000);
    assert.equal(new Set(movements.map((m) => m.data.date.slice(0, 7))).size, 12);
    assert.ok(movements.every((m) => m.data.date >= '2025-12-01' && m.data.date <= today));
    assert.ok(movements.every((m) => Number.isInteger(m.data.amount) && m.data.amount > 0));
    assert.ok(movements.every((m) => !('accountId' in m.data) && !('delta' in m.data)));
    assert.equal(movements.filter((m) => !('description' in m.data)).length, 100);
    const t = totals(movements);
    assert.ok(t.income > 0 && t.expense > 0);
    // Types and amounts don't depend on the date the seed runs.
    assert.deepEqual(totals(legacyMovements({ count: 1000, months: 12, today: '2027-03-05' })), t);
  });

  test('writes through the emulator in commits of up to 500, and refuses a non-local host', async () => {
    const out = execFileSync(process.execPath, ['scripts/seed.mjs', 'alice', '600', '3'], { cwd: FIREBASE_DIR, encoding: 'utf8' });
    const { transactions } = await repoFor('alice').exportData();
    const sum = (type) => transactions.reduce((s, t) => s + (t.type === type ? t.amount : 0), 0);
    const expected = totals(legacyMovements({ count: 600, months: 3, today: '2026-11-22' }));
    assert.deepEqual({ count: transactions.length, income: sum('income'), expense: sum('expense') }, expected);
    assert.ok(transactions.every((t) => !('accountId' in t) && !('delta' in t)));
    assert.match(out, new RegExp(`income ${expected.income} .*expense ${expected.expense} `));

    assert.throws(
      () => execFileSync(process.execPath, ['scripts/seed.mjs', 'alice', '5'], {
        cwd: FIREBASE_DIR,
        stdio: 'pipe',
        env: { ...process.env, FIRESTORE_EMULATOR_HOST: 'example.com:8080' },
      }),
      (err) => err.status === 1 && /Refusing: example\.com:8080 is not a local emulator/.test(String(err.stderr)),
    );
  });
});
