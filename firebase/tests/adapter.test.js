// Firestore adapter tests (js/firestore-repository.js) on the Firestore
// emulator with the real rules, plus the emulator-only seed script. js/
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
import { createFirestoreRepository } from '../../js/firestore-repository.js';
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

describe('transactions', () => {
  test('add, update and delete pass the rules and store only the model fields', async () => {
    const repo = repoFor('alice');
    const id = await repo.addTransaction({ date: '2026-11-21', type: 'expense', amount: 12550, id: 'ui-only', extra: true });
    assert.deepEqual(await stored(`users/alice/transactions/${id}`),
      { date: '2026-11-21', type: 'expense', amount: 12550, categoryId: null, description: '' });
    await repo.updateTransaction(id, { date: '2026-11-22', type: 'income', amount: 100, description: 'Venta', ui: 1 });
    assert.deepEqual(await stored(`users/alice/transactions/${id}`),
      { date: '2026-11-22', type: 'income', amount: 100, categoryId: null, description: 'Venta' });
    await repo.deleteTransaction(id);
    assert.equal(await stored(`users/alice/transactions/${id}`), undefined);
  });

  test('watchTransactions sends the month newest first, then every change, until unsubscribed', async () => {
    await seed('users/alice/transactions/oct31', { date: '2026-10-31', type: 'expense', amount: 1 });
    await seed('users/alice/transactions/nov01', { date: '2026-11-01', type: 'expense', amount: 2 });
    await seed('users/alice/transactions/nov30', { date: '2026-11-30', type: 'income', amount: 3 });
    await seed('users/alice/transactions/dec01', { date: '2026-12-01', type: 'expense', amount: 4 });
    const repo = repoFor('alice');
    const lists = [];
    const errors = [];
    const unsubscribe = repo.watchTransactions('2026-11', (items) => lists.push(items), (err) => errors.push(err));

    const first = await waitFor(() => lists[0]);
    assert.deepEqual(first, [
      { id: 'nov30', date: '2026-11-30', type: 'income', amount: 3, categoryId: null, description: '' },
      { id: 'nov01', date: '2026-11-01', type: 'expense', amount: 2, categoryId: null, description: '' },
    ]);

    const added = await repo.addTransaction({ date: '2026-11-15', type: 'expense', amount: 500 });
    await waitFor(() => lists.at(-1).some((t) => t.id === added));
    await repo.updateTransaction(added, { date: '2026-11-15', type: 'expense', amount: 700 });
    await waitFor(() => lists.at(-1).some((t) => t.id === added && t.amount === 700));
    await repo.deleteTransaction('nov01');
    await waitFor(() => !lists.at(-1).some((t) => t.id === 'nov01'));
    assert.deepEqual(lists.at(-1).map((t) => t.id), ['nov30', added]);

    unsubscribe();
    const seen = lists.length;
    await repo.addTransaction({ date: '2026-11-16', type: 'expense', amount: 600 });
    await sleep(300);
    assert.equal(lists.length, seen, 'no lists after unsubscribing');
    assert.deepEqual(errors, []);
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

describe('categories', () => {
  test('add, list in Spanish order, update and delete', async () => {
    const repo = repoFor('alice');
    const ids = {};
    for (const name of ['Ozono', 'Árbol', 'Ñame', 'Avión', 'Nube']) {
      ids[name] = await repo.addCategory({ name, type: 'expense' });
    }
    // Spanish order: Á sorts with A, Ñ between N and O (code points would put both last).
    assert.deepEqual((await repo.listCategories()).map((c) => c.name), ['Árbol', 'Avión', 'Nube', 'Ñame', 'Ozono']);
    assert.deepEqual(await stored(`users/alice/categories/${ids.Nube}`), { name: 'Nube', type: 'expense', budget: 0 });
    await repo.updateCategory(ids.Nube, { name: 'Comida', type: 'expense', budget: 400000, id: 'ui-only' });
    assert.deepEqual(await stored(`users/alice/categories/${ids.Nube}`), { name: 'Comida', type: 'expense', budget: 400000 });
    await repo.deleteCategory(ids.Nube);
    assert.equal((await repo.listCategories()).length, 4);
  });
});

describe('exportData (backup)', () => {
  test("returns every one of the user's documents exactly as stored", async () => {
    await seed('users/alice/transactions/a', { date: '2026-11-02', type: 'expense', amount: 300 });
    await seed('users/alice/transactions/b',
      { date: '2026-11-01', type: 'income', amount: 900, categoryId: 'c1', description: 'Sueldo' });
    await seed('users/alice/categories/c1', { name: 'Sueldo', type: 'income', budget: 0 });
    await seed('users/bob/transactions/x', { date: '2026-11-03', type: 'expense', amount: 1 });
    const data = await repoFor('alice').exportData();
    const byId = (list) => [...list].sort((p, q) => (p.id < q.id ? -1 : 1));
    assert.deepEqual({ ...data, transactions: byId(data.transactions) }, {
      accounts: [],
      transactions: [
        { id: 'a', date: '2026-11-02', type: 'expense', amount: 300 },
        { id: 'b', date: '2026-11-01', type: 'income', amount: 900, categoryId: 'c1', description: 'Sueldo' },
      ],
      categories: [{ id: 'c1', name: 'Sueldo', type: 'income', budget: 0 }],
      settings: [],
    });
  });

  test('fails off the allowlist', async () => {
    await assert.rejects(repoFor('carol').exportData(), (err) => err.code === 'permission-denied');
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
