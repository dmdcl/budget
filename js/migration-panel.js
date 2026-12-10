// Panel "PASAR A CUENTAS" (A1c): respaldo -> elegirlo de vuelta y verificarlo
// -> saldo real -> revisión -> MIGRAR, y la revisión final con datos del
// servidor. La lógica está en migration.js; aquí solo el DOM.
import { formatMXN, parseCents } from './money.js';
import { migrationPreview, migrationReport, runMigration, verifyBackup } from './migration.js';

const $ = (id) => document.getElementById(id);
const panel = $('mig-panel');
const title = $('mig-title');
const intro = $('mig-intro');
const steps = $('mig-steps');
const actions = $('mig-actions');
const stepBackup = $('mig-step-backup');
const stepFile = $('mig-step-file');
const stepBalance = $('mig-step-balance');
const exportBtn = $('mig-export');
const exportStatus = $('mig-export-status');
const fileInput = $('mig-file');
const balanceInput = $('mig-balance');
const review = $('mig-review');
const runBtn = $('mig-run');
const closeBtn = $('mig-close');
const statusEl = $('mig-status');
const errorEl = $('mig-error');

let session = null; // { repo, uid, exportBackup }
let state = 'none'; // Estado del marcador: none | running | done | rules-missing.
let verified = null; // { sha256, summary } del respaldo elegido y verificado.
let busy = false;
let result = null; // Revisión final de esta sesión.

/**
 * @param {{ repo: import('./repository.js').Repository, uid: string,
 *   exportBackup: (statusEl: HTMLElement) => Promise<void> }} options
 */
export function startMigrationPanel(options) {
  session = options;
  verified = null;
  result = null;
  busy = false;
  fileInput.value = '';
  balanceInput.value = '';
  exportStatus.textContent = '';
  setStatus('');
  showError('');
  renderMigration('none');
  panel.hidden = true; // Hasta saber el estado real.
}

export function stopMigrationPanel() {
  session = null;
  panel.hidden = true;
}

/** Pinta el panel para el estado del marcador (o 'rules-missing'). */
export function renderMigration(next) {
  state = next;
  if (state === 'done' && !result) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const migrating = state === 'none' || state === 'running';
  title.textContent = result ? 'MIGRACIÓN TERMINADA' : 'PASAR A CUENTAS';
  intro.textContent = {
    'rules-missing': 'Faltan las reglas nuevas en el servidor: todavía no se puede pasar a cuentas. '
      + 'Mientras tanto la app es de solo lectura.',
    none: 'Tus movimientos pasarán a una cuenta de débito «Principal». Mientras dura (unos minutos) '
      + 'no se pueden agregar, editar ni borrar movimientos en ningún dispositivo.',
    running: 'Hay una migración en curso o interrumpida. Escribe el saldo real de hoy y continúa: '
      + 'retoma donde se quedó.',
    done: 'Tus movimientos ya están en la cuenta «Principal».',
  }[state];
  stepBackup.hidden = state !== 'none';
  stepFile.hidden = state !== 'none';
  stepBalance.hidden = !migrating || !!result;
  runBtn.hidden = !migrating || !!result;
  runBtn.textContent = state === 'running' ? 'CONTINUAR' : 'MIGRAR';
  closeBtn.hidden = !result;
  steps.hidden = stepBackup.hidden && stepFile.hidden && stepBalance.hidden;
  actions.hidden = runBtn.hidden && closeBtn.hidden;
  for (const el of [exportBtn, fileInput, balanceInput]) el.disabled = busy;
  if (result) renderResult();
  else renderPreview();
}

function setStatus(text) {
  statusEl.textContent = text;
}

function showError(text) {
  errorEl.textContent = text;
  errorEl.hidden = !text;
}

function realBalance() {
  return parseCents(balanceInput.value, { signed: true });
}

