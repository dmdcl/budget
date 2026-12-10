// Firestore rules tests for the budget app, run on the Firestore emulator.
// Run from firebase/: npm test. The script passes the system Node's full path
// because the standalone firebase binary puts its own Node 20 first on PATH.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const TX = { date: '2026-11-21', type: 'expense', amount: 12550, categoryId: 'food', description: 'Súper' };
const CATEGORY = { name: 'Comida', type: 'expense', budget: 400000 };

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-dirgocloud',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
  });
});
after(() => env.cleanup());
// Fake UIDs only. alice and bob are on the allowlist; carol is not.
beforeEach(async () => {
  await env.clearFirestore();
  await seed('allowlist/alice', { note: 'test' });
  await seed('allowlist/bob', { note: 'test' });
});

// Firestore as a signed-in user (uid) or signed out (no uid).
const db = (uid) => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();

// Writes a document with the rules disabled (test setup).
const seed = (path, data) =>
  env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), path), data));

const monthQuery = (firestore, uid) =>
  query(
    collection(firestore, 'users', uid, 'transactions'),
    where('date', '>=', '2026-11-01'),
    where('date', '<=', '2026-11-31'),
    orderBy('date', 'desc'),
  );

describe('owner', () => {
  test('can create, read, update and delete a transaction', async () => {
    const ref = doc(db('alice'), 'users/alice/transactions/t1');
    await assertSucceeds(setDoc(ref, TX));
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(updateDoc(ref, { amount: 9900 }));
    await assertSucceeds(setDoc(ref, { ...TX, type: 'income' })); // full replace, as the repository does
    await assertSucceeds(deleteDoc(ref));
  });

  test('can create, read, update and delete a category', async () => {
    const ref = doc(db('alice'), 'users/alice/categories/c1');
    await assertSucceeds(setDoc(ref, CATEGORY));
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(updateDoc(ref, { budget: 0 }));
    await assertSucceeds(setDoc(ref, { ...CATEGORY, name: 'Súper' })); // full replace
    await assertSucceeds(deleteDoc(ref));
  });

  test('can save a transaction without the optional fields, or with no category', async () => {
    const alice = db('alice');
    await assertSucceeds(setDoc(doc(alice, 'users/alice/transactions/t1'), { date: TX.date, type: 'income', amount: 1 }));
    await assertSucceeds(setDoc(doc(alice, 'users/alice/transactions/t2'), { ...TX, categoryId: null, description: '' }));
  });

  test('can list one month of transactions, newest first', async () => {
    await seed('users/alice/transactions/t1', TX);
    await seed('users/alice/transactions/t2', { ...TX, date: '2026-11-02' });
    await seed('users/alice/transactions/t3', { ...TX, date: '2026-10-31' });
    const snap = await assertSucceeds(getDocs(monthQuery(db('alice'), 'alice')));
    assert.deepEqual(snap.docs.map((d) => d.id), ['t1', 't2']);
  });
});

describe('isolation', () => {
  test('signed-out users can not read or write', async () => {
    await seed('users/alice/transactions/t1', TX);
    const anon = db();
    await assertFails(getDoc(doc(anon, 'users/alice/transactions/t1')));
    await assertFails(getDocs(collection(anon, 'users/alice/categories')));
    await assertFails(setDoc(doc(anon, 'users/alice/transactions/t2'), TX));
  });

  test("another user can not read, list, write or delete the owner's data", async () => {
    await seed('users/alice/transactions/t1', TX);
    await seed('users/alice/categories/c1', CATEGORY);
    const bob = db('bob');
    await assertFails(getDoc(doc(bob, 'users/alice/transactions/t1')));
    await assertFails(getDocs(monthQuery(bob, 'alice')));
    await assertFails(setDoc(doc(bob, 'users/alice/transactions/t2'), TX));
    await assertFails(updateDoc(doc(bob, 'users/alice/transactions/t1'), { amount: 1 }));
    await assertFails(deleteDoc(doc(bob, 'users/alice/transactions/t1')));
    await assertFails(getDocs(collection(bob, 'users/alice/categories')));
    await assertFails(setDoc(doc(bob, 'users/alice/categories/c2'), CATEGORY));
    await assertFails(deleteDoc(doc(bob, 'users/alice/categories/c1')));
  });

  test('the users/{uid} document and any other path are denied', async () => {
    const alice = db('alice');
    await assertFails(setDoc(doc(alice, 'users/alice'), { name: 'Alice' }));
    await assertFails(getDoc(doc(alice, 'users/alice')));
    await assertFails(setDoc(doc(alice, 'users/alice/notes/n1'), { text: 'x' }));
    await assertFails(setDoc(doc(alice, 'shared/s1'), { text: 'x' }));
  });
});

