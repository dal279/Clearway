import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepRoute } from '../js/geo.js';
import { analyze, classify, hazSign, VERDICT } from '../js/restrictions.js';
import { addressVariants, geocode, suggest, reverseGeocode, encodeTrip, decodeTrip, routeOSRM, routeOSRMAll, routeHERE, hereHazards, decodeFlexPolyline, overpass, osrmText, photonLabel } from '../js/services.js';
import { fedConcern, fedLabel, fedNearRoute, fedPopup } from '../js/federal.js';
import { spec, northRoute, mockFetch, json, encodeFlex } from './helpers.js';

test('address variants cover numbered-route spellings without mangling ZIP codes', () => {
  assert.deepEqual(addressVariants('2170 NJ-27, Edison, NJ'), ['2170 NJ-27, Edison, NJ', '2170 Route 27, Edison, NJ', '2170 State Route 27, Edison, NJ', '2170 Highway 27, Edison, NJ', 'NJ-27, Edison, NJ']);
  assert.deepEqual(addressVariants('500 Main St, Springfield, IL 62701'), ['500 Main St, Springfield, IL 62701', 'Main St, Springfield, IL 62701']);
});

test('geocode: lat,lng passthrough, HERE first with a key, Nominatim variants, then Photon', async () => {
  assert.deepEqual(await geocode('40.5, -74.3'), { lat: 40.5, lng: -74.3, label: '40.5, -74.3' });
  let calls = mockFetch([['geocode.search.hereapi.com', () => json({ items: [{ title: 'x', address: { label: '2170 State Route 27, Edison, NJ 08817' }, position: { lat: 40.528, lng: -74.381 } }] })]]);
  const h = await geocode('2170 State Route 27, Edison, NJ', { hereKey: 'K' });
  assert.equal(h.label, '2170 State Route 27, Edison, NJ 08817');
  assert.equal(calls.length, 1);
  calls = mockFetch([
    ['nominatim', () => json([])],
    ['photon.komoot.io', () => json({ features: [{ geometry: { coordinates: [-119.05, 35.29] }, properties: { name: 'Costco', housenumber: '4900', street: 'Panama Lane', city: 'Bakersfield', state: 'California' } }] })]
  ]);
  const p = await geocode('Costco Panama Lane');
  assert.equal(p.label, 'Costco, 4900 Panama Lane, Bakersfield, California');
  assert.equal(calls.filter(c => c.url.includes('nominatim')).length, 1);   // no house number or route number: one spelling to try
});

test('suggest uses Photon (Nominatim forbids typeahead) and skips short input', async () => {
  const calls = mockFetch([['photon.komoot.io', () => json({ features: [{ geometry: { coordinates: [-74.38, 40.53] }, properties: { name: 'Amazon LGA9', housenumber: '2170', street: 'Lincoln Highway', city: 'Edison', state: 'New Jersey' } }] })]]);
  assert.deepEqual(await suggest('am'), []);
  const s = await suggest('amazon edison', { near: [40.5, -74.4] });
  assert.equal(s[0].label, 'Amazon LGA9, 2170 Lincoln Highway, Edison, New Jersey');
  assert.ok(calls[0].url.includes('lat=40.5') && calls.every(c => !c.url.includes('nominatim')));
  assert.equal(photonLabel({ name: '12 Main St', housenumber: '12', street: 'Main St', city: 'X' }), '12 Main St, X');
});

test('reverse geocoding and shareable trip links', async () => {
  mockFetch([['photon.komoot.io/reverse', () => json({ features: [{ properties: { name: 'Amazon LGA9', housenumber: '2170', street: 'Lincoln Highway', city: 'Edison', state: 'New Jersey' } }] })]]);
  assert.equal(await reverseGeocode(40.53, -74.38), 'Amazon LGA9, 2170 Lincoln Highway, Edison, New Jersey');
  mockFetch([['photon.komoot.io/reverse', () => json({}, 500)]]);
  assert.equal(await reverseGeocode(40.53, -74.38), null);
  const stops = [{ lat: 40.527861, lng: -74.381029, label: 'Amazon LGA9' }, { lat: 35.2978, lng: -119.0585, label: 'Costco, Bakersfield' }];
  const back = decodeTrip(encodeTrip(stops));
  assert.deepEqual(back, [{ lat: 40.52786, lng: -74.38103, label: 'Amazon LGA9' }, { lat: 35.2978, lng: -119.0585, label: 'Costco, Bakersfield' }]);
  assert.equal(decodeTrip('[[1,2,"a"]]'), null);                            // needs two stops
  assert.equal(decodeTrip('[[100,2,"a"],[1,2,"b"]]'), null);                // impossible latitude
  assert.equal(decodeTrip('not json'), null);
});

