// Movimientos del mes: lista, totales, saldo general y formulario para agregar
// / editar / borrar. Solo habla con un Repository (repository.js), nunca con
// Firestore directo. Hasta migrar a cuentas (o si faltan las reglas nuevas)
// es de solo lectura.
import { shiftMonth, todayMX } from './dates.js';
import { formatMXN, parseCents } from './money.js';

const $ = (id) => document.getElementById(id);
const monthLabel = $('month-label');
const form = $('tx-form');
const formTitle = $('tx-form-title');
const submitBtn = $('tx-submit');
const cancelBtn = $('tx-cancel');
const errorEl = $('tx-error');
const emptyEl = $('tx-empty');
const list = $('tx-list');
const readonlyEl = $('tx-readonly');
const totals = { income: $('total-income'), expense: $('total-expense'), net: $('total-net'), balance: $('total-balance') };
const adjustBtn = $('adjust-btn');
const adjustForm = $('adjust-form');
const adjustCancel = $('adjust-cancel');
const adjustError = $('adjust-error');

const monthName = new Intl.DateTimeFormat('es-MX', { month: 'long', year: 'numeric' });

/** @type {import('./repository.js').Repository | null} */
let repo = null;
let editing = null; // Movimiento en edición, tal como estaba.
let month = ''; // Mes visible, 'YYYY-MM'.
let unwatch = null; // Deja de escuchar el mes visible.
let onDenied = null;
let items = []; // Última lista del mes, para volver a pintarla si cambia el modo.
let accountId = null; // Cuenta donde se escribe; null = solo lectura.
let account = null; // Saldo general (cuenta Principal), o null.

/**
 * @param {import('./repository.js').Repository} repository
 * @param {{ onDenied?: () => void }} [options] onDenied: la lectura fue
 *   rechazada por las reglas (cuenta fuera de la lista de acceso).
 */
export function startTransactions(repository, options = {}) {
  repo = repository;
  onDenied = options.onDenied ?? null;
  setMonth(todayMX().slice(0, 7));
  setAccess(null, '');
  setAccount(null);
  resetForm();
  watch();
}

export function stopTransactions() {
  repo = null;
  stopWatching();
  items = [];
  list.replaceChildren();
  setAccess(null, '');
  setAccount(null);
  resetForm();
  showError('');
}

/**
 * Modo de escritura. Con `writeAccountId` se agregan, editan y borran
 * movimientos en esa cuenta; con null la vista es de solo lectura y `note`
 * explica por qué.
 */
export function setAccess(writeAccountId, note) {
  accountId = writeAccountId;
  form.hidden = !accountId;
  readonlyEl.textContent = note;
  readonlyEl.hidden = !!accountId || !note;
  if (!accountId) {
    resetForm();
    hideAdjust();
  }
  render(items);
  renderBalance();
}

/** Saldo general: la cuenta Principal, o null antes de migrar. */
export function setAccount(value) {
  account = value;
  renderBalance();
}

function renderBalance() {
  totals.balance.textContent = account ? formatMXN(account.balance) : '—';
  adjustBtn.hidden = !(account && accountId);
}

// Etiqueta en español sin depender del idioma del navegador: 'Noviembre de 2026'.
function setMonth(value) {
  month = value;
  const [y, m] = value.split('-').map(Number);
  const label = monthName.format(new Date(y, m - 1, 1));
  monthLabel.textContent = label.charAt(0).toUpperCase() + label.slice(1);
  monthLabel.dataset.month = value;
}

function showError(message) {
  errorEl.textContent = message;
  errorEl.hidden = !message;
}

function resetForm() {
  editing = null;
  form.reset();
  // Sin fechas futuras (en hora de la Ciudad de México). En un mes pasado, el día 1.
  const today = todayMX();
  form.elements.date.max = today;
  form.elements.date.value = month && month < today.slice(0, 7) ? `${month}-01` : today;
  formTitle.textContent = 'NUEVO MOVIMIENTO';
  submitBtn.textContent = 'AGREGAR';
  cancelBtn.hidden = true;
}

// Escucha el mes visible: la primera lista y cada cambio posterior (de este u
// otro dispositivo) llegan a render() sin volver a leer el mes tras cada cambio.
function watch() {
  stopWatching();
  if (!repo || !month) return;
  unwatch = repo.watchTransactions(month, render, (err) => {
    unwatch = null; // Firestore ya cerró este listener.
    if (err?.code === 'permission-denied' && onDenied) return onDenied();
    console.error(err);
    showError('No se pudieron cargar los movimientos.');
  });
}

function stopWatching() {
  unwatch?.();
  unwatch = null;
}