describe('allowlist', () => {
  test('a signed-in user not on the allowlist can not read or write their own data', async () => {
    await seed('users/carol/transactions/t1', TX);
    await seed('users/carol/categories/c1', CATEGORY);
    const carol = db('carol');
    await assertFails(getDoc(doc(carol, 'users/carol/transactions/t1')));
    await assertFails(getDocs(monthQuery(carol, 'carol')));
    await assertFails(setDoc(doc(carol, 'users/carol/transactions/t2'), TX));
    await assertFails(updateDoc(doc(carol, 'users/carol/transactions/t1'), { amount: 1 }));
    await assertFails(deleteDoc(doc(carol, 'users/carol/transactions/t1')));
    await assertFails(getDocs(collection(carol, 'users/carol/categories')));
    await assertFails(setDoc(doc(carol, 'users/carol/categories/c2'), CATEGORY));
    await assertFails(deleteDoc(doc(carol, 'users/carol/categories/c1')));
  });

  test('removing a user from the allowlist cuts off access', async () => {
    await seed('users/alice/transactions/t1', TX);
    const ref = doc(db('alice'), 'users/alice/transactions/t1');
    await assertSucceeds(getDoc(ref));
    await env.withSecurityRulesDisabled((ctx) => deleteDoc(doc(ctx.firestore(), 'allowlist/alice')));
    await assertFails(getDoc(ref));
  });

  test('an allowlisted user can not read, list or change any allowlist doc, even their own', async () => {
    const alice = db('alice');
    await assertFails(getDoc(doc(alice, 'allowlist/alice')));
    await assertFails(getDoc(doc(alice, 'allowlist/bob')));
    await assertFails(getDocs(collection(alice, 'allowlist')));
    await assertFails(setDoc(doc(alice, 'allowlist/alice'), { note: 'x' }));
    await assertFails(updateDoc(doc(alice, 'allowlist/alice'), { note: 'x' }));
    await assertFails(deleteDoc(doc(alice, 'allowlist/alice')));
    await assertFails(setDoc(doc(alice, 'allowlist/carol'), { note: 'x' }));
  });

  test('users not on the list and signed-out users can not add or read allowlist docs', async () => {
    await assertFails(setDoc(doc(db('carol'), 'allowlist/carol'), { note: 'x' }));
    await assertFails(getDoc(doc(db('carol'), 'allowlist/carol')));
    await assertFails(getDoc(doc(db(), 'allowlist/alice')));
    await assertFails(getDocs(collection(db(), 'allowlist')));
    await assertFails(setDoc(doc(db(), 'allowlist/dave'), { note: 'x' }));
  });
});