test('OSRM multi-stop request and directions use route numbers', async () => {
  const calls = mockFetch([['router.project-osrm.org', () => json({ code: 'Ok', routes: [{ duration: 100, geometry: { coordinates: [[-74, 40], [-74, 40.01], [-74, 40.02]] },
    legs: [{ steps: [{ distance: 1000, duration: 60, ref: 'I 40', name: 'Purple Heart Trail', maneuver: { type: 'depart', location: [-74, 40] } }, { distance: 0, duration: 0, maneuver: { type: 'arrive', location: [-74, 40.01] } }] },
           { steps: [{ distance: 1100, duration: 40, ref: 'NJ 27', name: 'Lincoln Highway', maneuver: { type: 'turn', modifier: 'left', location: [-74, 40.01] } }, { distance: 0, duration: 0, maneuver: { type: 'arrive', location: [-74, 40.02] } }] }] }] })]]);
  const r = prepRoute(await routeOSRM([{ lat: 40, lng: -74 }, { lat: 40.01, lng: -74 }, { lat: 40.02, lng: -74 }]));
  assert.ok(calls[0].url.includes('-74,40;-74,40.01;-74,40.02'));
  assert.deepEqual(r.steps.map(s => s.text), ['Head out onto I-40 (Purple Heart Trail)', 'Arrive at stop', 'Turn left onto NJ-27 (Lincoln Highway)', 'Arrive at your destination']);
  assert.equal(osrmText({ ref: 'I 40', name: 'Purple Heart Trail', maneuver: { type: 'continue' } }), 'Continue onto I-40 (Purple Heart Trail)');
});

test('HERE flexible polyline decodes the spec example', () => {
  assert.deepEqual(decodeFlexPolyline('BFoz5xJ67i1B1B7PzIhaxL7Y'), [[50.10228, 8.69821], [50.10201, 8.69567], [50.10063, 8.6915], [50.09878, 8.68752]]);
});

test('HERE truck route: vehicle params, via stops, sections joined, notices located and judged', async () => {
  const s1 = [], s2 = []; for (let i = 0; i <= 50; i++) s1.push([40.5 + i * 0.001, -74.4]); for (let i = 0; i <= 50; i++) s2.push([40.55, -74.4 - i * 0.001]);
  const notice = (cause, d) => ({ title: 'Violated vehicle restriction.', code: 'violatedVehicleRestriction', severity: 'critical', details: [{ type: 'restriction', cause, ...d }] });
  const calls = mockFetch([['router.hereapi.com', () => json({ routes: [{ sections: [
    { polyline: encodeFlex(s1), summary: { duration: 600 }, actions: [{ action: 'depart', instruction: 'Head north', length: 5500, duration: 300, offset: 0 }],
      spans: [{ offset: 0 }, { offset: 20, notices: [0] }, { offset: 25 }], notices: [notice('height limit of 380 cm', { maxHeight: 380 }), { title: 'info', severity: 'info' }] },
    { polyline: encodeFlex(s2), summary: { duration: 400 }, actions: [{ action: 'turn', instruction: 'Turn left onto Main St', length: 4200, duration: 200, offset: 0 }],
      spans: [{ offset: 0 }, { offset: 30, notices: [0] }], notices: [notice('gross weight limit of 9000 kg', { maxGrossWeight: 9000 })] }] }] })]]);
  const r = prepRoute(await routeHERE([{ lat: 40.5, lng: -74.4 }, { lat: 40.55, lng: -74.4 }, { lat: 40.55, lng: -74.45 }], spec(), 'KEY', [[40.52, -74.4]]));
  const u = decodeURIComponent(calls[0].url);
  for (const want of ['transportMode=truck', 'vehicle[height]=412', 'vehicle[grossWeight]=36287', 'via=40.55,-74.4', 'avoid[areas]=bbox:']) assert.ok(u.includes(want), want);
  assert.equal(r.coords.length, 101);
  assert.deepEqual(r.legs, [50, 100]);
  const hz = classify(analyze(r, [], hereHazards(r)), spec());
  assert.deepEqual(hz.map(h => [hazSign(h).txt, VERDICT[h.type][h.level]]), [['12′6″', 'Will not fit'], ['9.9 T', 'Over the weight limit']]);
  assert.ok(Math.abs(hz[1].along - r.cum[80]) < 1);
});

