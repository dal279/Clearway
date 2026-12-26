import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ftIn, tons, lbs, hhmm, truckSpec, IN } from '../js/units.js';
import { simplify, snap, snapSegs, pointAt, prepRoute, routeBounds } from '../js/geo.js';
import { parseHeight, parseWeight, limitsOf, analyze, classify, hazSign, hazMargin, VERDICT, exceeds } from '../js/restrictions.js';
import { spec, northRoute, way, DEFAULT_PROFILE } from './helpers.js';

test('units format like US road signs', () => {
  assert.equal(ftIn(13.5 * 12 * IN), '13′6″');
  assert.equal(ftIn(-0.3048), '−1′0″');
  assert.equal(ftIn(4.1148, true), '13 feet 6 inches');
  assert.equal(tons(9071.85), '10 T');
  assert.equal(tons(15 * 907.18474, true), '15 tons');
  assert.equal(lbs(36287.39), '80,000 lb');
  assert.equal(hhmm(3600 * 50 + 60 * 5), '50h 5m');
  assert.equal(hhmm(1500), '25 min');
  const s = truckSpec(DEFAULT_PROFILE);
  assert.ok(Math.abs(s.heightM - 4.1148) < 1e-9 && Math.abs(s.grossKg - 36287.39) < 0.01);
});

test('parseHeight handles the formats mappers use', () => {
  const cases = { '4.1': 4.1, '4.1 m': 4.1, "13'6\"": 4.1148, "13'6": 4.1148, '12 ft': 3.6576, '11′8″': 3.556, '3,9': 3.9, none: null, default: null, '50': null, '': null };
  for (const [v, want] of Object.entries(cases)) {
    const got = parseHeight(v);
    if (want == null) assert.equal(got, null, v); else assert.ok(Math.abs(got - want) < 0.001, `${v} → ${got}`);
  }
});

test('parseWeight: metric tonnes by default, short tons, lbs and kg', () => {
  const cases = { '10': 10000, '10 t': 10000, '20 st': 18143.69, '15 tons': 13607.77, '10000 lbs': 4535.92, '8000 kg': 8000, none: null, '3,5': 3500 };
  for (const [v, want] of Object.entries(cases)) {
    const got = parseWeight(v);
    if (want == null) assert.equal(got, null, v); else assert.ok(Math.abs(got - want) < 0.1, `${v} → ${got}`);
  }
});

test('limitsOf reads every restriction on an element', () => {
  const l = limitsOf({ maxheight: "12'6\"", maxaxleload: '8 st', bridge: 'yes', hgv: 'no' });
  assert.deepEqual(l.map(x => x.type), ['height', 'axle', 'ban']);
  assert.equal(l[0].kind, 'Bridge structure');
});

test('analyze keeps on-route ways, ignores parallel and crossing roads, merges split ways', () => {
  const R = northRoute();
  const els = [
    way(1, 40.810, 40.811, { maxweight: '15 st', bridge: 'yes', name: 'River Rd Bridge' }),
    way(2, 40.820, 40.821, { maxweight: '40' }),
    way(3, 40.830, 40.831, { maxheight: "12'6\"", maxaxleload: '8 st', name: 'Old Underpass' }),
    way(4, 40.840, 40.842, { hgv: 'no', name: 'Parkway' }),
    way(5, 40.8421, 40.844, { hgv: 'no', name: 'Parkway' }),
    way(6, 40.850, 40.851, { maxweight: '5' }, -74.1502),                               // parallel, ~17 m away
    { type: 'way', id: 7, tags: { hgv: 'no' }, geometry: [{ lat: 40.835, lon: -74.152 }, { lat: 40.835, lon: -74.148 }] } // crossing
  ];
  const hz = classify(analyze(R, els), spec());
  assert.deepEqual(hz.map(h => `${h.id}:${h.level}`), ['way/1/weight:strike', 'way/2/weight:ok', 'way/3/height:strike', 'way/3/axle:strike', 'way/4/ban:strike']);
  assert.equal(hazSign(hz[0]).txt, '15 T');
  assert.equal(hazMargin(hz[0]), '50,000 lb over');
  assert.equal(hazMargin(hz[2]), '−1′0″');
  assert.equal(VERDICT.weight[hz[1].level], 'Under the limit');
});