describe('validation', () => {
  const badTransactions = {
    'date not YYYY-MM-DD': { ...TX, date: '21/11/2026' },
    'date not a string': { ...TX, date: 20261121 },
    'unknown type': { ...TX, type: 'transfer' },
    'zero amount': { ...TX, amount: 0 },
    'negative amount': { ...TX, amount: -100 },
    'amount with decimals': { ...TX, amount: 125.5 },
    'amount as text': { ...TX, amount: '12550' },
    'amount over the limit': { ...TX, amount: 100000000001 },
    'missing amount': { date: TX.date, type: TX.type },
    'empty categoryId': { ...TX, categoryId: '' },
    'description over 200 chars': { ...TX, description: 'x'.repeat(201) },
    'unknown field': { ...TX, extra: true },
  };
  for (const [name, data] of Object.entries(badTransactions)) {
    test(`rejects a transaction with ${name}`, async () => {
      await assertFails(setDoc(doc(db('alice'), 'users/alice/transactions/t1'), data));
    });
  }

  test('rejects an update that leaves an invalid transaction', async () => {
    await seed('users/alice/transactions/t1', TX);
    await assertFails(updateDoc(doc(db('alice'), 'users/alice/transactions/t1'), { amount: -1 }));
  });

  const badCategories = {
    'empty name': { ...CATEGORY, name: '' },
    'name over 40 chars': { ...CATEGORY, name: 'x'.repeat(41) },
    'unknown type': { ...CATEGORY, type: 'savings' },
    'negative budget': { ...CATEGORY, budget: -1 },
    'budget with decimals': { ...CATEGORY, budget: 10.5 },
    'missing budget': { name: CATEGORY.name, type: CATEGORY.type },
    'unknown field': { ...CATEGORY, color: 'red' },
  };
  for (const [name, data] of Object.entries(badCategories)) {
    test(`rejects a category with ${name}`, async () => {
      await assertFails(setDoc(doc(db('alice'), 'users/alice/categories/c1'), data));
    });
  }
});

// ── A1c: accounts and the migration marker ──
// The marker users/{uid}/settings/migration goes none (absent) -> running ->
// done. Principal is the account the migration creates.
const P = 'principal';
const SHA = 'a'.repeat(64);
const MARKER = 'users/alice/settings/migration';
const ACCOUNT = `users/alice/accounts/${P}`;
const EMPTY_ACCOUNT = { name: 'Principal', kind: 'debit', opening: 0, balance: 0, archived: false, lastTxId: null };
const NEW_TX = { ...TX, accountId: P, delta: -TX.amount }; // TX is an expense
const INCOME_TX = { ...TX, type: 'income', amount: 500000, accountId: P, delta: 500000 };
const startMarker = (extra = {}) =>
  ({ state: 'running', accountId: P, startedAt: serverTimestamp(), ...extra });

// Migration states, seeded with the rules off.
// Markers from an earlier app version carry backupSha256; new ones don't.
async function seedRunning({ withHash = false } = {}) {
  await seed(MARKER, {
    state: 'running', accountId: P, ...(withHash ? { backupSha256: SHA } : {}),
    startedAt: new Date('2026-12-01T12:00:00Z'),
  });
  await seed(ACCOUNT, EMPTY_ACCOUNT);
}
async function seedDone({ opening = 0, balance = 0, archived = false, withHash = false } = {}) {
  await seed(MARKER, {
    state: 'done', accountId: P, ...(withHash ? { backupSha256: SHA } : {}), startedAt: new Date('2026-12-01T12:00:00Z'),
    doneAt: new Date('2026-12-01T12:05:00Z'), migratedCount: 0, migratedSum: balance - opening,
  });
  await seed(ACCOUNT, { ...EMPTY_ACCOUNT, opening, balance, archived });
}
async function stored(path) {
  let data;
  await env.withSecurityRulesDisabled(async (ctx) => { data = (await getDoc(doc(ctx.firestore(), path))).data(); });
  return data;
}

