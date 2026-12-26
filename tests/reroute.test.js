import test from 'node:test';
import assert from 'node:assert/strict';
import { passableRoute, blockers, better } from '../js/reroute.js';

// A fake world: each route is a name, and BLOCKED says which low bridges / bans sit on it
const spot = (lat, lng, level = 'strike') => ({ lat, lng, level, type: 'height' });
const A = spot(40.1, -74.1), B = spot(40.2, -74.2), C = spot(40.3, -74.3), TIGHT = spot(40.4, -74.4, 'tight');
const route = (name, duration) => ({ name, duration });
const world = { fast: [A, TIGHT], alt: [B], detour: [], detour2: [C], worse: [A, B, C] };
const evaluate = async r => ({ hazards: world[r.name], notes: [r.name] });

test('blockers are only the spots the truck cannot pass', () => {
  assert.deepEqual(blockers([A, TIGHT]), [A]);
  assert.ok(better({ block: [], route: route('x', 900) }, { block: [A], route: route('y', 100) }));
  assert.ok(better({ block: [A], route: route('x', 100) }, { block: [B], route: route('y', 200) }));
  assert.ok(better({ block: [A], route: route('x', 100) }, null));
});

test('a clear first route is kept and the router is never asked again', async () => {
  let asked = 0;
  const res = await passableRoute({ candidates: [route('detour', 500)], evaluate, reroute: async () => { asked++; } });
  assert.equal(res.best.route.name, 'detour');
  assert.equal(asked, 0);
  assert.equal(res.rerouted, false);
  assert.equal(res.cleared, 0);
});

test('reroutes around a low bridge by asking the router to avoid it', async () => {
  const asks = [];
  const res = await passableRoute({
    candidates: [route('fast', 100)], evaluate,
    reroute: async avoid => { asks.push(avoid); return route('detour', 160); }
  });
  assert.deepEqual(asks, [[[A.lat, A.lng]]]);                    // only the blocker, not the merely tight spot
  assert.equal(res.best.route.name, 'detour');
  assert.ok(res.cleared && res.rerouted);
  assert.deepEqual(res.best.avoided, [[A.lat, A.lng]]);
  assert.deepEqual(res.avoidedSpots, [A]);
  assert.deepEqual(res.best.notes, ['detour']);                   // results come from the chosen route
});

test('keeps adding new blockers round after round until the route is clear', async () => {
  const seq = ['alt', 'detour2', 'detour'], rounds = [];
  const res = await passableRoute({
    candidates: [route('fast', 100)], evaluate,
    reroute: async avoid => route(seq[avoid.length - 1], 100 + avoid.length * 10),
    onRound: (n, k) => rounds.push([n, k])
  });
  assert.equal(res.best.route.name, 'detour');
  assert.deepEqual(rounds, [[1, 1], [2, 2], [3, 3]]);
  assert.equal(res.best.avoided.length, 3);
});

test('a worse reroute never replaces a better route', async () => {
  const res = await passableRoute({ candidates: [route('fast', 100)], evaluate, reroute: async () => route('worse', 50), maxRounds: 3 });
  assert.equal(res.best.route.name, 'fast');
  assert.equal(res.rerouted, false);
  assert.equal(res.rounds, 2);                                    // round 2 adds B and C from the worse route, then no new spots
});

test('stops when the router gives up and keeps the best so far', async () => {
  const res = await passableRoute({
    candidates: [route('fast', 100)], evaluate,
    reroute: async () => { throw new Error('HERE found no truck route.'); }
  });
  assert.equal(res.best.route.name, 'fast');
  assert.match(res.error.message, /no truck route/);
  assert.equal(res.cleared, false);
});

test('respects the avoid-area limit and the round limit', async () => {
  let n = 0;
  const many = await passableRoute({ candidates: [route('worse', 100)], evaluate, reroute: async () => { n++; return route('fast', 1); }, maxAvoid: 2 });
  assert.equal(n, 0);                                             // 3 blockers would exceed 2 areas
  assert.equal(many.best.route.name, 'worse');
  let k = 0;
  const loop = await passableRoute({ candidates: [route('fast', 100)], evaluate: async () => ({ hazards: [spot(40 + k * 0.01, -74)] }), reroute: async () => { k++; return route('fast', 100); }, maxRounds: 4 });
  assert.equal(loop.rounds, 4);
});

test('without a truck router, picks the alternative the truck can pass', async () => {
  const res = await passableRoute({ candidates: [route('fast', 100), route('alt', 120), route('detour', 150)], evaluate });
  assert.equal(res.best.route.name, 'detour');
  assert.ok(res.cleared);
  assert.equal(res.tried, 3);
  const early = await passableRoute({ candidates: [route('detour', 150), route('alt', 120)], evaluate });
  assert.equal(early.tried, 1);                                   // stops at the first clear route
});

