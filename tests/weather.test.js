import test from 'node:test';
import assert from 'node:assert/strict';
import { samplePoints, openMeteoUrl, hourAt, judge, findings, nwsRelevant, weatherAlong } from '../js/weather.js';
import { prepRoute } from '../js/geo.js';

const MI = 1609.344;
const route = prepRoute({ coords: Array.from({ length: 201 }, (_, i) => [41, -105 - i * 0.02]), duration: 14400, steps: [] });  // ~210 mi west
const t0 = Date.parse('2026-12-27T12:00:00Z');
const clock = a => new Date(t0 + a / 25 * 1000);                    // 25 m/s

test('sample points every 40 miles plus the end, each with its time', () => {
  const p = samplePoints(route, clock);
  assert.ok(p.length >= 6 && p.length <= 7);
  assert.equal(p[0].along, 0); assert.equal(p.at(-1).along, route.distance);
  assert.ok(p[1].at > p[0].at);
  assert.match(openMeteoUrl(p.slice(0, 2)), /latitude=41\.000,41\.000&longitude=-105\.000,-105\.\d{3}.*wind_gusts_10m.*wind_speed_unit=mph/);
});

test('the forecast hour nearest the arrival time is used', () => {
  const hourly = { time: ['2026-12-27T12:00', '2026-12-27T13:00', '2026-12-27T14:00'], wind_gusts_10m: [10, 45, 20], temperature_2m: [30, 31, 32] };
  assert.equal(hourAt(hourly, Date.parse('2026-12-27T13:20:00Z')).gustMph, 45);
  assert.equal(hourAt(hourly, Date.parse('2026-12-29T13:00:00Z')), null, 'past the end of the forecast');
});

test('what counts as bad weather for a truck', () => {
  assert.match(judge({ gustMph: 55 })[0].text, /Gusts to 55 mph: dangerous/);
  assert.equal(judge({ gustMph: 42 })[0].level, 'warn');
  assert.equal(judge({ gustMph: 31 })[0].level, 'caution');
  assert.equal(judge({ gustMph: 20 }).length, 0);
  assert.equal(judge({ code: 66 })[0].kind, 'ice');
  assert.equal(judge({ precipIn: 0.05, tempF: 31 })[0].text, 'Rain at 31°F: watch for ice');
  assert.equal(judge({ snowIn: 0.5 })[0].level, 'warn');
  assert.equal(judge({ code: 45 })[0].kind, 'fog');
  assert.equal(judge({ code: 96 })[0].text, 'Thunderstorms');
  assert.equal(judge({ precipIn: 0.05, tempF: 50, gustMph: 10, code: 61 }).length, 0, 'ordinary rain is not news');
});

test('nearby bad spots merge into one stretch, with the worst gust', () => {
  const pts = samplePoints(route, clock);
  const hourly = g => ({ time: ['2026-12-27T12:00', '2026-12-27T13:00', '2026-12-27T14:00', '2026-12-27T15:00', '2026-12-27T16:00'], wind_gusts_10m: [g, g, g, g, g] });
  const ans = pts.map((_, i) => ({ hourly: hourly([20, 44, 52, 41, 15, 15, 15][i] ?? 15) }));
  const f = findings(pts, ans);
  assert.equal(f.items.length, 1);
  assert.equal(f.items[0].kind, 'wind'); assert.match(f.items[0].text, /52 mph/);
  assert.ok(Math.abs(f.items[0].from - pts[1].along) < 1 && Math.abs(f.items[0].to - pts[3].along) < 1);
  assert.equal(f.covered, pts.length);
});

test('weather service alerts count only while they are in effect when you get there', () => {
  const at = Date.parse('2026-12-27T15:00:00Z');
  const f = (event, onset, ends) => ({ properties: { id: event, event, onset, ends, status: 'Actual' } });
  const got = nwsRelevant([f('High Wind Warning', '2026-12-27T10:00:00Z', '2026-12-28T00:00:00Z'), f('Winter Storm Watch', '2026-12-29T00:00:00Z', '2026-12-30T00:00:00Z'), f('Air Quality Alert', null, null)], at);
  assert.deepEqual(got.map(a => a.event), ['High Wind Warning']);
});

test('a failed forecast is reported, not thrown', async () => {
  const r = await weatherAlong(route, clock, { fetchFn: async () => { throw new Error('offline'); } });
  assert.deepEqual(r.items, []); assert.ok(r.errors.includes('offline'));
});
