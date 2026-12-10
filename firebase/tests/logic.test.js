// Unit tests for the budget app's pure logic (js/, no DOM, no Firebase calls).
// They don't need the emulator; npm test runs them with the rules tests.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { shiftMonth, timestampMX, todayMX } from '../../js/dates.js';
import { deltaOf, formatMXN, MAX_CENTS, parseCents } from '../../js/money.js';

describe('todayMX: the date in America/Mexico_City', () => {
  test('uses the Mexico City date, not the UTC date', () => {
    // 23:59:59 in Mexico City is already the next day in UTC.
    assert.equal(todayMX(new Date('2026-11-23T05:59:59Z')), '2026-11-22');
    assert.equal(todayMX(new Date('2026-11-23T06:00:00Z')), '2026-11-23');
  });

  test('changes year at Mexico City midnight', () => {
    assert.equal(todayMX(new Date('2027-01-01T05:59:59Z')), '2026-12-31');
    assert.equal(todayMX(new Date('2027-01-01T06:00:00Z')), '2027-01-01');
  });

  test('stays UTC-6 in summer (no daylight saving time since 2022)', () => {
    assert.equal(todayMX(new Date('2026-07-01T05:30:00Z')), '2026-06-30');
    assert.equal(todayMX(new Date('2026-07-01T06:00:00Z')), '2026-07-01');
  });

  test('defaults to the current instant', () => {
    assert.match(todayMX(), /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
  });
});

describe('shiftMonth', () => {
  test('moves forward and backward, across years', () => {
    assert.equal(shiftMonth('2026-11', 0), '2026-11');
    assert.equal(shiftMonth('2026-11', 1), '2026-12');
    assert.equal(shiftMonth('2026-12', 1), '2027-01');
    assert.equal(shiftMonth('2026-01', -1), '2025-12');
    assert.equal(shiftMonth('2026-11', 12), '2027-11');
    assert.equal(shiftMonth('2026-03', -14), '2025-01');
  });
});

describe('timestampMX', () => {
  test('is YYYY-MM-DD-HHmm in Mexico City, with hours 00-23', () => {
    assert.equal(timestampMX(new Date('2026-11-22T19:40:30Z')), '2026-11-22-1340');
    assert.equal(timestampMX(new Date('2026-11-23T05:59:00Z')), '2026-11-22-2359');
    assert.equal(timestampMX(new Date('2026-11-23T06:00:00Z')), '2026-11-23-0000');
  });
});

describe('money', () => {
  test('parseCents reads pesos with up to 2 decimals as whole cents, > 0 by default', () => {
    assert.equal(parseCents('1,234.5'), 123450);
    assert.equal(parseCents(' 12 '), 1200);
    assert.equal(parseCents('0.07'), 7);
    assert.equal(parseCents('$99.99'), 9999);
    for (const bad of ['', '0', '0.00', '-5', '1.234', 'abc', '1e3', '12.']) assert.equal(parseCents(bad), null, bad);
    assert.equal(parseCents(String(MAX_CENTS / 100)), MAX_CENTS);
    assert.equal(parseCents(String(MAX_CENTS / 100 + 1)), null);
  });

  test('parseCents with signed: true also takes 0 and negative balances', () => {
    assert.equal(parseCents('0', { signed: true }), 0);
    assert.equal(parseCents('-1,500.25', { signed: true }), -150025);
    assert.equal(parseCents('--1', { signed: true }), null);
  });

  test('deltaOf: +amount for income, -amount for expense; formatMXN', () => {
    assert.equal(deltaOf('income', 500), 500);
    assert.equal(deltaOf('expense', 500), -500);
    assert.equal(formatMXN(123450), '$1,234.50');
    assert.equal(formatMXN(-150025), '-$1,500.25');
  });
});