test('HERE errors explain a bad key', async () => {
  mockFetch([['router.hereapi.com', () => json({ title: 'Unauthorized' }, 401)]]);
  await assert.rejects(routeHERE([{ lat: 1, lng: 1 }, { lat: 2, lng: 2 }], spec(), 'BAD'), /Unauthorized \(check the HERE API key/);
});

test('Overpass: retries across mirrors and rejects 200-with-error-page answers', async () => {
  let n = 0;
  mockFetch([[/interpreter/, () => {
    n++;
    if (n === 1) return json({}, 502);
    if (n === 2) return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } };
    return json({ elements: [{ type: 'node', id: 1 }] });
  }]]);
  const j = await overpass('[out:json];', { wait: async () => {} });
  assert.equal(j.elements.length, 1);
  assert.equal(n, 3);
  mockFetch([[/interpreter/, () => json({}, 504)]]);
  await assert.rejects(overpass('x', { attempts: 2, wait: async () => {} }), /busy \(504\)/);
});

test('federal records: concerns, labels and route matching', () => {
  const R = northRoute();
  const rows = [
    { id: 'NJ-1', k: 'U', lat: 40.81, lng: -74.15, v: 3.96, h: 12.8, under: 'MAIN ST' },
    { id: 'NJ-2', k: 'P', lat: 40.82, lng: -74.15, ps: 'P', or: 18.2, pb: '2', over: 'RIVER RD' },
    { id: 'NJ-3', k: 'K', lat: 40.83, lng: -74.1503, over: 'MILL LN' },
    { id: 'NJ-4', k: 'U', lat: 40.84, lng: -74.15, v: 5.3 },               // tall: no concern
    { id: 'NJ-5', k: 'R', lat: 40.85, lng: -74.16 },                        // ~850 m away: not on route
    { id: 'NJ-6', k: 'W', lat: 40.845, lng: -74.15, h: 2.9 }               // 9′6″ deck for an 8′6″ truck
  ];
  const near = fedNearRoute(R, rows, [], spec());
  assert.deepEqual(near.map(r => `${r.id}:${r.concern}`), ['NJ-1:strike', 'NJ-2:overweight', 'NJ-3:closed', 'NJ-6:narrow']);
  assert.equal(fedConcern(rows[1], spec({ weightLb: 30000 })), 'posted');
  assert.deepEqual(rows.slice(0, 3).map(fedLabel), ['13′0″', 'WT LIMIT', 'CLOSED']);
  assert.match(fedPopup(rows[1]), /20–30% below legal loads/);
  // a confirmed OSM height warning at the same spot hides the duplicate federal one
  const dup = fedNearRoute(R, rows, [{ type: 'height', along: near[0].along + 20 }], spec());
  assert.ok(!dup.some(r => r.id === 'NJ-1'));
});

