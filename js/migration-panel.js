// Panel "PASAR A CUENTAS" (A1c): saldo real -> MIGRAR / CONTINUAR, y la
// revisión final con datos del servidor. La lógica está en migration.js; aquí solo el DOM.
import { formatMXN, parseCents } from './money.js';
import { migrationReport, runMigration } from './migration.js';

const $ = (id) => document.getElementById(id);
const panel = $('mig-panel');
const title = $('mig-title');
const intro = $('mig-intro');
const steps = $('mig-steps');
const actions = $('mig-actions');
const stepBalance = $('mig-step-balance');
const balanceInput = $('mig-balance');
const review = $('mig-review');
const runBtn = $('mig-run');
const closeBtn = $('mig-close');
const statusEl = $('mig-status');
const errorEl = $('mig-error');

let session = null; // { repo, uid }
let state = 'none'; // Estado del marcador: none | running | done | rules-missing.
let busy = false;
let result = null; // Revisión final de esta sesión.

/**
 * @param {{ repo: import('./repository.js').Repository, uid: string }} options
 */
export function startMigrationPanel(options) {
  session = options;
  result = null;
  busy = false;
  balanceInput.value = '';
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
  stepBalance.hidden = !migrating || !!result;
  runBtn.hidden = !migrating || !!result;
  runBtn.textContent = state === 'running' ? 'CONTINUAR' : 'MIGRAR';
  closeBtn.hidden = !result;
  steps.hidden = stepBalance.hidden;
  actions.hidden = runBtn.hidden && closeBtn.hidden;
  balanceInput.disabled = busy;
  if (result) renderResult();
  else renderReady();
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

// MIGRAR / CONTINUAR se activa con un saldo real válido.
function renderReady() {
  runBtn.disabled = busy || realBalance() === null;
  review.hidden = true;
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

balanceInput.addEventListener('input', renderReady);

runBtn.addEventListener('click', async () => {
  const real = realBalance();
  if (!session || busy || real === null) return;
  const { repo, uid } = session;
  busy = true;
  showError('');
  renderMigration(state);
  setStatus('Migrando… no cierres esta pestaña.');
  try {
    const report = await runMigration({
      repo,
      realBalance: real,
      onProgress: ({ done, total }) => setStatus(`Migrando… ${done} de ${total} movimientos.`),
    });
    if (session?.uid !== uid) return;
    result = report;
    setStatus(report.ok ? 'Listo. Recarga las demás pestañas y dispositivos.' : '');
    if (!report.ok) showError('La migración terminó pero los números no cuadran.');
  } catch (err) {
    console.error('Migración fallida:', err);
    setStatus('');
    showError(err?.code === 'not-ready' ? err.message : failureText(err));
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

// Solo el código de Firestore, el paso y, si aplica, el id del movimiento:
// nunca datos.
function failureText(err) {
  const step = err?.step ?? 'desconocido';
  const movement = err?.movementId ? `, movimiento: ${err.movementId}` : '';
  return `No se pudo completar la migración (código: ${err?.code ?? 'desconocido'}, paso: ${step}${movement}). `
    + 'Vuelve a intentarlo: retoma donde se quedó.';
}

closeBtn.addEventListener('click', () => {
  result = null;
  renderMigration(state);
});