// Revisión antes de migrar: del respaldo verificado y el saldo real.
function renderPreview() {
  const real = realBalance();
  const ready = state === 'running' ? real !== null : !!verified && real !== null;
  runBtn.disabled = busy || !ready;
  if (state !== 'none' || !verified) {
    review.hidden = true;
    return;
  }
  const p = migrationPreview(verified.summary, real ?? 0);
  fillReview([
    ['MOVIMIENTOS', String(p.count)],
    ['INGRESOS', formatMXN(p.income)],
    ['GASTOS', formatMXN(p.expense)],
    ['INGRESOS − GASTOS', formatMXN(p.net)],
    ['SALDO REAL HOY', real === null ? '—' : formatMXN(p.realBalance)],
    ['SALDO INICIAL (CALCULADO)', real === null ? '—' : formatMXN(p.opening)],
  ]);
}

// Revisión final: todo leído del servidor.
function renderResult() {
  fillReview([
    ['MOVIMIENTOS MIGRADOS', `${result.count} de ${result.all}`],
    ['SUMA DE MOVIMIENTOS', formatMXN(result.sum)],
    ['SALDO INICIAL', formatMXN(result.opening)],
    ['SALDO', formatMXN(result.balance)],
    ['SALDO − INICIAL', formatMXN(result.diff)],
    ['¿CUADRA?', result.ok ? 'Sí' : 'No: revisa y avísame'],
  ]);
}

function fillReview(rows) {
  review.replaceChildren(...rows.map(([label, value]) => {
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    row.append(dt, dd);
    return row;
  }));
  review.hidden = false;
}

exportBtn.addEventListener('click', () => session?.exportBackup(exportStatus));

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  verified = null;
  showError('');
  renderPreview();
  if (!file || !session) return;
  const { repo, uid } = session;
  setStatus('Verificando el respaldo contra tus datos…');
  try {
    const check = await verifyBackup(repo, uid, await file.text());
    if (session?.uid !== uid) return;
    if (!check.ok) {
      setStatus('');
      showError(check.reason);
    } else {
      verified = { sha256: check.sha256, summary: check.summary };
      setStatus(`Respaldo verificado: ${check.summary.transactions.count} movimientos, idéntico a tus datos.`);
    }
  } catch (err) {
    console.error(err);
    setStatus('');
    showError('No se pudo verificar el respaldo. Revisa tu conexión e inténtalo de nuevo.');
  }
  renderPreview();
});

balanceInput.addEventListener('input', renderPreview);

runBtn.addEventListener('click', async () => {
  const real = realBalance();
  if (!session || busy || real === null) return;
  const { repo, uid } = session;
  busy = true;
  showError('');
  renderMigration(state);
  setStatus('Migrando… no cierres esta pestaña.');
  try {
    const report = await runMigration(repo, {
      uid,
      backupSha256: verified?.sha256,
      realBalance: real,
      onProgress: ({ done, total }) => setStatus(`Migrando… ${done} de ${total} movimientos.`),
    });
    if (session?.uid !== uid) return;
    result = report;
    setStatus(report.ok ? 'Listo. Recarga las demás pestañas y dispositivos.' : '');
    if (!report.ok) showError('La migración terminó pero los números no cuadran. No borres tu respaldo.');
  } catch (err) {
    console.error(err);
    setStatus('');
    showError(err?.code === 'stale-backup' || err?.code === 'not-ready'
      ? err.message
      : 'No se pudo completar la migración. Revisa tu conexión y vuelve a intentarlo: retoma donde se quedó.');
  } finally {
    busy = false;
    if (session?.uid === uid) {
      // El estado puede haber cambiado (empezó, terminó): pide el real.
      try {
        const m = await repo.getMigration();
        if (m.state === 'done' && !result) result = await migrationReport(repo);
        renderMigration(m.state);
      } catch {
        renderMigration(state);
      }
    }
  }
});

closeBtn.addEventListener('click', () => {
  result = null;
  renderMigration(state);
});
