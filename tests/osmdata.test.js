import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepRoute } from '../js/geo.js';
import { analyze, classify } from '../js/restrictions.js';
import { toElement, pointInPoly, uncoveredRuns, osmAlongRoute, offlineStops, weighAlongRoute, isWeighStation } from '../js/osmdata.js';
import { spec, mockFetch, json } from './helpers.js';

const square = (s, w, n, e) => [[s, w], [s, e], [n, e], [n, w]];

test('point in polygon', () => {
  const p = square(40, -75, 41, -74);
  assert.ok(pointInPoly([40.5, -74.5], p));
  assert.ok(!pointInPoly([41.5, -74.5], p));
});

test('uncovered stretches: only the part of the route outside installed states', () => {
  const coords = []; for (let i = 0; i <= 300; i++) coords.push([40.5, -74.005 - i * 0.01]);   // 3° west, ~250 km
  const R = prepRoute({ coords, steps: [] });
  const index = { states: { NJ: { bbox: [40, -75, 41, -74], poly: [square(40, -75, 41, -74)] } } };
  const runs = uncoveredRuns(R, index);
  assert.equal(runs.length, 1);
  assert.ok(Math.abs(runs[0][0][1] - -75) < 0.03 && Math.abs(runs[0].at(-1)[1] - -77.005) < 1e-9);
  assert.equal(uncoveredRuns(R, { states: {} })[0].length, 301);
});

test('offline rows become elements the analyzer understands', async () => {
  const coords = []; for (let i = 0; i <= 60; i++) coords.push([40.5 + i * 0.001, -74.5]);
  const R = prepRoute({ coords, steps: [] });
  const index = { states: { NJ: { file: 'NJ.json', bbox: [40, -75, 41, -74], poly: [square(40, -75, 41, -74)] } } };
  const file = { cols: ['id', 'k', 'lat', 'lng', 't', 'g'], rows: [
    [11, 'w', 40.51, -74.5, { maxheight: "12'6\"", name: 'Low Rd' }, [40.51, -74.5, 40.511, -74.5]],
    [12, 'w', 40.70, -74.5, { maxweight: '5' }, [40.70, -74.5, 40.701, -74.5]],          // far from the route
    [13, 'n', 40.53, -74.5, { maxheight: '3.5', barrier: 'height_restrictor' }, null],
    [14, 'p', 40.52, -74.5005, { amenity: 'fuel', hgv: 'yes', name: 'Pilot' }, null],
    [15, 'p', 40.54, -74.5008, { amenity: 'weighbridge', name: 'Route 1 Weigh Station' }, null],
    [16, 'p', 40.541, -74.5009, { service: 'weigh_station', highway: 'service' }, null],          // same station, its ramp
    [17, 'p', 40.55, -74.5001, { amenity: 'weighbridge', name: 'Gravel Pit Scale' }, null],        // private scale
    [18, 'p', 40.53, -74.52, { amenity: 'weigh_station' }, null]                                   // 1.7 km off the route
  ] };
  mockFetch([['data/osm/index.json', () => json(index)], ['data/osm/NJ.json', () => json(file)]]);
  const got = await osmAlongRoute(R);
  assert.deepEqual(got.elements.map(e => e.id), [11, 13]);
  assert.equal(got.uncovered.length, 0);
  const hz = classify(analyze(R, got.elements), spec());
  assert.deepEqual(hz.map(h => [h.kind, h.level, h.src]), [['Low overpass', 'strike', 'OpenStreetMap (offline)'], ['Height barrier', 'strike', 'OpenStreetMap (offline)']]);
  assert.equal(hz[0].osm, 'https://www.openstreetmap.org/way/11');
  const stops = await offlineStops(R, R.distance);
  assert.deepEqual(stops.map(s => s.tags.name), ['Pilot']);
  const w = await weighAlongRoute(R);
  assert.deepEqual(w.map(x => x.name), ['Route 1 Weigh Station']);
  assert.ok(isWeighStation({ amenity: 'truck_scale' }) && !isWeighStation({ amenity: 'weighbridge' }));
  assert.deepEqual(toElement([0, 0]) && toElement({ id: 1, k: 'n', lat: 1, lng: 2, t: {} }), { type: 'node', id: 1, lat: 1, lon: 2, tags: {}, src: 'OpenStreetMap (offline)' });
});
