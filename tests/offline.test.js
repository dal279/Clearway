import test from 'node:test';
import assert from 'node:assert/strict';
import { tileOf, tileMeters, corridorTiles, estimateBytes, mb, tripSnapshot, tripName, sameTrip, OFFLINE_MAX_ZOOM } from '../js/offline.js';
import { straightRoute } from './helpers.js';

test('tile math matches the standard web map grid', () => {
  assert.deepEqual(tileOf(0, 0, 1), [1, 1]);
  assert.deepEqual(tileOf(40.7128, -74.006, 12), [1205, 1540]);   // New York City (row 1540.02)
  assert.ok(Math.abs(tileMeters(0, 0) - 40075016.7) < 1);
});

test('the saved map is a strip along the route, detailed only near it', () => {
  const R = straightRoute([40, -75], [40, -74], 300, { steps: [{ loc: [40, -74.5] }] });
  const tiles = corridorTiles(R);
  const zs = new Set(tiles.map(t => t[0]));
  assert.deepEqual([...zs].sort((a, b) => a - b), [5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  assert.ok(Math.max(...zs) === OFFLINE_MAX_ZOOM);
  const z14 = tiles.filter(t => t[0] === 14);
  // ~85 km at ~1.87 km per z14 tile: one or two rows along the road, a little more around the turn
  assert.ok(z14.length > 40 && z14.length < 200, `z14 tiles: ${z14.length}`);
  const [, y40] = tileOf(40, -74.5, 14);
  assert.ok(z14.every(([, , y]) => Math.abs(y - y40) <= 1), 'nothing far from the road at street level');
  assert.equal(new Set(tiles.map(t => t.join('/'))).size, tiles.length, 'no duplicates');
  // a long trip stays a reasonable download
  const long = straightRoute([40, -120], [40, -75], 3000);
  const mbLong = estimateBytes(corridorTiles(long)) / 1e6;
  assert.ok(mbLong > 20 && mbLong < 150, `cross-country estimate ${mbLong.toFixed(0)} MB`);
  assert.equal(mb(5e5), '<1');
  assert.equal(mb(38.4e6), '38');
});

test('a saved trip survives a round trip through storage and knows itself', () => {
  const R = straightRoute([40, -75], [40, -74], 10, { steps: [{ text: 'Head east', loc: [40, -75] }], legLocs: [[-74, 40]] });
  const stops = [{ label: 'Depot, Edison, NJ', lat: 40, lng: -75 }, { label: 'Store, Trenton, NJ', lat: 40, lng: -74 }];
  const state = { route: R, stops, hazards: [{ id: 'w/1', type: 'height', limit: 3.9, level: 'strike' }], fed: [], weigh: [], hosStops: [], avoid: [], notes: ['n'], detours: [] };
  const snap = JSON.parse(JSON.stringify(tripSnapshot(state, { map: { tiles: 10, bytes: 1e6 } })));
  assert.deepEqual(snap.route.coords, R.coords);
  assert.equal(snap.route.cum, undefined, 'indexes are rebuilt on open, not stored');
  assert.equal(snap.hazards[0].limit, 3.9);
  assert.equal(tripName(snap), 'Depot, Edison, NJ → Store, Trenton, NJ');
  assert.ok(sameTrip(snap, stops));
  assert.ok(!sameTrip(snap, [stops[0], { lat: 41, lng: -74 }]));
  assert.ok(!sameTrip(null, stops));
});