function render(next) {
  items = next;
  let income = 0;
  let expense = 0;
  list.replaceChildren(...items.map((tx) => {
    if (tx.type === 'income') income += tx.amount; else expense += tx.amount;

    const li = document.createElement('li');
    li.className = 'tx__item';
    const date = document.createElement('span');
    date.className = 'tx__date';
    date.textContent = tx.date;
    const desc = document.createElement('span');
    desc.className = 'tx__desc';
    desc.textContent = tx.description || (tx.type === 'income' ? 'Ingreso' : 'Gasto');
    const amount = document.createElement('span');
    amount.className = `tx__amount tx__amount--${tx.type}`;
    amount.textContent = `${tx.type === 'income' ? '+' : '−'}${formatMXN(tx.amount)}`;
    li.append(date, desc, amount);
    if (accountId) li.append(button('EDITAR', () => startEdit(tx)), button('BORRAR', () => remove(tx)));
    else li.classList.add('tx__item--readonly');
    return li;
  }));
  totals.income.textContent = formatMXN(income);
  totals.expense.textContent = formatMXN(expense);
  totals.net.textContent = formatMXN(income - expense);
  emptyEl.hidden = items.length > 0;
}

function button(label, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tx__link';
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

function startEdit(tx) {
  editing = tx;
  form.elements.date.value = tx.date;
  form.elements.type.value = tx.type;
  form.elements.amount.value = (tx.amount / 100).toFixed(2);
  form.elements.description.value = tx.description;
  formTitle.textContent = 'EDITAR MOVIMIENTO';
  submitBtn.textContent = 'GUARDAR';
  cancelBtn.hidden = false;
  showError('');
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function remove(tx) {
  if (!repo || !accountId || !confirm(`¿Borrar el movimiento del ${tx.date} por ${formatMXN(tx.amount)}?`)) return;
  showError('');
  try {
    await repo.deleteTransaction(tx.id, tx);
    if (editing?.id === tx.id) resetForm();
  } catch (err) {
    console.error(err);
    showError('No se pudo borrar el movimiento.');
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!repo || !accountId) return;
  const f = form.elements;
  const amount = parseCents(f.amount.value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date.value)) return showError('Elige una fecha.');
  if (f.date.value > todayMX()) return showError('La fecha no puede ser posterior a hoy.');
  if (amount === null) return showError('Escribe un monto mayor a 0, con hasta 2 decimales.');

  const data = {
    date: f.date.value,
    type: f.type.value,
    amount,
    categoryId: null, // Categorías: módulo 4.
    description: f.description.value.trim().slice(0, 200),
    accountId,
  };
  showError('');
  submitBtn.disabled = true;
  try {
    if (editing) await repo.updateTransaction(editing.id, data, editing);
    else await repo.addTransaction(data);
    // Muestra el mes del movimiento guardado; la lista se actualiza sola.
    const saved = data.date.slice(0, 7);
    if (saved !== month) {
      setMonth(saved);
      watch();
    }
    resetForm();
  } catch (err) {
    console.error(err);
    showError(editing
      ? 'No se pudo guardar el movimiento. Si cambió en otro dispositivo, vuelve a abrirlo e inténtalo de nuevo.'
      : 'No se pudo guardar el movimiento.');
  } finally {
    submitBtn.disabled = false;
  }
});

cancelBtn.addEventListener('click', () => { resetForm(); showError(''); });

function changeMonth(value) {
  setMonth(value);
  if (!editing) resetForm();
  showError('');
  watch();
}

$('month-prev').addEventListener('click', () => changeMonth(shiftMonth(month, -1)));
$('month-next').addEventListener('click', () => changeMonth(shiftMonth(month, 1)));

// ── AJUSTAR SALDO: corrige el saldo general (p. ej. un error al teclearlo).
// Mueve saldo inicial y saldo juntos, sin tocar los movimientos.
function hideAdjust() {
  adjustForm.hidden = true;
  adjustError.hidden = true;
}

adjustBtn.addEventListener('click', () => {
  if (!account) return;
  adjustForm.hidden = false;
  adjustError.hidden = true;
  adjustForm.elements.balance.value = (account.balance / 100).toFixed(2);
  adjustForm.elements.balance.focus();
});

adjustCancel.addEventListener('click', hideAdjust);

adjustForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!repo || !account || !accountId) return;
  const real = parseCents(adjustForm.elements.balance.value, { signed: true });
  const fail = (message) => {
    adjustError.textContent = message;
    adjustError.hidden = false;
  };
  if (real === null) return fail('Escribe el saldo con hasta 2 decimales (puede ser 0 o negativo).');
  const change = real - account.balance;
  if (change === 0) return fail('Es el mismo saldo: no hay nada que ajustar.');
  const submit = adjustForm.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await repo.adjustBalance(account.id, change);
    hideAdjust();
  } catch (err) {
    console.error(err);
    fail('No se pudo ajustar el saldo. Revisa tu conexión e inténtalo de nuevo.');
  } finally {
    submit.disabled = false;
  }
});