// The start batch: marker + empty account.
function startBatch(fs, marker = startMarker(), account = EMPTY_ACCOUNT) {
  const b = writeBatch(fs);
  b.set(doc(fs, MARKER), marker);
  b.set(doc(fs, ACCOUNT), account);
  return b.commit();
}
// The finalize batch: account opening + balance, marker -> done.
function finalizeBatch(fs, { opening, balance, count = 0, sum }) {
  const b = writeBatch(fs);
  b.update(doc(fs, ACCOUNT), { opening, balance });
  b.update(doc(fs, MARKER), { state: 'done', doneAt: serverTimestamp(), migratedCount: count, migratedSum: sum });
  return b.commit();
}
// A movement write plus its account update, the way the repository does it.
function withBalance(fs, txId, change, write, account = ACCOUNT) {
  const b = writeBatch(fs);
  write(b);
  b.update(doc(fs, account), { balance: increment(change), lastTxId: txId });
  return b.commit();
}
const txRef = (fs, id) => doc(fs, `users/alice/transactions/${id}`);

describe('migration start', () => {
  test('creates the marker and the empty Principal account together in one batch', async () => {
    await assertSucceeds(startBatch(db('alice')));
    assert.equal((await stored(MARKER)).state, 'running');
    assert.deepEqual(await stored(ACCOUNT), EMPTY_ACCOUNT);
  });

  test('rejects the marker without the account, or the account without the marker', async () => {
    const alice = db('alice');
    await assertFails(setDoc(doc(alice, MARKER), startMarker()));
    await assertFails(setDoc(doc(alice, ACCOUNT), EMPTY_ACCOUNT));
  });

  test('rejects a second start once the marker exists', async () => {
    await assertSucceeds(startBatch(db('alice')));
    await assertFails(startBatch(db('alice')));
    await assertFails(setDoc(doc(db('alice'), MARKER), startMarker()));
  });

  test('starts without backupSha256', async () => {
    await assertSucceeds(startBatch(db('alice')));
    assert.equal('backupSha256' in (await stored(MARKER)), false);
  });

  test('starts with a valid backupSha256', async () => {
    await assertSucceeds(startBatch(db('alice'), startMarker({ backupSha256: SHA })));
    assert.equal((await stored(MARKER)).backupSha256, SHA);
  });

  test('rejects a marker with a bad backupSha256, a client-set startedAt, or extra keys', async () => {
    for (const marker of [
      startMarker({ backupSha256: 'xyz' }),
      startMarker({ backupSha256: 'A'.repeat(64) }),
      startMarker({ backupSha256: 123 }),
      startMarker({ backupSha256: null }),
      startMarker({ startedAt: new Date('2026-12-01T00:00:00Z') }),
      startMarker({ state: 'done' }),
      startMarker({ note: 'x' }),
    ]) {
      await assertFails(startBatch(db('alice'), marker));
    }
  });

  test("rejects a starting account that isn't empty, debit and unarchived", async () => {
    for (const account of [
      { ...EMPTY_ACCOUNT, opening: 100 },
      { ...EMPTY_ACCOUNT, balance: 100 },
      { ...EMPTY_ACCOUNT, kind: 'credit' },
      { ...EMPTY_ACCOUNT, archived: true },
      { ...EMPTY_ACCOUNT, lastTxId: 't1' },
      { ...EMPTY_ACCOUNT, name: '' },
    ]) {
      await assertFails(startBatch(db('alice'), startMarker(), account));
    }
  });
});

describe('old shape (old app with the new rules)', () => {
  test('before the migration, old-shape create, update and delete work as today', async () => {
    const ref = txRef(db('alice'), 't1');
    await assertSucceeds(setDoc(ref, TX));
    await assertSucceeds(setDoc(ref, { ...TX, amount: 999 }));
    await assertSucceeds(deleteDoc(ref));
  });

  test('once the marker exists, old-shape create, update, full rewrite and delete are denied', async () => {
    for (const setState of [seedRunning, seedDone]) {
      await env.clearFirestore();
      await seed('allowlist/alice', { note: 'test' });
      await setState();
      await seed('users/alice/transactions/old', TX);
      const alice = db('alice');
      await assertFails(setDoc(txRef(alice, 't1'), TX));
      await assertFails(updateDoc(txRef(alice, 'old'), { amount: 1 }));
      await assertFails(setDoc(txRef(alice, 'old'), { ...TX, description: 'x' }));
      await assertFails(deleteDoc(txRef(alice, 'old')));
    }
  });

  test('new-shape movements are rejected before the migration is done', async () => {
    await assertFails(setDoc(txRef(db('alice'), 't1'), NEW_TX));
    await seedRunning();
    const alice = db('alice');
    await assertFails(withBalance(alice, 't1', NEW_TX.delta, (b) => b.set(txRef(alice, 't1'), NEW_TX)));
  });
});

