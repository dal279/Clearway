import test from 'node:test';
import assert from 'node:assert/strict';
import { normIncident, closuresOnRoute, closureHazard, stillClosed, worthOffering } from '../js/closures.js';
import { encodeFlexPolyline, decodeFlexPolyline, corridorChunks, closuresAlong } from '../js/services.js';
import { classify, hazSign, VERDICT } from '../js/restrictions.js';
import { straightRoute } from './helpers.js';

const incident = (id, pts, roadClosed = true) => ({
  location: { shape: { links: [{ points: pts.map(([lat, lng]) => ({ lat, lng })) }] } },
  incidentDetails: { id, roadClosed, type: 'construction', description: { value: 'Bridge work, all lanes closed' }, endTime: '2026-12-23T06:00:00Z' }
});

test('HERE traffic incidents become closures', () => {
  const c = normIncident(incident('77', [[40, -74.503], [40, -74.5], [40, -74.497]]));
  assert.deepEqual([c.id, c.closed, c.text, c.lat, c.lng, c.points.length], ['77', true, 'Bridge work, all lanes closed', 40, -74.5, 3]);
  assert.equal(normIncident(incident('78', [[40, -74.5]], false)).closed, false);
});

test('only closed incidents on the route, ahead of the truck, count', () => {
  const R = straightRoute([40, -75], [40, -74], 400);             // ~85 km along lat 40
  const on = normIncident(incident('on', [[40, -74.503], [40, -74.497]]));
  const beside = normIncident(incident('beside', [[40.01, -74.503], [40.01, -74.497]]));     // a road 1 km north
  const crossing = normIncident(incident('cross', [[39.99, -74.6], [40.0, -74.6], [40.01, -74.6]]));   // a cross street: one point touches
  const open = normIncident(incident('open', [[40, -74.3], [40, -74.29]], false));
  const got = closuresOnRoute(R, [beside, on, crossing, open]);
  assert.deepEqual(got.map(c => c.id), ['on']);
  assert.ok(got[0].along > 40000 && got[0].along < 45000);
  assert.deepEqual(closuresOnRoute(R, [on], { fromAlong: 60000 }), []);           // already behind us
  assert.deepEqual(closuresOnRoute(R, [on], { aheadM: 10000 }), []);              // too far ahead to bother yet
});

test('a closed road that crosses the route, or the other side of a divided highway, does not block the trip', () => {
  const R = straightRoute([40, -75], [40, -74], 400);             // eastbound along lat 40
  // a long closed road passing under the route: only its crossing comes near (real case: Raubsville Rd/Canal Rd under I-78)
  const under = normIncident(incident('under', [[39.99, -74.6005], [39.9997, -74.6001], [40.0, -74.6], [40.0003, -74.5999], [40.01, -74.5995]]));
  // the westbound side of a divided highway, 30 m north, drawn westward
  const otherSide = normIncident(incident('west', [[40.00027, -74.497], [40.00027, -74.503]]));
  // our own side of the divided road, 30 m south, drawn eastward: blocks us
  const ourSide = normIncident(incident('east', [[39.99973, -74.403], [39.99973, -74.397]]));
  // an undivided road closed both ways, drawn against our direction right on the line: blocks us
  const bothWays = normIncident(incident('both', [[40, -74.297], [40, -74.303]]));
  const short = normIncident(incident('spot', [[40, -74.2]]));      // a one-point incident on the road
  assert.deepEqual(closuresOnRoute(R, [under, otherSide, ourSide, bothWays, short]).map(c => c.id), ['east', 'both', 'spot']);
  // a road crossing at a shallow 35° angle (real case near Easton, PA): not on the route
  const shallow = normIncident(incident('shallow', [[39.9985, -74.7025], [39.99925, -74.70125], [40.0, -74.7], [40.00075, -74.69875], [40.0015, -74.6975]]));
  assert.deepEqual(closuresOnRoute(R, [shallow]), []);
});

test('a closure right at a stop is shown as a warning, so you still get a route to it', () => {
  const hz = classify([closureHazard({ id: '1', text: 'Closed due to parade', lat: 40, lng: -74, along: 49500 }),
                       closureHazard({ id: '2', text: 'Bridge work', lat: 40, lng: -74.2, along: 20000 }),
                       { type: 'restrict', raw: 'Violated road that is blocked, due to a traffic incident', along: 49900 },
                       { type: 'restrict', raw: 'Violated vehicle restriction', along: 49900 }],
    { heightM: 4, bufferM: 0.1 }, { stopAlongs: [0, 50000] });
  assert.deepEqual(hz.map(h => h.level), ['tight', 'strike', 'tight', 'strike'], 'only closures and blocked roads near a stop; a truck restriction still blocks');
  assert.equal(VERDICT.closed[hz[0].level], 'Closed near your stop: you may have to stop short');
});

test('a closure is a warning the truck cannot pass', () => {
  const [h] = classify([closureHazard({ id: '9', text: 'Closed for crash', lat: 40, lng: -74, along: 5 })], { heightM: 4, bufferM: 0.1 });
  assert.equal(h.level, 'strike');
  assert.equal(VERDICT[h.type][h.level], 'Road closed');
  assert.equal(hazSign(h).txt, 'CLOSED');
});

test('a reopened road is noticed even when the incident id changed', () => {
  const d = { id: '1', lat: 40, lng: -74.5 };
  assert.equal(stillClosed(d, [normIncident(incident('1', [[40, -74.5]]))]), true);
  assert.equal(stillClosed(d, [normIncident(incident('2', [[40, -74.5005]]))]), true);    // re-issued under a new id
  assert.equal(stillClosed(d, [normIncident(incident('1', [[40, -74.5]], false))]), false);
  assert.equal(stillClosed(d, []), false);
  assert.equal(stillClosed(d, [normIncident(incident('3', [[40.1, -74.5]]))]), false);   // a different closure far away
});

test('only offer the reopened road when it saves real time', () => {
  assert.equal(worthOffering(3600, 3000), 10);
  assert.equal(worthOffering(3600, 3500), 0);                     // under 3 minutes
  assert.equal(worthOffering(20 * 3600, 20 * 3600 - 240), 0);     // 4 min on a 20 h trip is noise
});

test('traffic corridors: polyline round-trips and long routes split at 300 points', async () => {
  const pts = [[40, -75], [40.00001, -74.99], [39.5, -74.2], [41.25, -73.1]];
  assert.deepEqual(decodeFlexPolyline(encodeFlexPolyline(pts)), pts);
  const zig = Array.from({ length: 1000 }, (_, i) => [40 + (i % 2) * 0.01, -75 + i * 0.001]);
  const chunks = corridorChunks(zig);
  assert.ok(chunks.length >= 4 && chunks.every(c => c.length <= 300));
  assert.deepEqual(chunks[1][0], chunks[0].at(-1));               // no gap between corridors
  const urls = [];
  globalThis.fetch = async u => { urls.push(String(u)); return { ok: true, json: async () => ({ results: [incident('5', [[40, -74.9]])] }) }; };
  const got = await closuresAlong('k', zig);
  assert.equal(urls.length, chunks.length);
  assert.ok(urls[0].startsWith('https://data.traffic.hereapi.com/v7/incidents?in=corridor%3A') && urls[0].includes('r%3D50') && urls[0].includes('locationReferencing=shape'));
  assert.equal(got.length, 1);                                    // the same incident from every corridor, once
});