test('classify uses the safety buffer and the 5% weight caution band', () => {
  const R = northRoute();
  const hz = analyze(R, [way(1, 40.81, 40.811, { maxheight: "13'8\"" }), way(2, 40.83, 40.831, { maxweight: '37' })]);
  classify(hz, spec());
  assert.deepEqual(hz.map(h => h.level), ['tight', 'tight']);           // 2″ over the truck, 80,000 lb vs 81,571 lb
  classify(hz, spec({ bufferIn: 0, weightLb: 70000 }));
  assert.deepEqual(hz.map(h => h.level), ['ok', 'ok']);
  assert.ok(exceeds({ type: 'height', limit: 4.15 }, spec()) && !exceeds({ type: 'height', limit: 4.3 }, spec()));
});

test('spatial index gives the same answer as a full scan on a long route', () => {
  const coords = []; for (let i = 0; i < 20000; i++) coords.push([40.5 - i * 0.00008 + 0.02 * Math.sin(i / 300), -74.4 - i * 0.00078]);
  const R = prepRoute({ coords, steps: [] });
  for (let k = 0; k < 200; k++) {
    const i = (k * 97) % 19999, p = [coords[i][0] + 0.0003, coords[i][1] - 0.0002];
    const a = snap(R, p), b = snapSegs(R, p[0], p[1], null);
    assert.ok(Math.abs(a.d - b.d) < 0.01 && Math.abs(a.along - b.along) < 1);
  }
  const far = snap(R, [30, -90]);                                       // far off the route still works
  assert.ok(far.d > 1e5);
});

test('simplify, pointAt and bounds', () => {
  const R = northRoute();
  assert.equal(simplify(R.coords, 8).length, 2);                        // a straight line needs only its ends
  const loop = [...R.coords, ...R.coords.slice(0, -1).reverse()];      // there and back: a round trip
  const sl = simplify(loop, 8);
  assert.equal(sl.length, 3);
  assert.ok(Math.abs(sl[1][0] - R.coords.at(-1)[0]) < 1e-9);          // keeps the far end
  const p = pointAt(R, R.distance / 2);
  assert.ok(Math.abs(p[0] - 40.83) < 1e-4);
  const [s, w, n, e] = routeBounds(R, 0.01);
  assert.ok(s < 40.8 && n > 40.86 && w < -74.15 && e > -74.15);
});

import { wayPoints, spread } from '../js/restrictions.js';

test('a banned road is avoided along its whole length, not just where it meets the route', () => {
  // a 1.7 km "No trucks" road: points every ~150 m, at most 8, ends kept
  const g = Array.from({ length: 5 }, (_, i) => ({ lat: 40, lon: -74.5 + i * 0.005 }));
  const pts = wayPoints({ type: 'way', geometry: g });
  assert.equal(pts.length, 8);
  assert.deepEqual(pts[0], [40, -74.5]);
  assert.deepEqual(pts.at(-1), [40, -74.48]);
  assert.ok(pts.every(([lat, lng]) => lat === 40 && lng >= -74.5 && lng <= -74.48));
  assert.equal(wayPoints({ type: 'node', lat: 40, lon: -74 }), null);
  assert.deepEqual(spread([1, 2, 3, 4, 5, 6, 7, 8, 9], 3), [1, 5, 9]);
});

import { readFileSync, existsSync } from 'node:fs';

test('every file the offline cache lists exists, and every app module is listed', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const shell = [...sw.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
  for (const f of shell) assert.ok(existsSync(new URL('../' + f, import.meta.url)), `sw.js lists ${f}, which doesn't exist`);
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(!/https:\/\/unpkg\.com/.test(html), 'the app loads no libraries from a CDN');
  const modules = [...readFileSync(new URL('../js/app.js', import.meta.url), 'utf8').matchAll(/from '\.\/([\w-]+\.js)'/g)].map(m => 'js/' + m[1]);
  for (const m of modules) assert.ok(shell.includes(m), `${m} is imported by the app but not cached for offline use`);
});