describe('migration run', () => {
  test("an old movement gains only accountId (the marker's account) and the correct delta", async () => {
    await seedRunning();
    await seed('users/alice/transactions/e', TX);
    await seed('users/alice/transactions/i', { date: TX.date, type: 'income', amount: 700 }); // no optional fields
    const alice = db('alice');
    await assertSucceeds(updateDoc(txRef(alice, 'e'), { accountId: P, delta: -TX.amount }));
    await assertSucceeds(updateDoc(txRef(alice, 'i'), { accountId: P, delta: 700 }));
    assert.deepEqual(await stored('users/alice/transactions/i'),
      { date: TX.date, type: 'income', amount: 700, accountId: P, delta: 700 });
  });

  test('rejects a wrong delta, another account, or any other field changing', async () => {
    await seedRunning();
    await seed('users/alice/transactions/e', TX);
    const ref = txRef(db('alice'), 'e');
    await assertFails(updateDoc(ref, { accountId: P, delta: TX.amount }));
    await assertFails(updateDoc(ref, { accountId: P, delta: 0 }));
    await assertFails(updateDoc(ref, { accountId: 'other', delta: -TX.amount }));
    await assertFails(updateDoc(ref, { accountId: P, delta: -1, amount: 1 }));
    await assertFails(updateDoc(ref, { accountId: P, delta: -TX.amount, description: 'x' }));
    await assertFails(updateDoc(ref, { accountId: P }));
  });

  test('rejects migrating an already migrated movement (second client)', async () => {
    await seedRunning();
    await seed('users/alice/transactions/e', TX);
    await assertSucceeds(updateDoc(txRef(db('alice'), 'e'), { accountId: P, delta: -TX.amount }));
    await assertFails(updateDoc(txRef(db('alice'), 'e'), { accountId: P, delta: -TX.amount }));
  });

  test('a batch of 500 migration updates commits', async () => {
    await seedRunning();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const b = writeBatch(ctx.firestore());
      for (let i = 0; i < 500; i++) b.set(doc(ctx.firestore(), `users/alice/transactions/m${i}`), { ...TX, amount: 100 + i });
      await b.commit();
    });
    const alice = db('alice');
    const b = writeBatch(alice);
    for (let i = 0; i < 500; i++) b.update(txRef(alice, `m${i}`), { accountId: P, delta: -(100 + i) });
    await assertSucceeds(b.commit());
  });

  test('account balances can not change while running, except at finalize', async () => {
    await seedRunning();
    await seed('users/alice/transactions/e', TX);
    const alice = db('alice');
    await assertFails(updateDoc(doc(alice, ACCOUNT), { balance: 5 }));
    await assertFails(updateDoc(doc(alice, ACCOUNT), { opening: 5, balance: 5 }));
    await assertFails(withBalance(alice, 'e', -TX.amount,
      (b) => b.update(txRef(alice, 'e'), { accountId: P, delta: -TX.amount })));
  });
});