import { offRouteMonitor, stopsAhead } from '../js/reroute.js';

test('one stray GPS fix does not trigger a reroute; three in a row do', () => {
  const m = offRouteMonitor({ cooldownMs: 30000 });
  assert.equal(m.update({ offBy: 10, t: 0 }), 'on');
  assert.equal(m.update({ offBy: 200, t: 1000 }), 'maybe');
  assert.equal(m.update({ offBy: 5, t: 2000 }), 'on');             // back on route: count starts over
  assert.equal(m.update({ offBy: 200, t: 3000 }), 'maybe');
  assert.equal(m.update({ offBy: 200, t: 4000 }), 'maybe');
  assert.equal(m.update({ offBy: 200, t: 5000 }), 'off');
});

test('vague GPS fixes are ignored and a poor fix needs a bigger miss', () => {
  const m = offRouteMonitor({ fixes: 1 });
  assert.equal(m.update({ offBy: 500, accuracy: 300 }), 'unsure');
  assert.equal(m.update({ offBy: 80, accuracy: 70 }), 'on');       // 80 m off with ±70 m accuracy is within the noise
  assert.equal(m.update({ offBy: 120, accuracy: 70 }), 'off');
});

test('waits for the cooldown after a reroute', () => {
  const m = offRouteMonitor({ fixes: 1, cooldownMs: 30000 });
  assert.equal(m.update({ offBy: 200, t: 0 }), 'off');
  m.rerouted(0);
  assert.equal(m.update({ offBy: 200, t: 10000 }), 'maybe');
  assert.equal(m.update({ offBy: 200, t: 31000 }), 'off');
});

test('stops already passed are dropped from the new route, the destination never is', () => {
  const s = ['start', 'warehouse', 'fuel', 'end'];
  assert.deepEqual(stopsAhead(s, [0, 1000, 5000, 9000], 2000), ['fuel', 'end']);
  assert.deepEqual(stopsAhead(s, [0, 1000, 5000, 9000], 0), ['warehouse', 'fuel', 'end']);
  assert.deepEqual(stopsAhead(s, [0, 1000, 5000, 9000], 9500), ['end']);
  assert.deepEqual(stopsAhead(s, [0, 1000, 5000, 9000], 950), ['fuel', 'end']);   // within 100 m counts as reached
});

import { roadProblems } from '../js/reroute.js';

test('detours must be on real roads: no straight-line jumps, no ferries', () => {
  const road = { coords: Array.from({ length: 200 }, (_, i) => [40, -75 + i * 0.005]) };          // points ~430 m apart
  assert.deepEqual(roadProblems(road), []);
  const interstate = { coords: [[40, -116], [40, -115.94], [40, -115.88]] };                      // ~5 km apart, like real I-80
  assert.deepEqual(roadProblems(interstate), []);
  const straight = { coords: [[40, -75], [40.3, -74.5], [40, -74]] };                              // two 50 km lines
  assert.match(roadProblems(straight)[0], /\d+-mile straight line that isn't on a road/);
  assert.deepEqual(roadProblems({ ...road, ferry: true }), ['it uses a ferry or car train']);
  assert.deepEqual(roadProblems({ coords: [] }), ['the route has no road geometry']);
});

test('off-road alternatives are skipped, and a detour that leaves the roads is never taken', async () => {
  const roads = r => r.name === 'bogus' ? ['it has a 30-mile straight line'] : [];
  const evaluate = async r => ({ hazards: r.name === 'fast' ? [spot(40.1, -74.1)] : [] });
  const alt = await passableRoute({ candidates: [route('fast', 100), route('bogus', 110), route('detour', 150)], evaluate, onRoads: roads });
  assert.equal(alt.best.route.name, 'detour');
  assert.equal(alt.tried, 2);                                     // the bogus one was never even checked
  const re = await passableRoute({ candidates: [route('fast', 100)], evaluate, onRoads: roads, reroute: async () => route('bogus', 120) });
  assert.equal(re.best.route.name, 'fast');
  assert.match(re.error.message, /skipped a detour because it has a 30-mile straight line/);
  await assert.rejects(passableRoute({ candidates: [route('bogus', 1)], evaluate, onRoads: roads }), /can't be used: it has a 30-mile/);
});

test('rerouting steers clear of the whole banned road', async () => {
  const ban = { ...spot(40.1, -74.1), avoidPts: [[40.1, -74.11], [40.1, -74.1], [40.1, -74.09]] };
  const asks = [];
  const res = await passableRoute({
    candidates: [route('fast', 100)],
    evaluate: async r => ({ hazards: r.name === 'fast' ? [ban] : [] }),
    reroute: async avoid => { asks.push(avoid); return route('detour', 130); }
  });
  assert.deepEqual(asks[0], ban.avoidPts);
  assert.equal(res.best.route.name, 'detour');
});
