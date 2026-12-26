import test from 'node:test';
import assert from 'node:assert/strict';
import { routeAhead, carPayload, sendToCar, carEnd, isNative, onCarStop, watchPosition } from '../js/carbridge.js';
import { straightRoute } from './helpers.js';

const R = straightRoute([40, -75], [40, -74], 1000, { duration: 3600 });
R.steps = [{ text: 'Head east on I-78', man: 'depart', road: 'I-78', along: 0 }, { text: 'Take exit 29 right', man: 'exit-right', road: 'I-287', along: 30000 },
  { text: 'Turn left onto Main St', man: 'left', road: 'Main St', along: 60000 }, { text: 'Arrive', man: 'arrive', along: R.distance }];

test('the car map gets the road ahead, not the whole trip', () => {
  const pts = routeAhead(R, 20000, 10000, 300, 50);
  assert.ok(pts.length <= 50);
  assert.ok(pts[0][1] > -74.77 && pts.at(-1)[1] < -74.64);       // ~20 km in, ~10 km ahead
});

test('car payload: next maneuver, the one after, time left and arrival, next warning', () => {
  const p = carPayload({ R, along: 25000, pos: [40, -74.7], heading: 90, destination: 'Store #12', speedLimitMph: 55, speedMph: 53.6, now: 0,
    alert: { id: 'w/1', text: "12'6\" clearance in 2 mi", detail: 'Too low for your truck', distanceM: 3200.4, kind: 'warning' } });
  assert.deepEqual(p.step, { text: 'Take exit 29 right', man: 'exit-right', road: 'I-287', distanceM: 5000 });
  assert.equal(p.next.man, 'left');
  assert.equal(p.remainingM, Math.round(R.distance - 25000));
  assert.ok(Math.abs(p.remainingS - 3600 * (1 - 25000 / R.distance)) < 2);
  assert.equal(p.etaMs, p.remainingS * 1000);
  assert.equal(p.alert.distanceM, 3200);
  assert.equal(p.speedMph, 54);
  assert.equal(p.destination, 'Store #12');
  const end = carPayload({ R, along: R.distance - 10, pos: [40, -74] });
  assert.equal(end.step.man, 'arrive');
  assert.doesNotThrow(() => JSON.stringify(p));
});

test('in a browser the bridge does nothing; in the app it sends at most once a second', async () => {
  assert.equal(isNative(), false);
  assert.equal(sendToCar({ x: 1 }), false);
  const sent = [], listeners = {};
  globalThis.window = { Capacitor: { isNativePlatform: () => true, Plugins: { CarNav: {
    update: async p => { sent.push(p); }, alert: async () => {}, addListener: (ev, fn) => { listeners[ev] = fn; } } } } };
  try {
    assert.equal(isNative(), true);
    assert.equal(sendToCar({ n: 1 }, { now: 10000 }), true);
    assert.equal(sendToCar({ n: 2 }, { now: 10500 }), false);
    assert.equal(sendToCar({ n: 3 }, { now: 10600, force: true }), true);
    assert.equal(sendToCar({ n: 4 }, { now: 11700 }), true);
    carEnd();
    assert.deepEqual(sent.map(p => p.n ?? p.navigating), [1, 3, 4, false]);
    let stopped = false;
    onCarStop(() => { stopped = true; });
    listeners.stopNavigation();
    assert.ok(stopped);
  } finally { delete globalThis.window; }
});

test('native app GPS uses background location and keeps the same fix format', async () => {
  const calls = [];
  globalThis.window = { Capacitor: { isNativePlatform: () => true, Plugins: { BackgroundGeolocation: {
    addWatcher: async (opts, cb) => { calls.push(opts); cb({ latitude: 40, longitude: -74, accuracy: 5, speed: 20, bearing: 90 }); return 'w1'; },
    removeWatcher: async ({ id }) => calls.push('remove ' + id) } } } };
  try {
    const fixes = [];
    const stop = await watchPosition(f => fixes.push(f), () => {});
    assert.deepEqual(fixes[0].coords, { latitude: 40, longitude: -74, accuracy: 5, speed: 20, heading: 90 });
    assert.equal(calls[0].requestPermissions, true);
    stop();
    assert.equal(calls.at(-1), 'remove w1');
  } finally { delete globalThis.window; }
});