describe('resuming a running marker, with or without backupSha256', () => {
  for (const withHash of [true, false]) {
    test(`movement update and finish work (marker ${withHash ? 'with' : 'without'} hash)`, async () => {
      await seedRunning({ withHash });
      await seed('users/alice/transactions/e', TX);
      const alice = db('alice');
      await assertSucceeds(updateDoc(txRef(alice, 'e'), { accountId: P, delta: -TX.amount }));
      await assertSucceeds(finalizeBatch(alice, { opening: 150000, balance: 100000, count: 1, sum: -50000 }));
      assert.equal((await stored(MARKER)).state, 'done');
    });
  }

  test('a done marker without a hash still enforces balance pairing', async () => {
    await seedDone({ opening: 1000, balance: 1000 });
    const alice = db('alice');
    await assertFails(setDoc(txRef(alice, 't1'), NEW_TX)); // no balance update
    await assertFails(withBalance(alice, 't1', NEW_TX.delta + 1, (b) => b.set(txRef(alice, 't1'), NEW_TX)));
    await assertSucceeds(withBalance(alice, 't1', NEW_TX.delta, (b) => b.set(txRef(alice, 't1'), NEW_TX)));
  });
});

describe('migration finalize', () => {
  test('sets opening and balance and marks done in one batch, with balance = opening + migratedSum', async () => {
    await seedRunning();
    await assertSucceeds(finalizeBatch(db('alice'), { opening: 150000, balance: 100000, count: 3, sum: -50000 }));
    assert.deepEqual(await stored(ACCOUNT), { ...EMPTY_ACCOUNT, opening: 150000, balance: 100000 });
    const marker = await stored(MARKER);
    assert.equal(marker.state, 'done');
    assert.equal(marker.migratedSum, -50000);
  });

  test('rejects finalize when balance is not opening + migratedSum', async () => {
    await seedRunning();
    await assertFails(finalizeBatch(db('alice'), { opening: 150000, balance: 100001, sum: -50000 }));
    // The marker alone, with the account left at 0 / 0 and a nonzero sum.
    await assertFails(updateDoc(doc(db('alice'), MARKER),
      { state: 'done', doneAt: serverTimestamp(), migratedCount: 1, migratedSum: -50000 }));
  });

  test('rejects a second finalize, going back to running, or deleting the marker', async () => {
    await seedDone({ opening: 100, balance: 100 });
    const alice = db('alice');
    await assertFails(finalizeBatch(alice, { opening: 0, balance: 0, sum: 0 }));
    await assertFails(updateDoc(doc(alice, MARKER), { state: 'running' }));
    await assertFails(deleteDoc(doc(alice, MARKER)));
  });

  test('rejects finalize without a running marker', async () => {
    const alice = db('alice');
    await assertFails(setDoc(doc(alice, MARKER),
      { ...startMarker({ state: 'done' }), doneAt: serverTimestamp(), migratedCount: 0, migratedSum: 0 }));
    await seed(ACCOUNT, EMPTY_ACCOUNT); // an account without a marker (not possible through the rules)
    await assertFails(updateDoc(doc(alice, ACCOUNT), { opening: 10, balance: 10 }));
  });
});

