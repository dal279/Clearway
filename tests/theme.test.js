import test from 'node:test';
import assert from 'node:assert/strict';
import { sunTimes, isNight, resolveTheme, nextChange } from '../js/theme.js';

const near = (a, b, min = 6) => assert.ok(Math.abs(a - b) <= min * 60000, `${a.toISOString()} vs ${b.toISOString()}`);

test('sunrise and sunset in Edison, NJ match the almanac (within a few minutes)', () => {
  const s = sunTimes(new Date('2026-12-26T15:00:00Z'), 40.52, -74.41);
  near(s.rise, new Date('2026-12-26T12:19:00Z'));                 // 7:19 AM EST
  near(s.set, new Date('2026-12-26T21:38:00Z'));                  // 4:38 PM EST
  const j = sunTimes(new Date('2026-06-21T15:00:00Z'), 40.52, -74.41);
  near(j.rise, new Date('2026-06-21T09:27:00Z'));                 // 5:27 AM EDT
  near(j.set, new Date('2026-06-22T00:32:00Z'));                  // 8:32 PM EDT
});

test('night is from sunset to sunrise, including after midnight UTC', () => {
  assert.equal(isNight(new Date('2026-12-26T17:00:00Z'), 40.52, -74.41), false, 'noon');
  assert.equal(isNight(new Date('2026-12-26T23:00:00Z'), 40.52, -74.41), true, '6 PM');
  assert.equal(isNight(new Date('2026-12-27T03:00:00Z'), 40.52, -74.41), true, '10 PM (next day in UTC)');
  assert.equal(isNight(new Date('2026-12-27T11:30:00Z'), 40.52, -74.41), true, '6:30 AM');
  assert.equal(isNight(new Date('2026-12-26T22:00:00Z'), 34.05, -118.24), false, '2 PM in Los Angeles');
});

test('far north: the sun never rises in winter, never sets in summer', () => {
  assert.equal(isNight(new Date('2026-12-21T11:00:00Z'), 69.65, 18.96), true);
  assert.equal(isNight(new Date('2026-06-21T23:00:00Z'), 69.65, 18.96), false);
});

test('the setting picks the look', () => {
  const noon = new Date('2026-12-26T17:00:00Z'), evening = new Date('2026-12-26T23:00:00Z');
  assert.equal(resolveTheme('night', { date: noon, lat: 40.5, lng: -74.4 }), 'dark', 'always dark means always');
  assert.equal(resolveTheme('day', { date: evening, lat: 40.5, lng: -74.4 }), 'light');
  assert.equal(resolveTheme('auto', { date: noon, lat: 40.5, lng: -74.4 }), 'light');
  assert.equal(resolveTheme('auto', { date: evening, lat: 40.5, lng: -74.4 }), 'dark');
  assert.equal(resolveTheme('auto', { prefersDark: true }), 'dark', 'no location yet: follow the phone');
});

test('auto says when it will switch next', () => {
  const n = nextChange(new Date('2026-12-26T17:00:00Z'), 40.52, -74.41);
  assert.equal(n.to, 'dark'); near(n.at, new Date('2026-12-26T21:38:00Z'));
});
