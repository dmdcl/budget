// Montos de la app, sin DOM ni Firebase: centavos enteros de MXN.

/** Mismo límite que firestore.rules: 1,000,000,000.00 MXN. */
export const MAX_CENTS = 100000000000;

const mxn = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });

/** 123450 -> '$1,234.50'; negativos con signo: '-$1,234.50'. */
export function formatMXN(cents) {
  return mxn.format(cents / 100);
}

/**
 * '1,234.5' -> 123450 centavos; null si no es un monto válido. Por defecto,
 * mayor que 0 (movimientos). { signed: true } acepta un '-' inicial y el 0
 * (saldos: una cuenta puede estar en 0 o en negativo).
 * @param {string} text
 * @param {{ signed?: boolean }} [options]
 */
export function parseCents(text, { signed = false } = {}) {
  const m = String(text).trim().replace(/,/g, '').match(/^(-)?\$?(\d+)(?:\.(\d{1,2}))?$/);
  if (!m || (m[1] && !signed)) return null;
  const abs = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  if (abs > MAX_CENTS) return null;
  if (!signed) return abs > 0 ? abs : null;
  return m[1] ? -abs : abs;
}

/** Cambio de saldo de un movimiento: +monto si es ingreso, -monto si es gasto. */
export function deltaOf(type, amount) {
  return type === 'income' ? amount : -amount;
}
