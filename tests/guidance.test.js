import test from 'node:test';
import assert from 'node:assert/strict';
import { MANEUVERS, manOSRM, manHERE, manORS, arrowSvg, speedSpans, speedAt, mphSign, speedMonitor } from '../js/guidance.js';
import { MPH } from '../js/units.js';
import { straightRoute } from './helpers.js';

test('every router speaks the same maneuver names', () => {
  assert.equal(manOSRM({ type: 'turn', modifier: 'slight left' }), 'slight-left');
  assert.equal(manOSRM({ type: 'end of road', modifier: 'right' }), 'right');
  assert.equal(manOSRM({ type: 'off ramp', modifier: 'slight right' }), 'exit-right');
  assert.equal(manOSRM({ type: 'on ramp', modifier: 'left' }), 'ramp-left');
  assert.equal(manOSRM({ type: 'fork', modifier: 'slight left' }), 'fork-left');
  assert.equal(manOSRM({ type: 'roundabout', modifier: 'right' }), 'roundabout');
  assert.equal(manOSRM({ type: 'new name', modifier: 'straight' }), 'straight');
  assert.equal(manOSRM({ type: 'continue', modifier: 'uturn' }), 'uturn');
  assert.equal(manHERE({ action: 'turn', direction: 'left', severity: 'light' }), 'slight-left');
  assert.equal(manHERE({ action: 'turn', direction: 'right', severity: 'heavy' }), 'sharp-right');
  assert.equal(manHERE({ action: 'turn', direction: 'right' }), 'right');
  assert.equal(manHERE({ action: 'exit', direction: 'right' }), 'exit-right');
  assert.equal(manHERE({ action: 'keep', direction: 'middle' }), 'straight');
  assert.equal(manHERE({ action: 'roundaboutExit' }), 'roundabout');
  assert.equal(manHERE({ action: 'continueHighway' }), 'straight');
  assert.equal(manORS(1), 'right');
  assert.equal(manORS(9), 'uturn');
  assert.equal(manORS(11), 'depart');
  assert.equal(manORS(99), 'straight');
  for (const m of MANEUVERS) assert.match(arrowSvg(m), /^<svg class="arrow"/);
  assert.match(arrowSvg('right'), /scaleX\(-1\)/);                 // right is the left arrow mirrored
});

test('speed limits along the route', () => {
  const spans = [{ offset: 0, maxSpeed: 24.58 }, { offset: 50, maxSpeed: 24.58 }, { offset: 100, maxSpeed: 29.06 }, { offset: 150, maxSpeed: 'unlimited' }, { offset: 180, notices: [0] }];
  const sp = speedSpans(spans, 0);
  assert.deepEqual(sp.map(s => s.idx), [0, 100, 150]);             // same limit twice in a row is one stretch
  const R = straightRoute([40, -75], [40, -74], 200, { speeds: sp });
  assert.equal(mphSign(speedAt(R, 0)), 55);
  assert.equal(mphSign(speedAt(R, R.cum[120])), 65);
  assert.equal(speedAt(R, R.cum[160]), Infinity);
  assert.equal(mphSign(Infinity), null);
  assert.equal(speedAt(straightRoute([40, -75], [40, -74]), 100), null);
});

test('speeding warning waits, then warns once in a while', () => {
  const m = speedMonitor({ overMph: 5, holdMs: 5000, quietMs: 120000 }), lim = 55 * MPH;
  assert.equal(m.update({ mps: 59 * MPH, limitMps: lim, t: 0 }), 'ok');        // within 5 mph
  assert.equal(m.update({ mps: 64 * MPH, limitMps: lim, t: 1000 }), 'over');
  assert.equal(m.update({ mps: 64 * MPH, limitMps: lim, t: 6500 }), 'warn');
  assert.equal(m.update({ mps: 64 * MPH, limitMps: lim, t: 9000 }), 'over');   // not again so soon
  assert.equal(m.update({ mps: 50 * MPH, limitMps: lim, t: 10000 }), 'ok');
  assert.equal(m.update({ mps: 70 * MPH, limitMps: null, t: 11000 }), 'ok');  // no known limit, no nagging
  assert.equal(m.update({ mps: 70 * MPH, limitMps: lim, t: 200000 }), 'over');
  assert.equal(m.update({ mps: 70 * MPH, limitMps: lim, t: 206000 }), 'warn');
});
