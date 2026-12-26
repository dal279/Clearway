import test from 'node:test';
import assert from 'node:assert/strict';
import { CATEGORIES, alongQuery, placesAlong, searchAlong } from '../js/along.js';
import { straightRoute } from './helpers.js';
import { MI } from '../js/units.js';

const R = straightRoute([40, -75], [40, -73], 400);              // ~170 km along lat 40
const P = (id, lat, lng, tags) => ({ id, lat, lng, tags });
const pois = [
  P('a', 40.003, -74.5, { amenity: 'fuel', name: 'Pilot Travel Center', hgv: 'yes' }),
  P('a2', 40.0032, -74.5005, { amenity: 'fuel', name: 'Pilot Travel Center' }),          // same place, second OSM object
  P('b', 40.001, -74.9, { amenity: 'fuel', brand: "Love's", 'fuel:diesel': 'yes' }),
  P('c', 40.002, -74.7, { amenity: 'fuel', name: 'Corner Gas' }),                          // no diesel tag, not a truck brand
  P('d', 40.05, -74.6, { amenity: 'fuel', name: 'Far Diesel', 'fuel:diesel': 'yes' }),      // 5.5 km off the route
  P('e', 40.0, -73.2, { amenity: 'fuel', name: 'Way Ahead', hgv: 'yes' }),                  // ~150 km ahead
  P('f', 40.004, -74.4, { highway: 'rest_area', name: 'Turnpike Rest Area' }),
  P('g', 40.0005, -74.3, { amenity: 'parking', hgv: 'designated' }),
  P('h', 40.002, -74.45, { amenity: 'fast_food', name: 'Burger Stop' })
];

test('diesel: truck stops and diesel stations near the road, in the order you reach them', () => {
  const got = placesAlong(R, pois, 'diesel');
  assert.deepEqual(got.map(p => p.name), ["Love's", 'Pilot Travel Center', 'Way Ahead']);
  assert.deepEqual(got.map(p => p.kind), ['Truck stop', 'Truck stop', 'Truck stop']);
  assert.ok(got[1].off > 300 && got[1].off < 400);               // ~330 m off the route
  assert.ok(got[0].along < got[1].along);
});

test('only the road ahead when driving, and only so far', () => {
  const from = R.cum[100];                                       // past Love's at -74.9
  assert.deepEqual(placesAlong(R, pois, 'diesel', { fromAlong: from }).map(p => p.name), ['Pilot Travel Center', 'Way Ahead']);
  assert.deepEqual(placesAlong(R, pois, 'diesel', { aheadM: 80 * MI }).map(p => p.name), ["Love's", 'Pilot Travel Center']);
});

test('parking, rest areas and food each find their own kind', () => {
  assert.deepEqual(placesAlong(R, pois, 'parking').map(p => [p.name, p.kind]), [['Turnpike Rest Area', 'Rest area'], ['Truck parking', 'Truck parking']]);
  assert.deepEqual(placesAlong(R, pois, 'rest').map(p => p.name), ['Turnpike Rest Area']);
  assert.deepEqual(placesAlong(R, pois, 'food').map(p => [p.name, p.kind]), [['Burger Stop', 'Fast food']]);
});

test('Overpass query covers the road with the right reach', () => {
  const q = alongQuery(R.coords, 'parking');
  assert.match(q, /nwr\["amenity"="parking"\]\["hgv"~"\^\(yes\|designated\)\$"\]\(around:2000,40\.0000,-75\.0000/);
  assert.match(q, /nwr\["highway"~"\^\(services\|rest_area\)\$"\]\(around:2000,/);
  assert.equal(CATEGORIES.food.reach, 800);
});

test('offline data is used when it covers the road; otherwise Overpass', async () => {
  const offline = await searchAlong(R, 'diesel', { offline: async () => pois });
  assert.equal(offline.length, 3);
  const calls = [];
  globalThis.fetch = async (url, opts) => { calls.push(opts.body); return { ok: true, status: 200, json: async () => ({ elements: [{ type: 'node', id: 1, lat: 40.001, lon: -74.2, tags: { amenity: 'fuel', hgv: 'yes', name: 'TA' } }] }) }; };
  const online = await searchAlong(R, 'diesel', { offline: async () => null, overpassOpts: { attempts: 1, timeoutMs: 1000 } });
  assert.deepEqual(online.map(p => p.name), ['TA']);
  assert.match(decodeURIComponent(calls[0]), /amenity"="fuel"\]\(around:1500,/);
});
