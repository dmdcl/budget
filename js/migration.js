// Migración A1c, sin DOM: los movimientos de antes (sin cuenta) pasan a la
// cuenta de débito "Principal". Solo habla con un Repository.
//
// Pasos: 1) respaldo exportado, elegido de vuelta y verificado contra los
// datos vivos (misma huella SHA-256); 2) inicio: marcador 'running' + cuenta
// vacía; 3) cada movimiento viejo gana accountId y delta, por lotes; 4) fin:
// con conteo y suma calculados en el servidor, saldo = saldo real y saldo
// inicial = saldo real - suma, y el marcador pasa a 'done'. Se puede cortar en
// cualquier punto y retomar: cada lote es todo o nada.
import { buildBackup, parseBackup } from './backup.js';
import { PRINCIPAL_ID } from './firestore-repository.js';

export class MigrationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Huella de los datos tal como están ahora en el servidor.
async function liveSha256(repo, uid) {
  return (await buildBackup({ uid, data: await repo.exportData() })).sha256;
}

/**
 * Verifica el respaldo que el usuario eligió: formato, versión, cuenta, huella
 * y resumen (parseBackup), y además que sea idéntico a los datos de ahora.
 * @returns {Promise<{ ok: true, sha256: string, summary: Object } | { ok: false, reason: string }>}
 */
export async function verifyBackup(repo, uid, text) {
  const parsed = await parseBackup(text, { uid });
  if (!parsed.ok) return parsed;
  if ((await liveSha256(repo, uid)) !== parsed.sha256) {
    return {
      ok: false,
      reason: 'El respaldo no coincide con tus datos de ahora (algo cambió después de exportarlo). Exporta uno nuevo y elígelo.',
    };
  }
  return { ok: true, sha256: parsed.sha256, summary: parsed.backup.summary };
}

/** Lo que el panel de revisión muestra antes de migrar. */
export function migrationPreview(summary, realBalance) {
  const { count, income, expense } = summary.transactions;
  const net = income - expense;
  return { count, income, expense, net, realBalance, opening: realBalance - net };
}

// Errores que pueden deberse al tamaño del lote o a otro cliente migrando a la
// vez: vale la pena releer y reintentar con un lote más chico.
const RETRYABLE = new Set(['permission-denied', 'resource-exhausted', 'invalid-argument', 'aborted', 'deadline-exceeded', 'unavailable']);

/**
 * Paso 3: migra todos los movimientos sin cuenta, en lotes de `batchSize`. Si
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
      if (!RETRYABLE.has(err?.code)) throw err;
      const fresh = await repo.listOldTransactions();
      if (chunk.length === 1 && fresh.some((t) => t.id === chunk[0].id)) throw err; // ni de uno en uno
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
 * Paso 4: cierra la migración con el saldo real de hoy. Solo si ya no queda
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
 * Todo el proceso, retomable: inicia si hace falta (comprobando otra vez que
 * los datos sigan siendo los del respaldo), migra lo que falte y cierra. Si
 * otro cliente se adelanta en un paso, sigue desde donde quedó.
 * @param {{ uid: string, backupSha256?: string, realBalance: number, batchSize?: number, onProgress?: Function }} options
 */
export async function runMigration(repo, { uid, backupSha256, realBalance, batchSize, onProgress }) {
  let migration = await repo.getMigration();
  if (migration.state === 'none') {
    if (!backupSha256) throw new MigrationError('no-backup', 'Primero elige y verifica un respaldo.');
    if ((await liveSha256(repo, uid)) !== backupSha256) {
      throw new MigrationError('stale-backup',
        'Tus datos cambiaron después del respaldo. Exporta uno nuevo y elígelo.');
    }
    try {
      await repo.startMigration({ backupSha256 });
    } catch (err) {
      if ((await repo.getMigration()).state === 'none') throw err; // si no, otro cliente la inició
    }
    migration = await repo.getMigration();
  }
  if (migration.state === 'running') {
    await migrateAll(repo, { accountId: migration.accountId, batchSize, onProgress });
    try {
      await finishMigration(repo, { accountId: migration.accountId, realBalance });
    } catch (err) {
      if ((await repo.getMigration()).state !== 'done') throw err; // si no, otro cliente la cerró
    }
  }
  return migrationReport(repo);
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
