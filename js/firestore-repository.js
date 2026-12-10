// Repository sobre Firestore: users/{uid}/transactions, accounts, categories y
// settings (el marcador de la migración a cuentas). Las reglas
// (firebase/firestore.rules) validan cada escritura. Un movimiento y el saldo
// de su cuenta se escriben juntos en un lote (writeBatch): o los dos, o nada.
import {
  addDoc,
  collection,
  count,
  deleteDoc,
  doc,
  getAggregateFromServer,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  increment,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  sum,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { deltaOf } from './money.js';

/** Id de la cuenta que crea la migración. */
export const PRINCIPAL_ID = 'principal';
const PRINCIPAL = { name: 'Principal', kind: 'debit', opening: 0, balance: 0, archived: false, lastTxId: null };

/**
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} uid
 * @returns {import('./repository.js').Repository}
 */
export function createFirestoreRepository(db, uid) {
  const transactions = collection(db, 'users', uid, 'transactions');
  const accounts = collection(db, 'users', uid, 'accounts');
  const categories = collection(db, 'users', uid, 'categories');
  const settings = collection(db, 'users', uid, 'settings');
  const marker = doc(settings, 'migration');

  // Lote con el movimiento y el saldo de su cuenta (lastTxId lo liga a él).
  async function withBalance(accountId, txId, change, write) {
    const batch = writeBatch(db);
    write(batch);
    batch.update(doc(accounts, accountId), { balance: increment(change), lastTxId: txId });
    await batch.commit();
  }

  return {
    // Un listener por mes: tras la primera lectura, cada cambio cuesta solo los
    // documentos que cambian, en vez de volver a leer el mes completo.
    watchTransactions(month, onChange, onError) {
      const monthQuery = query(
        transactions,
        where('date', '>=', `${month}-01`),
        where('date', '<=', `${month}-31`),
        orderBy('date', 'desc'),
      );
      return onSnapshot(
        monthQuery,
        (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...readTransaction(d.data()) }))),
        onError,
      );
    },
    async addTransaction(data) {
      const tx = pickTransaction(data);
      const ref = doc(transactions);
      await withBalance(tx.accountId, ref.id, tx.delta, (b) => b.set(ref, tx));
      return ref.id;
    },
    async updateTransaction(id, data, previous) {
      // La cuenta no cambia (A3 traspasos la revisará). Si el monto con signo
      // no cambia, no hace falta tocar el saldo.
      const tx = pickTransaction({ ...data, accountId: previous.accountId });
      const ref = doc(transactions, id);
      const change = tx.delta - previous.delta;
      if (change === 0) return setDoc(ref, tx);
      await withBalance(tx.accountId, id, change, (b) => b.set(ref, tx));
    },
    async deleteTransaction(id, previous) {
      await withBalance(previous.accountId, id, -previous.delta, (b) => b.delete(doc(transactions, id)));
    },

    watchAccount(id, onChange, onError) {
      return onSnapshot(doc(accounts, id), (snap) => onChange(snap.exists() ? { id, ...snap.data() } : null), onError);
    },
    // AJUSTAR SALDO: saldo inicial y saldo se mueven juntos, así saldo - inicial
    // sigue siendo la suma de los movimientos.
    async adjustBalance(accountId, change) {
      await updateDoc(doc(accounts, accountId), { opening: increment(change), balance: increment(change) });
    },

    watchMigration(onChange, onError) {
      return onSnapshot(marker, (snap) => onChange(readMarker(snap)), onError);
    },
    async getMigration() {
      return readMarker(await getDocFromServer(marker));
    },
    async startMigration({ backupSha256 }) {
      const batch = writeBatch(db);
      batch.set(marker, { state: 'running', accountId: PRINCIPAL_ID, backupSha256, startedAt: serverTimestamp() });
      batch.set(doc(accounts, PRINCIPAL_ID), PRINCIPAL);
      await batch.commit();
    },
    async listOldTransactions() {
      const snap = await getDocsFromServer(transactions);
      return snap.docs
        .filter((d) => !('accountId' in d.data()))
        .map((d) => ({ id: d.id, type: d.data().type, amount: d.data().amount }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },
    async migrateTransactions(items, accountId) {
      const batch = writeBatch(db);
      for (const { id, type, amount } of items) {
        batch.update(doc(transactions, id), { accountId, delta: deltaOf(type, amount) });
      }
      await batch.commit();
    },
    async migrationTotals(accountId) {
      const [all, mine] = await Promise.all([
        getAggregateFromServer(transactions, { count: count() }),
        getAggregateFromServer(query(transactions, where('accountId', '==', accountId)), {
          count: count(),
          sum: sum('delta'),
        }),
      ]);
      return { all: all.data().count, migrated: mine.data().count, sum: mine.data().sum ?? 0 };
    },
    async finishMigration({ accountId, opening, balance, migratedCount, migratedSum }) {
      const batch = writeBatch(db);
      batch.update(doc(accounts, accountId), { opening, balance });
      batch.update(marker, { state: 'done', doneAt: serverTimestamp(), migratedCount, migratedSum });
      await batch.commit();
    },
    async getAccount(id) {
      const snap = await getDocFromServer(doc(accounts, id));
      return snap.exists() ? { id, ...snap.data() } : null;
    },

    async listCategories() {
      const snap = await getDocs(categories);
      return snap.docs
        .map((d) => ({ id: d.id, ...pickCategory(d.data()) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    },
    async addCategory(data) {
      return (await addDoc(categories, pickCategory(data))).id;
    },
    async updateCategory(id, data) {
      await setDoc(doc(categories, id), pickCategory(data));
    },
    async deleteCategory(id) {
      await deleteDoc(doc(categories, id));
    },

    // Todo lo del usuario tal como está guardado, leído del servidor (no de la
    // caché; sin conexión falla).
    async exportData() {
      const [acc, tx, cats, sets] = await Promise.all(
        [accounts, transactions, categories, settings].map((c) => getDocsFromServer(c)),
      );
      return { accounts: rawDocs(acc), transactions: rawDocs(tx), categories: rawDocs(cats), settings: rawDocs(sets) };
    },
  };
}

// { id, ...campos } sin filtrar: el respaldo guarda cada documento tal cual.
function rawDocs(snap) {
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

function readMarker(snap) {
  if (!snap.exists()) return { state: 'none' };
  const { state, accountId, migratedCount = null, migratedSum = null } = snap.data();
  return { state, accountId, migratedCount, migratedSum };
}

// Movimiento leído: los de antes de migrar no tienen cuenta (accountId null).
function readTransaction({ date, type, amount, categoryId = null, description = '', accountId = null, delta = null }) {
  return { date, type, amount, categoryId, description, accountId, delta };
}

// Solo los campos del modelo nuevo, con delta calculado: así un objeto con `id`
// u otros campos de la UI no hace fallar las reglas.
function pickTransaction({ date, type, amount, categoryId = null, description = '', accountId }) {
  return { date, type, amount, categoryId, description, accountId, delta: deltaOf(type, amount) };
}

function pickCategory({ name, type, budget = 0 }) {
  return { name, type, budget };
}
