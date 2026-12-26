import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepRoute } from '../js/geo.js';
import { MI } from '../js/units.js';
import { timeline, driveSeconds, alongAt, planHOS, stopKind, pickStops, findStops } from '../js/hos.js';
import { spec, mockFetch, json } from './helpers.js';

/** A long straight route west along 40°N with one step per ~100 km, given speeds */
function longRoute(km, kmh = 100, engine = 'here') {
  const coords = [], steps = [];
  for (let i = 0; i <= km; i++) coords.push([40, -74 - i * (1 / 85.39)]);          // ~1 km per point
  for (let i = 0; i < km; i += 100) steps.push({ text: 'go', dist: Math.min(100, km - i) * 1000, dur: Math.min(100, km - i) / kmh * 3600, idx: i });
  return prepRoute({ coords, steps, duration: km / kmh * 3600, engine });
}

test('timeline caps car-routing speeds at the truck top speed but trusts truck engines', () => {
  const car = longRoute(1000, 120, 'osrm'), truck = longRoute(1000, 120, 'here');
  const s = spec();                                                       // maxMph 65 ≈ 104.6 km/h
  const tc = driveSeconds(timeline(car, s)), tt = driveSeconds(timeline(truck, s));
  assert.ok(Math.abs(tt - 1000 / 120 * 3600) < 1);                         // HERE durations kept as-is
  assert.ok(Math.abs(tc - car.distance / (65 * MI / 3600)) < 120, `${tc}`);
  const tl = timeline(truck, s);
  assert.ok(Math.abs(alongAt(tl, driveSeconds(tl) / 2) - truck.distance / 2) < 2000);
});

test('HOS: breaks after 8 h, rests at 11 h, and the 14-hour window counts breaks', () => {
  // 2,000 km at 100 km/h = 20 h of driving
  const tl = timeline(longRoute(2000, 100), spec());
  const start = new Date('2026-12-22T06:00:00');
  const p = planHOS(tl, { start });
  assert.deepEqual(p.stops.map(s => s.type), ['break', 'rest', 'break']);
  assert.equal(Math.round(p.stops[0].driven / 3600), 8);
  assert.equal(Math.round(p.stops[1].driven / 3600 * 10) / 10, 11);        // 11 h driving, 11.5 h on duty
  // 20 h driving + 2 × 30 min + 10 h rest = 31 h
  assert.equal(Math.round(p.tripSecs / 360) / 10, 31);
  assert.equal(p.arrival.toISOString(), new Date(+start + 31 * 3600e3).toISOString());
});

test('HOS: hours already used today and the 70-hour cycle', () => {
  const tl = timeline(longRoute(600, 100), spec());                       // 6 h driving
  assert.deepEqual(planHOS(tl, { used: { drive: 9, duty: 10 } }).stops.map(s => s.type), ['rest']);
  assert.deepEqual(planHOS(tl, { used: { drive: 0, duty: 0, cycle: 67 } }).stops.map(s => s.type), ['restart']);
  assert.equal(planHOS(tl).stops.length, 0);
});

test('truck-stop picking: kinds, inside the window, latest first, near the route only', () => {
  assert.equal(stopKind({ amenity: 'fuel', name: "Love's Travel Stop" }), 'Truck stop');
  assert.equal(stopKind({ amenity: 'fuel', hgv: 'yes' }), 'Truck stop');
  assert.equal(stopKind({ amenity: 'fuel', name: 'Shell' }), null);
  assert.equal(stopKind({ highway: 'rest_area', hgv: 'no' }), null);
  const R = longRoute(600, 100);
  const at = km => [40.004, -74 - km / 85.39];                           // ~450 m north of the route
  const pois = [
    { id: 'a', lat: at(250)[0], lng: at(250)[1], tags: { highway: 'rest_area' } },
    { id: 'b', lat: at(290)[0], lng: at(290)[1], tags: { amenity: 'fuel', hgv: 'yes', name: 'Pilot' } },
    { id: 'c', lat: at(310)[0], lng: at(310)[1], tags: { amenity: 'fuel', hgv: 'yes' } },     // past the stop point
    { id: 'd', lat: 40.2, lng: at(280)[1], tags: { highway: 'services' } },                  // 22 km off route
    { id: 'e', lat: at(150)[0], lng: at(150)[1], tags: { highway: 'services' } }             // too early
  ];
  const got = pickStops(R, pois, 300000, { window: 100000 });
  assert.deepEqual(got.map(p => p.id), ['b', 'a']);
  assert.equal(got[0].kind, 'Truck stop');
});

test('truck-stop search: offline data first, and a dead map server is reported, not shown as "none found"', async () => {
  const R = longRoute(600, 100);
  const stops = [{ along: 300000 }];
  const offline = async () => [{ id: 'x', lat: 40.004, lng: -74 - 290 / 85.39, tags: { amenity: 'fuel', hgv: 'yes', name: 'Offline Pilot' } }];
  assert.equal((await findStops(R, stops, { offline }))[0][0].tags.name, 'Offline Pilot');
  mockFetch([[/interpreter/, () => json({}, 504)]]);
  const got = await findStops(R, stops, { offline: async () => null, overpassOpts: { attempts: 2, wait: async () => {} } });
  assert.match(got[0].error, /busy \(504\)/);
});