describe('after migration: movement plus balance', () => {
  test('create moves the balance by +amount (income) or -amount (expense) in the same batch', async () => {
    await seedDone({ opening: 1000, balance: 1000 });
    const alice = db('alice');
    await assertSucceeds(withBalance(alice, 'e', NEW_TX.delta, (b) => b.set(txRef(alice, 'e'), NEW_TX)));
    await assertSucceeds(withBalance(alice, 'i', INCOME_TX.delta, (b) => b.set(txRef(alice, 'i'), INCOME_TX)));
    assert.equal((await stored(ACCOUNT)).balance, 1000 - TX.amount + 500000);
    assert.equal((await stored(ACCOUNT)).lastTxId, 'i');
  });

  test('an amount edit moves the balance by the difference; a description-only edit needs no account write', async () => {
    await seedDone({ opening: 1000, balance: 1000 - TX.amount });
    await seed('users/alice/transactions/e', NEW_TX);
    const alice = db('alice');
    await assertSucceeds(withBalance(alice, 'e', -100,
      (b) => b.set(txRef(alice, 'e'), { ...NEW_TX, amount: TX.amount + 100, delta: -(TX.amount + 100) })));
    assert.equal((await stored(ACCOUNT)).balance, 1000 - TX.amount - 100);
    await assertSucceeds(setDoc(txRef(alice, 'e'),
      { ...NEW_TX, amount: TX.amount + 100, delta: -(TX.amount + 100), description: 'Otro' }));
  });

  test("delete moves the balance back by the movement's delta (getAfter)", async () => {
    await seedDone({ opening: 1000, balance: 1000 - TX.amount });
    await seed('users/alice/transactions/e', NEW_TX);
    const alice = db('alice');
    await assertSucceeds(withBalance(alice, 'e', TX.amount, (b) => b.delete(txRef(alice, 'e'))));
    assert.equal((await stored(ACCOUNT)).balance, 1000);
  });

  test('rejects a movement write without the account write, and an account write without the movement', async () => {
    await seedDone({ opening: 1000, balance: 1000 - TX.amount });
    await seed('users/alice/transactions/e', NEW_TX);
    const alice = db('alice');
    await assertFails(setDoc(txRef(alice, 'n'), NEW_TX));
    await assertFails(setDoc(txRef(alice, 'e'), { ...NEW_TX, amount: 1, delta: -1 }));
    await assertFails(deleteDoc(txRef(alice, 'e')));
    await assertFails(updateDoc(doc(alice, ACCOUNT), { balance: increment(-5), lastTxId: 'e' }));
    await assertFails(updateDoc(doc(alice, ACCOUNT), { balance: increment(-5), lastTxId: 'nope' }));
  });

  test('rejects a balance change that does not match, or a lastTxId pointing to another movement', async () => {
    await seedDone({ opening: 1000, balance: 1000 - TX.amount });
    await seed('users/alice/transactions/e', NEW_TX);
    const alice = db('alice');
    await assertFails(withBalance(alice, 'n', NEW_TX.delta + 1, (b) => b.set(txRef(alice, 'n'), NEW_TX)));
    await assertFails(withBalance(alice, 'n', TX.amount, (b) => b.set(txRef(alice, 'n'), NEW_TX)));
    await assertFails(withBalance(alice, 'e', NEW_TX.delta, (b) => b.set(txRef(alice, 'n'), NEW_TX)));
  });

  test('rejects two balance-changing movements on one account in one batch', async () => {
    await seedDone({ opening: 1000, balance: 1000 });
    const alice = db('alice');
    await assertFails(withBalance(alice, 'n2', 2 * NEW_TX.delta, (b) => {
      b.set(txRef(alice, 'n1'), NEW_TX);
      b.set(txRef(alice, 'n2'), NEW_TX);
    }));
  });

  test('rejects a stale edit (old delta out of date)', async () => {
    // Stored: -12550. The client still thinks it was -10000, so for the new
    // -15100 it moves the balance by -5100 instead of -2550.
    await seedDone({ opening: 1000, balance: 1000 - TX.amount });
    await seed('users/alice/transactions/e', NEW_TX);
    const alice = db('alice');
    await assertFails(withBalance(alice, 'e', -5100,
      (b) => b.set(txRef(alice, 'e'), { ...NEW_TX, amount: 15100, delta: -15100 })));
  });

  test('rejects moving a movement to another account, or a movement on a missing or archived account', async () => {
    await seedDone({ opening: 1000, balance: 1000 - TX.amount });
    await seed('users/alice/transactions/e', NEW_TX);
    await seed('users/alice/accounts/other', { ...EMPTY_ACCOUNT, name: 'Otra' });
    await seed('users/alice/accounts/closed', { ...EMPTY_ACCOUNT, name: 'Cerrada', archived: true });
    const alice = db('alice');
    await assertFails(setDoc(txRef(alice, 'e'), { ...NEW_TX, accountId: 'other' }));
    await assertFails(withBalance(alice, 'e', 0, (b) => b.set(txRef(alice, 'e'), { ...NEW_TX, accountId: 'other' }),
      'users/alice/accounts/other'));
    await assertFails(setDoc(txRef(alice, 'g'), { ...NEW_TX, accountId: 'ghost' }));
    await assertFails(withBalance(alice, 'c', NEW_TX.delta, (b) => b.set(txRef(alice, 'c'), { ...NEW_TX, accountId: 'closed' }),
      'users/alice/accounts/closed'));
  });

  test('rejects account deletes and changes to name, kind or opening', async () => {
    await seedDone({ opening: 1000, balance: 1000 });
    const ref = doc(db('alice'), ACCOUNT);
    await assertFails(deleteDoc(ref));
    await assertFails(updateDoc(ref, { name: 'Otra' }));
    await assertFails(updateDoc(ref, { kind: 'credit' }));
    await assertFails(updateDoc(ref, { opening: 2000 }));
    await assertFails(updateDoc(ref, { archived: true }));
  });

  test('AJUSTAR SALDO: opening and balance move together by the same amount', async () => {
    await seedDone({ opening: 1000, balance: 400 });
    const ref = doc(db('alice'), ACCOUNT);
    await assertSucceeds(updateDoc(ref, { opening: increment(250), balance: increment(250) }));
    await assertSucceeds(updateDoc(ref, { opening: 900, balance: 300 })); // -350 each
    assert.deepEqual(await stored(ACCOUNT), { ...EMPTY_ACCOUNT, opening: 900, balance: 300 });
  });

  test('AJUSTAR SALDO: different amounts, only one of them, no change or other fields are denied', async () => {
    await seedDone({ opening: 1000, balance: 400 });
    const ref = doc(db('alice'), ACCOUNT);
    await assertFails(updateDoc(ref, { opening: 1100, balance: 450 }));
    await assertFails(updateDoc(ref, { balance: 450 }));
    await assertFails(updateDoc(ref, { opening: 1100 }));
    await assertFails(updateDoc(ref, { opening: 1000, balance: 400, name: 'Otra' }));
    await assertFails(updateDoc(ref, { opening: 1100, balance: 500, lastTxId: 'x' }));
    await assertFails(updateDoc(ref, { opening: 1100, balance: 500, archived: true }));
  });
});

