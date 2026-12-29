import test from 'node:test';
import assert from 'node:assert/strict';
import { apiBase, deviceId, statusText, busyLevel, parkable, parkingStatus, checkIn } from '../js/parking.js';

test('the server address works with or without /api/parking, and defaults to the app’s own site', () => {
  assert.equal(apiBase('', 'https://dal279.github.io'), 'https://dal279.github.io/api/parking');
  assert.equal(apiBase('https://parking.example.com/', ''), 'https://parking.example.com/api/parking');
  assert.equal(apiBase('https://parking.example.com/api/parking', ''), 'https://parking.example.com/api/parking');
});

test('a device id is made once and kept', () => {
  const box = {}; const store = { get: (k, d) => box[k] ?? d, set: (k, v) => { box[k] = v; } };
  const a = deviceId(store), b = deviceId(store);
  assert.match(a, /^[0-9a-f]{32}$/); assert.equal(a, b);
});

test('status reads like a driver would say it', () => {
  const now = 1_800_000_000;
  assert.equal(statusText({ parked: 3, busy: 4.2, reports: 2, lastAt: now - 1200 }, now), '🅿 3 drivers parked now · Nearly full (4.2/5, 2 reports, last 20 min ago)');
  assert.equal(statusText({ parked: 1, busy: null, reports: 0, lastAt: null }, now), '🅿 1 driver parked now · no busy reports in the last 3 hours');
  assert.equal(statusText({ parked: 0, busy: 5, reports: 1, lastAt: now - 7400 }, now), '🅿 No one checked in · Packed (5/5, 1 report, last 2 h ago)');
  assert.deepEqual([1.4, 2.6, 3.9, 4.6, null].map(b => busyLevel({ busy: b })), ['low', 'mid', 'high', 'full', 'none']);
});

test('only places where trucks park get reports', () => {
  assert.deepEqual(['Truck parking', 'Rest area', 'Service plaza', 'Truck stop', 'Diesel', 'Fast food'].map(k => parkable({ kind: k })), [true, true, true, true, false, false]);
});

test('server errors come through in plain words', async () => {
  const fetchFn = async () => ({ ok: false, status: 403, json: async () => ({ error: "You need to be at this place to check in (you're 3.1 mi away)." }) });
  await assert.rejects(checkIn('x', { device: 'd'.repeat(20), place: { id: 'way/1', lat: 1, lng: 2 }, busy: 3, lat: 1, lng: 2 }, { fetchFn }), /3\.1 mi away/);
  const notOurs = async () => ({ ok: false, status: 404, json: async () => { throw new Error('html'); } });
  await assert.rejects(parkingStatus('x', ['way/1'], { fetchFn: notOurs }), /no parking server here/);
  assert.deepEqual(await parkingStatus('x', []), {});
});
