// Local dev only: writes old-shape movements (Module 3, before accounts: no
// accountId, no delta) for <uid> on the Firestore EMULATOR, for browser checks
// and the migration rehearsal. Usage (emulators running):
//   npm run seed -- <uid> [count=1000] [months=12]
// Deterministic: the same count always gives the same types and amounts (the
// dates follow today, in Mexico City, never in the future). Ids are
// seed-0001, seed-0002...: running it again overwrites the same documents.
// Writes with the emulator's "Bearer owner" token, which bypasses the rules and
// only exists on the emulator. Refuses non-demo projects and non-local hosts.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { shiftMonth, todayMX } from '../../js/dates.js';

const MAX_COUNT = 5000;
const EXPENSES = ['Súper', 'Gasolina', 'Comida', 'Farmacia', 'Transporte', 'Luz', 'Internet', 'Café', 'Ropa', 'Cine'];
const INCOMES = ['Sueldo', 'Freelance', 'Reembolso', 'Venta'];

/**
 * Old-shape movements spread evenly over the `months` months that end in
 * today's month, dated up to `today`, like a household budget: about 6% income
 * ($5,000-$20,000), the rest expenses ($20-$1,600). Every 10th one has no
 * optional fields, like documents saved before Module 3.
 * @param {{ count: number, months: number, today: string }} options
 * @returns {Array<{ id: string, data: { date: string, type: string, amount: number } }>}
 */
export function legacyMovements({ count, months, today }) {
  const random = mulberry32(20261122);
  const currentMonth = today.slice(0, 7);
  const firstMonth = shiftMonth(currentMonth, -(months - 1));
  const movements = [];
  for (let i = 0; i < count; i++) {
    const month = shiftMonth(firstMonth, Math.floor((i * months) / count));
    const [y, m] = month.split('-').map(Number);
    const lastDay = month === currentMonth ? Number(today.slice(8)) : new Date(Date.UTC(y, m, 0)).getUTCDate();
    // Four random() calls per movement in every case, so types and amounts
    // don't depend on the date.
    const day = 1 + Math.floor(random() * lastDay);
    const income = random() < 0.06;
    const amount = income ? 500000 + Math.floor(random() * 1500000) : 2000 + Math.floor(random() * 158000);
    const labels = income ? INCOMES : EXPENSES;
    const label = labels[Math.floor(random() * labels.length)];
    const data = { date: `${month}-${String(day).padStart(2, '0')}`, type: income ? 'income' : 'expense', amount };
    if (i % 10 !== 9) Object.assign(data, { categoryId: null, description: label });
    movements.push({ id: `seed-${String(i + 1).padStart(4, '0')}`, data });
  }
  return movements;
}

/** Income and expense totals in cents. */
export function totals(movements) {
  const sum = (type) => movements.reduce((s, { data }) => s + (data.type === type ? data.amount : 0), 0);
  return { count: movements.length, income: sum('income'), expense: sum('expense') };
}

// Small deterministic PRNG (mulberry32), so every run seeds the same numbers.
function mulberry32(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toFields(data) {
  const value = (v) => (v === null ? { nullValue: null } : typeof v === 'number' ? { integerValue: String(v) } : { stringValue: v });
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, value(v)]));
}

const pesos = (cents) => (cents / 100).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

async function main() {
  const [uid, countArg = '1000', monthsArg = '12'] = process.argv.slice(2);
  const count = Number(countArg);
  const months = Number(monthsArg);
  if (!uid || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)
    || !Number.isInteger(count) || count < 1 || count > MAX_COUNT
    || !Number.isInteger(months) || months < 1 || months > 60) {
    console.error(`Usage: npm run seed -- <uid> [count 1-${MAX_COUNT}, default 1000] [months 1-60, default 12]`);
    process.exit(1);
  }

  const projectId = JSON.parse(readFileSync(new URL('../.firebaserc', import.meta.url), 'utf8')).projects.default;
  if (!projectId.startsWith('demo-')) {
    console.error(`Refusing: project "${projectId}" is not a demo- project. This script is for the emulator only.`);
    process.exit(1);
  }
  const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
    console.error(`Refusing: ${host} is not a local emulator.`);
    process.exit(1);
  }

  const today = todayMX();
  const movements = legacyMovements({ count, months, today });
  const database = `projects/${projectId}/databases/(default)`;
  // Up to 500 writes per commit, the Firestore limit.
  for (let i = 0; i < movements.length; i += 500) {
    const writes = movements.slice(i, i + 500).map(({ id, data }) => ({
      update: { name: `${database}/documents/users/${uid}/transactions/${id}`, fields: toFields(data) },
    }));
    let res;
    try {
      res = await fetch(`http://${host}/v1/${database}/documents:commit`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
        body: JSON.stringify({ writes }),
      });
    } catch {
      console.error(`Could not reach the Firestore emulator at ${host}. Start it first: firebase emulators:start`);
      process.exit(1);
    }
    if (!res.ok) {
      console.error(`Failed (${res.status}): ${await res.text()}`);
      process.exit(1);
    }
  }

  const t = totals(movements);
  console.log(`Seeded ${t.count} old-shape movements in users/${uid}/transactions on the emulator (${projectId}),`
    + ` ${months} months up to ${today}.`);
  console.log(`income ${t.income} (${pesos(t.income)}), expense ${t.expense} (${pesos(t.expense)}),`
    + ` income - expense ${t.income - t.expense} (${pesos(t.income - t.expense)}) [cents].`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
