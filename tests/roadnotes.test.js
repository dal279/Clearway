import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIncline, grades, crossings, curves, roadNotes, noteText } from '../js/roadnotes.js';
import { prepRoute } from '../js/geo.js';

const line = (pts, n = 200) => {
  const out = [];
  for (let k = 0; k < pts.length - 1; k++) for (let i = 0; i < n; i++) { const t = i / n; out.push([pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t]); }
  out.push(pts.at(-1));
  return prepRoute({ coords: out, duration: 3600, steps: [] });
};
const east = line([[40, -75], [40, -74.9]]);                       // ~8.5 km due east
const way = (id, tags, pts) => ({ type: 'way', id, tags, geometry: pts.map(([lat, lon]) => ({ lat, lon })) });

test('incline tags read as signed percent', () => {
  assert.equal(parseIncline('8%'), 8);
  assert.equal(parseIncline('-7 %'), -7);
  assert.ok(Math.abs(parseIncline('5°') - 8.75) < 0.01);
  assert.equal(parseIncline('up'), null);
  assert.equal(parseIncline('steep'), null);
});

test('a grade is uphill or downhill in the direction you drive', () => {
  const up = grades(east, [way(1, { highway: 'primary', incline: '7%' }, [[40, -74.98], [40, -74.96]])]);
  assert.equal(up.length, 1); assert.equal(up[0].down, false); assert.equal(up[0].pct, 7);
  assert.ok(up[0].lengthM > 1500 && up[0].lengthM < 1800);
  const drawnBackwards = grades(east, [way(2, { highway: 'primary', incline: '7%' }, [[40, -74.96], [40, -74.98]])]);
  assert.equal(drawnBackwards[0].down, true, 'the way points west, so 7% up for it is down for an eastbound truck');
  assert.equal(grades(east, [way(3, { highway: 'primary', incline: '4%' }, [[40, -74.98], [40, -74.96]])]).length, 0, 'under 6% is not worth a warning');
  assert.equal(grades(east, [way(4, { highway: 'primary', incline: '9%' }, [[39.99, -74.97], [40.01, -74.97]])]).length, 0, 'a road crossing the route is not on it');
});

test('pieces of one hill become one note', () => {
  const g = grades(east, [way(1, { highway: 'motorway', incline: '-6%' }, [[40, -74.99], [40, -74.98]]), way(2, { highway: 'motorway', incline: '-8%' }, [[40, -74.98], [40, -74.97]])]);
  assert.equal(g.length, 1); assert.equal(g[0].down, true); assert.equal(g[0].pct, 8);
  assert.match(noteText(g[0]).what, /^8% downgrade for 1\.\d mi$/);
});

test('railroad crossings on the route, one per spot', () => {
  const c = crossings(east, [
    { type: 'node', id: 1, lat: 40, lon: -74.95, tags: { railway: 'level_crossing' } },
    { type: 'node', id: 2, lat: 40.00002, lon: -74.95005, tags: { railway: 'level_crossing' } },
    { type: 'node', id: 3, lat: 40.01, lon: -74.95, tags: { railway: 'level_crossing' } }]);
  assert.equal(c.length, 1);
  assert.match(noteText(c[0], { hazmat: true }).speak('a quarter mile'), /Hazmat stop required/);
});

test('sharp bends in the road are found, straight roads and turns you take are not', () => {
  assert.equal(curves(east).length, 0);
  const bend = line([[40, -75], [40, -74.95], [40.04, -74.95]], 120);  // east, then a hard left to the north
  const c = curves(bend);
  assert.equal(c.length, 1); assert.equal(c[0].left, true); assert.ok(Math.abs(c[0].along - 4260) < 200);
  bend.steps = [{ along: 4260, man: 'left' }];
  assert.equal(curves(bend).length, 0, 'a turn with an instruction is a turn, not a curve');
});

test('roadNotes puts everything in route order', () => {
  const n = roadNotes(east, [way(1, { highway: 'primary', incline: '7%' }, [[40, -74.92], [40, -74.91]]), { type: 'node', id: 1, lat: 40, lon: -74.97, tags: { railway: 'level_crossing' } }]);
  assert.deepEqual(n.map(x => x.type), ['rail', 'grade']);
});
