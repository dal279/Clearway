import test from 'node:test';
import assert from 'node:assert/strict';
import { fuelPlan, fuelWindow } from '../js/fuel.js';

const MI = 1609.344;
test('a short trip on a full tank needs no fuel stop', () => {
  const p = fuelPlan(300 * MI, { tankGal: 200, mpg: 6.5, fuelPct: 100, reservePct: 25, dieselPrice: 4 });
  assert.equal(p.stops.length, 0);
  assert.ok(Math.abs(p.gallons - 300 / 6.5) < 0.01);
  assert.ok(Math.abs(p.cost - 4 * 300 / 6.5) < 0.01);
  assert.equal(p.rangeMi, 975);                                     // 150 usable gallons × 6.5 mpg
});

test('fill-ups fall where the fuel would reach the reserve', () => {
  const p = fuelPlan(2800 * MI, { tankGal: 200, mpg: 6.5, fuelPct: 50, reservePct: 25, dieselPrice: 4 });
  assert.equal(Math.round(p.firstMi), 325);                         // half a tank, down to a quarter
  assert.deepEqual(p.stops.map(s => Math.round(s.along / MI)), [325, 1300, 2275]);
});

test('missing numbers fall back to a full tank and no reserve, not to nothing', () => {
  const p = fuelPlan(3000 * MI, { tankGal: 200, mpg: 6.5, fuelPct: undefined, reservePct: '' });
  assert.equal(Math.round(p.firstMi), 1300); assert.equal(p.stops.length, 2);
});

test('starting at or below the reserve means fuel right away', () => {
  assert.equal(fuelPlan(500 * MI, { tankGal: 200, mpg: 6.5, fuelPct: 20, reservePct: 25 }).stops[0].along, 0);
});

test('diesel is searched in the stretch before the fill-up is due, never behind you', () => {
  const a = fuelWindow(400 * MI);
  assert.ok(Math.abs(a.fromAlong - 250 * MI) < 1 && Math.abs(a.aheadM - 150 * MI) < 1);
  const w = fuelWindow(400 * MI, 380 * MI);
  assert.equal(w.fromAlong, 380 * MI); assert.ok(Math.abs(w.aheadM - 20 * MI) < 1);
});