test('OSRM offers alternative routes for a plain A-to-B trip only', async () => {
  const rt = d => ({ duration: d, geometry: { coordinates: [[-74, 40], [-74, 40.02]] }, legs: [{ steps: [{ distance: 1, duration: d, maneuver: { type: 'arrive', location: [-74, 40.02] } }] }] });
  const calls = mockFetch([['router.project-osrm.org', () => json({ code: 'Ok', routes: [rt(100), rt(130)] })]]);
  const two = await routeOSRMAll([{ lat: 40, lng: -74 }, { lat: 40.02, lng: -74 }]);
  assert.deepEqual(two.map(r => [r.duration, r.alt]), [[100, 0], [130, 1]]);
  assert.ok(calls[0].url.includes('alternatives=2'));
  await routeOSRMAll([{ lat: 40, lng: -74 }, { lat: 40.01, lng: -74 }, { lat: 40.02, lng: -74 }]);
  assert.ok(!calls[1].url.includes('alternatives'));
  assert.equal((await routeOSRM([{ lat: 40, lng: -74 }, { lat: 40.02, lng: -74 }])).duration, 100);
  assert.ok(!calls[2].url.includes('alternatives'));
});

test('HERE requests go straight to HERE with your own key, or to the Clearway server without one', async () => {
  const { hereUrl, serverKey, viaServer } = await import('../js/services.js');
  const own = hereUrl('router.hereapi.com', '/v8/routes', new URLSearchParams({ transportMode: 'truck', apiKey: 'old' }), 'MYKEY');
  assert.equal(own, 'https://router.hereapi.com/v8/routes?transportMode=truck&apiKey=MYKEY');
  const k = serverKey('https://srv.example.com/');
  assert.equal(viaServer(k), true); assert.equal(viaServer('MYKEY'), false);
  const s = hereUrl('geocode.search.hereapi.com', '/v1/geocode', { q: 'Edison, NJ' }, k);
  assert.equal(s, 'https://srv.example.com/api/here/geocode/v1/geocode?q=Edison%2C+NJ');
  assert.ok(!s.includes('apiKey'), 'no key leaves the phone');
});

test('rerouting from a moving truck: HERE gets the heading and still the destination; free routing gets a bearing; traffic and lanes are read', async () => {
  const { routeHEREAll, routeOSRMAll } = await import('../js/services.js');
  const pts = []; for (let i = 0; i <= 20; i++) pts.push([40.5 + i * 0.001, -74.4]);
  const calls = mockFetch([['router.hereapi.com', () => json({ routes: [{ sections: [{ polyline: encodeFlex(pts), summary: { duration: 900, baseDuration: 600 },
    actions: [{ action: 'depart', instruction: 'Head north', length: 2200, duration: 900, offset: 0 }],
    spans: [{ offset: 0, dynamicSpeedInfo: { trafficSpeed: 25, baseSpeed: 25 } }, { offset: 10, dynamicSpeedInfo: { trafficSpeed: 4, baseSpeed: 25 } }] }] }] })],
    ['router.project-osrm.org', () => json({ code: 'Ok', routes: [{ duration: 100, geometry: { coordinates: [[-74, 40], [-74, 40.01]] }, legs: [{ steps: [
      { distance: 1000, duration: 60, name: 'Main', maneuver: { type: 'turn', modifier: 'right', location: [-74, 40] }, intersections: [{ lanes: [{ indications: ['left'], valid: false }, { indications: ['right'], valid: true }] }] },
      { distance: 0, duration: 0, maneuver: { type: 'arrive', location: [-74, 40.01] } }] }] }] })]]);
  const [h] = await routeHEREAll([{ lat: 40.5, lng: -74.4 }, { lat: 40.52, lng: -74.4 }], spec(), 'KEY', [], { course: 271.6 });
  const u = new URL(calls[0].url).searchParams;
  assert.equal(u.get('origin'), '40.5,-74.4;course=272');
  assert.equal(u.get('destination'), '40.52,-74.4');
  assert.match(u.get('avoid[features]'), /uTurns/);
  assert.match(u.get('spans'), /dynamicSpeedInfo/);
  assert.equal(h.baseDuration, 600);
  assert.equal(h.traffic.length, 2);
  const [o] = await routeOSRMAll([{ lat: 40, lng: -74 }, { lat: 40.01, lng: -74 }], false, { course: 90 });
  assert.match(decodeURIComponent(calls[1].url), /bearings=90,60;(&|$)/);
  assert.deepEqual(o.steps[0].lanes.map(l => l.use), [false, true]);
});