describe('new collections: isolation and allowlist', () => {
  test('another user can not read or write accounts or settings', async () => {
    await seedDone({ opening: 1000, balance: 1000 });
    const bob = db('bob');
    await assertFails(getDoc(doc(bob, ACCOUNT)));
    await assertFails(getDocs(collection(bob, 'users/alice/accounts')));
    await assertFails(getDoc(doc(bob, MARKER)));
    await assertFails(updateDoc(doc(bob, ACCOUNT), { opening: 2000, balance: 2000 }));
    await assertFails(setDoc(doc(bob, 'users/alice/settings/migration'), startMarker()));
    await assertFails(startBatch(db('bob'))); // writing into alice's paths
  });

  test('off the allowlist, accounts and settings are denied', async () => {
    await seed('users/carol/settings/migration', { state: 'running', accountId: P, backupSha256: SHA });
    await seed(`users/carol/accounts/${P}`, EMPTY_ACCOUNT);
    const carol = db('carol');
    await assertFails(getDoc(doc(carol, 'users/carol/settings/migration')));
    await assertFails(getDoc(doc(carol, `users/carol/accounts/${P}`)));
    const b = writeBatch(carol);
    b.set(doc(carol, 'users/carol/settings/migration2'), startMarker());
    await assertFails(b.commit());
  });

  test("settings documents other than 'migration' can not be written", async () => {
    // Reading settings is allowed (exportData lists the collection); only the
    // marker can ever exist there.
    const alice = db('alice');
    await assertFails(setDoc(doc(alice, 'users/alice/settings/theme'), { dark: true }));
    const b = writeBatch(alice);
    b.set(doc(alice, 'users/alice/settings/other'), startMarker());
    b.set(doc(alice, ACCOUNT), EMPTY_ACCOUNT);
    await assertFails(b.commit());
  });
});
