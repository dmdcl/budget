// Migración A1c, sin DOM: los movimientos de antes (sin cuenta) pasan a la
// cuenta de débito "Principal". Solo habla con un Repository.
//
// Pasos: 1) inicio: marcador 'running' + cuenta vacía; 2) cada movimiento
// viejo gana accountId y delta, por lotes; 3) cierre: con conteo y suma
// calculados en el servidor, saldo = saldo real y saldo inicial = saldo real
// - suma, y el marcador pasa a 'done'. Se puede cortar en cualquier punto y
// retomar: cada lote es todo o nada. Un error lleva err.step ('inicio' |
// 'lote' | 'cierre') y, si un movimiento solo no pasó, err.movementId.
import { PRINCIPAL_ID } from './firestore-repository.js';

export class MigrationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Ejecuta un paso y marca el error con su nombre (sin pisar uno ya marcado).
async function inStep(step, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err && typeof err === 'object' && !err.step) err.step = step;
    throw err;
  }
}

// Errores que pueden deberse al tamaño del lote o a otro cliente migrando a la
// vez: vale la pena releer y reintentar con un lote más chico.
const RETRYABLE = new Set(['permission-denied', 'resource-exhausted', 'invalid-argument', 'aborted', 'deadline-exceeded', 'unavailable']);

/**
 * Migra todos los movimientos sin cuenta, en lotes de `batchSize`. Si
 * un lote falla, relee lo que falta y reintenta con la mitad (hasta 1). Así
 * sobrevive a un límite de las reglas y a otro cliente migrando a la vez.
 * onProgress({ done, total }) tras cada lote; si lanza un error, se detiene
 * (los lotes ya escritos quedan; se retoma llamando otra vez).
 */
export async function migrateAll(repo, { accountId = PRINCIPAL_ID, batchSize = 500, onProgress = () => {} } = {}) {
  let size = batchSize;
  let pending = await repo.listOldTransactions();
  const total = pending.length;
  let done = 0;
  while (pending.length) {
    const chunk = pending.slice(0, size);
    try {
      await repo.migrateTransactions(chunk, accountId);
    } catch (err) {
      if (!RETRYABLE.has(err?.code)) {
        if (chunk.length === 1 && err && typeof err === 'object') err.movementId = chunk[0].id;
        throw err;
      }
      const fresh = await repo.listOldTransactions();
      if (chunk.length === 1 && fresh.some((t) => t.id === chunk[0].id)) {
        err.movementId = chunk[0].id; // ni de uno en uno: este movimiento
        throw err;
      }
      done += pending.length - fresh.length; // los que migró otro cliente
      pending = fresh;
      size = Math.max(1, Math.floor(size / 2));
      continue;
    }
    pending = pending.slice(chunk.length);
    done += chunk.length;
    onProgress({ done, total });
  }
  return { done, total };
}

/**
 * Cierra la migración con el saldo real de hoy. Solo si ya no queda
 * ningún movimiento sin cuenta (conteos del servidor).
 */
export async function finishMigration(repo, { accountId = PRINCIPAL_ID, realBalance }) {
  const totals = await repo.migrationTotals(accountId);
  if (totals.all !== totals.migrated) {
    throw new MigrationError('not-ready', `Aún hay ${totals.all - totals.migrated} movimientos sin migrar.`);
  }
  await repo.finishMigration({
    accountId,
    opening: realBalance - totals.sum,
    balance: realBalance,
    migratedCount: totals.migrated,
    migratedSum: totals.sum,
  });
}

/**
 * Todo el proceso, retomable: inicia si hace falta, migra lo
 * que falte y cierra. Si otro cliente se adelanta en un paso, sigue desde
 * donde quedó. Los errores llevan err.step.
 * @param {import('./repository.js').Repository} repo
 * @param {{ realBalance: number, batchSize?: number, onProgress?: Function }} options
 */
export async function runMigration({ repo, realBalance, batchSize, onProgress }) {
  const migration = await inStep('inicio', async () => {
    let m = await repo.getMigration();
    if (m.state === 'none') {
      try {
        await repo.startMigration();
      } catch (err) {
        if ((await repo.getMigration()).state === 'none') throw err; // si no, otro cliente la inició
      }
      m = await repo.getMigration();
    }
    return m;
  });
  if (migration.state === 'running') {
    await inStep('lote', () => migrateAll(repo, { accountId: migration.accountId, batchSize, onProgress }));
    await inStep('cierre', async () => {
      try {
        await finishMigration(repo, { accountId: migration.accountId, realBalance });
      } catch (err) {
        if ((await repo.getMigration()).state !== 'done') throw err; // si no, otro cliente la cerró
      }
    });
  }
  return inStep('cierre', () => migrationReport(repo));
}

/**
 * Revisión después de migrar, con datos del servidor: conteos, suma de delta,
 * saldo inicial y saldo. ok: no quedan movimientos sin cuenta y saldo -
 * inicial = suma de delta.
 */
export async function migrationReport(repo) {
  const migration = await repo.getMigration();
  if (migration.state === 'none') return { state: 'none' };
  const account = await repo.getAccount(migration.accountId);
  const totals = await repo.migrationTotals(migration.accountId);
  const diff = account.balance - account.opening;
  return {
    state: migration.state,
    count: totals.migrated,
    all: totals.all,
    sum: totals.sum,
    opening: account.opening,
    balance: account.balance,
    diff,
    ok: migration.state === 'done' && totals.all === totals.migrated && diff === totals.sum,
  };
}
