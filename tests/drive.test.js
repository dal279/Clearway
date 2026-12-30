import test from 'node:test';
import assert from 'node:assert/strict';
import { prepRoute } from '../js/geo.js';
import { parseTurnLanes, laneHint, osrmLanes, lanesForSteps, laneWords, laneSvg } from '../js/lanes.js';
import { trafficControls, controlAhead, controlLabel } from '../js/controls.js';
import { trafficSpans, slowSections, delayText, slowAhead } from '../js/traffic.js';
import { bearing, routeHeading, followZoom, aheadCenter, headingAway } from '../js/follow.js';
import { offRouteMonitor } from '../js/reroute.js';

const line = (pts, extra = {}, n = 200) => {
  const out = [];
  for (let k = 0; k < pts.length - 1; k++) for (let i = 0; i < n; i++) { const t = i / n; out.push([pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t]); }
  out.push(pts.at(-1));
  return prepRoute({ coords: out, duration: 3600, steps: [], ...extra });
};
const east = () => line([[40, -75], [40, -74.9]]);                 // ~8.5 km due east
const way = (id, tags, pts) => ({ type: 'way', id, tags, geometry: pts.map(([lat, lon]) => ({ lat, lon })) });

/* ---------- lanes ---------- */
test('turn:lanes are read left to right; empty lanes are through lanes', () => {
  assert.deepEqual(parseTurnLanes('left|through;right|right'), [['left'], ['through', 'right'], ['right']]);
  assert.deepEqual(parseTurnLanes('left||'), [['left'], ['through'], ['through']]);
  assert.equal(parseTurnLanes('left'), null, 'one lane: nothing to choose');
  assert.equal(parseTurnLanes(''), null);
});

test('the lanes to use match the turn, the most specific arrow first', () => {
  const L = parseTurnLanes('left|through|through;right|right');
  assert.deepEqual(laneHint('right', L).map(l => l.use), [false, false, true, true]);
  assert.deepEqual(laneHint('left', L).map(l => l.use), [true, false, false, false]);
  assert.deepEqual(laneHint('straight', L).map(l => l.use), [false, true, true, false]);
  const exit = parseTurnLanes('through|through|through;slight_right|slight_right');
  assert.deepEqual(laneHint('exit-right', exit).map(l => l.use), [false, false, true, true], 'highway exit lanes');
  assert.equal(laneHint('right', parseTurnLanes('through|through')), null, 'no lane shows the turn: no hint');
  assert.equal(laneHint('straight', parseTurnLanes('through|through')), null, 'every lane works: no hint');
  assert.equal(laneHint('roundabout', L), null);
});

test('lanes are said the way a driver would say them', () => {
  const h = uses => uses.map(use => ({ dirs: ['through'], use }));
  assert.equal(laneWords(h([false, false, true, true])), 'Use the right 2 lanes.');
  assert.equal(laneWords(h([true, false, false])), 'Use the left lane.');
  assert.equal(laneWords(h([false, true, false])), 'Use the middle lane.');
  assert.equal(laneWords(h([false, true, false, false])), 'Use lane 2 from the left.');
  assert.match(laneSvg(h([true, false])), /class="lane use".*class="lane"/s);
  // a "through or right" lane for a right exit: the right arrow bold, the straight arrow dim; other lanes dim
  const strip = laneSvg(laneHint('exit-right', parseTurnLanes('through|through|through;slight_right|slight_right')), 'exit-right');
  const lanesHtml = strip.split('<span class="lane').slice(1);
  assert.equal(lanesHtml.length, 4, 'every lane is shown');
  assert.ok(!lanesHtml[0].includes('class="on"') && !lanesHtml[1].includes('class="on"'), 'lanes you can\'t use are dim');
  assert.ok(lanesHtml[2].includes('class="on"') && lanesHtml[2].includes('class="off"'), 'the shared lane: exit arrow bold, straight arrow dim');
  assert.ok(lanesHtml[3].includes('class="on"') && !lanesHtml[3].includes('class="off"'));
  assert.match(strip, /aria-label="Use the right 2 lanes\."/);
});

test('free routing lanes come straight from the step', () => {
  const step = { intersections: [{ lanes: [{ indications: ['left'], valid: false }, { indications: ['straight'], valid: false }, { indications: ['right'], valid: true }] }] };
  assert.deepEqual(osrmLanes(step).map(l => l.use), [false, false, true]);
  assert.deepEqual(osrmLanes(step)[1].dirs, ['straight']);
  assert.equal(osrmLanes({ intersections: [{}] }), null);
});

test('HERE routes get lanes from the road just before each turn, in the direction you drive', () => {
  const R = east();
  R.steps = [{ man: 'depart', along: 0 }, { man: 'right', along: 4000 }, { man: 'left', along: 7000 }];
  const els = [
    way(1, { highway: 'primary', oneway: 'yes', 'turn:lanes': 'left|through|right' }, [[40, -74.9555], [40, -74.9535]]),          // just before the right turn
    way(2, { highway: 'primary', 'turn:lanes:backward': 'left|left|through' }, [[40, -74.920], [40, -74.9185]]),                   // two-way road drawn east: backward lanes aren't ours
    way(3, { highway: 'primary', 'turn:lanes:forward': 'left|through|through' }, [[40, -74.9195], [40, -74.9182]])                 // forward lanes before the left turn
  ];
  const m = lanesForSteps(R, els);
  assert.deepEqual(m.get(1).map(l => l.use), [false, false, true]);
  assert.deepEqual(m.get(2).map(l => l.use), [true, false, false]);
  assert.equal(m.has(0), false);
  const back = way(4, { highway: 'primary', oneway: 'yes', 'turn:lanes': 'left|right' }, [[40, -74.9535], [40, -74.9555]]);   // oneway the other way: not ours
  assert.equal(lanesForSteps(R, [back]).has(1), false);
});

/* ---------- lights and stop signs ---------- */
test('lights and stop signs on the route, one per intersection; cross-street stop signs on fast roads left out', () => {
  const R = east();
  const node = (id, lat, lon, tags) => ({ type: 'node', id, lat, lon, tags });
  const els = [node(1, 40, -74.99, { highway: 'traffic_signals' }), node(2, 40.0002, -74.9897, { highway: 'traffic_signals' }),  // same intersection
    node(3, 40, -74.95, { highway: 'stop', stop: 'all' }), node(4, 40.01, -74.94, { highway: 'stop' })];                          // 4: far off the route
  const c = trafficControls(R, els);
  assert.deepEqual(c.map(x => x.type), ['signal', 'stop']);
  assert.equal(controlLabel(c[1]), 'All-way stop');
  assert.equal(controlAhead(c, 0, 1000).type, 'signal');
  assert.equal(controlAhead(c, 1000, 300), null, 'the stop sign is farther than 300 m');
  R.speeds = [{ idx: 0, mps: 29 }];                                   // a 65 mph road
  assert.deepEqual(trafficControls(R, els).map(x => x.type), ['signal']);
});

/* ---------- traffic ---------- */
test('traffic: slow and jammed stretches, merged, and how much traffic adds', () => {
  const sp = [{ offset: 0, dynamicSpeedInfo: { trafficSpeed: 25, baseSpeed: 25 } }, { offset: 50, dynamicSpeedInfo: { trafficSpeed: 12, baseSpeed: 25 } },
    { offset: 80, dynamicSpeedInfo: { trafficSpeed: 5, baseSpeed: 25 } }, { offset: 120, dynamicSpeedInfo: { trafficSpeed: 24, baseSpeed: 25 } }, { offset: 150, notices: [0] }];
  const t = trafficSpans(sp);
  assert.equal(t.length, 4);
  const R = line([[40, -75], [40, -74.9]], { traffic: t, baseDuration: 3000 });
  const s = slowSections(R);
  assert.equal(s.length, 1, 'the slow and the jammed stretch are one stretch');
  assert.equal(s[0].level, 'jam');
  assert.ok(s[0].from > 1900 && s[0].from < 2400 && s[0].to > 4800 && s[0].to < 5400, `${s[0].from}–${s[0].to}`);
  assert.equal(delayText(R), 'Traffic adds about 10 min');
  assert.equal(delayText({ ...R, baseDuration: 3500 }), 'Light traffic');
  assert.equal(delayText({ ...R, baseDuration: null }), '');
  assert.equal(slowAhead(s, 0).level, 'jam');
  assert.equal(slowAhead(s, 6000), null, 'already past it');
});

/* ---------- following the truck ---------- */
test('map follow: zoom by speed and turns, road ahead kept on screen', () => {
  assert.equal(followZoom(29), 15, 'highway');
  assert.equal(followZoom(15), 16);
  assert.equal(followZoom(8), 16, 'city street');
  assert.equal(followZoom(8, 200), 17, 'right at a turn in town');
  assert.equal(followZoom(29, 600), 16, 'exit coming up');
  assert.equal(followZoom(29, 200), 16, 'never street-level zoom at highway speed');
  const size = { x: 400, y: 1000 }, north = aheadCenter({ x: 100, y: 500 }, 0, size), east_ = aheadCenter({ x: 100, y: 500 }, 90, size);
  assert.deepEqual([Math.round(north.x), Math.round(north.y)], [100, 280], 'heading north: center above the truck');
  assert.deepEqual([Math.round(east_.x), Math.round(east_.y)], [188, 500], 'heading east on a narrow phone: a smaller shift sideways');
  assert.equal(Math.round(bearing([40, -75], [40, -74.9])), 90);
  assert.equal(Math.round(routeHeading(east(), 1000)), 90);
  assert.equal(headingAway(270, 90), true, 'driving the wrong way');
  assert.equal(headingAway(120, 90), false);
  assert.equal(headingAway(null, 90), false);
});

test('a wrong turn (heading away from the route) is caught in 2 fixes instead of 3; a failed reroute retries in 10 s', () => {
  const m = offRouteMonitor();
  assert.equal(m.update({ offBy: 90, t: 1e6, away: true }), 'maybe');
  assert.equal(m.update({ offBy: 90, t: 1e6 + 1000, away: true }), 'off');
  const n = offRouteMonitor();
  n.update({ offBy: 90, t: 1e6 }); n.update({ offBy: 90, t: 1e6 + 1000 });
  assert.equal(n.update({ offBy: 90, t: 1e6 + 2000 }), 'off');
  n.rerouted(1e6 + 2000);
  n.retrySoon(1e6 + 2000);
  for (let i = 1; i <= 3; i++) n.update({ offBy: 90, t: 1e6 + 2000 + i * 1000 });
  assert.equal(n.update({ offBy: 90, t: 1e6 + 12500 }), 'off', 'tries again after 10 s, not 30');
});

test('heading-up map: covers the screen at any angle and turns the short way', async () => {
  const { coverSize, nextBearing } = await import('../js/follow.js');
  assert.equal(coverSize(412, 915), 1006);
  assert.equal(nextBearing(350, 10), 370, '350° to 10° turns 20° right, not 340° left');
  assert.equal(nextBearing(370, 345), 345);
  assert.equal(nextBearing(90, 91), 90, 'a 1° wobble is ignored');
  assert.equal(nextBearing(90, null), 90);
  assert.equal((nextBearing(0, 180) + 360) % 360, 180, 'a half turn either way');
});

test('freehand on the turned map: a finger drag moves the map the way the finger goes', async () => {
  const { screenToMap } = await import('../js/follow.js');
  const r = v => ({ x: Math.round(v.x * 1000) / 1000 + 0, y: Math.round(v.y * 1000) / 1000 + 0 });
  assert.deepEqual(r(screenToMap(10, 0, 0)), { x: 10, y: 0 }, 'north up: unchanged');
  assert.deepEqual(r(screenToMap(0, -1, 90)), { x: 1, y: 0 }, 'heading east, finger up the screen = east on the map');
  assert.deepEqual(r(screenToMap(1, 0, 180)), { x: -1, y: 0 }, 'heading south, finger right = west');
});

test('steady zoom: no flipping back and forth, but zooms in at once for a turn', async () => {
  const { steadyZoom } = await import('../js/follow.js');
  const g = {};
  assert.equal(steadyZoom(g, 15, 0), 15);
  assert.equal(steadyZoom(g, 16, 1000), 15, 'a brief slowdown does not zoom');
  assert.equal(steadyZoom(g, 15, 2000), 15);
  assert.equal(steadyZoom(g, 16, 3000), 15);
  assert.equal(steadyZoom(g, 16, 7500), 16, 'after 4 s of wanting it, it changes');
  assert.equal(steadyZoom(g, 17, 8000, { now: true }), 17, 'a turn right ahead zooms in at once');
  assert.equal(steadyZoom(g, 16, 9000, { now: true }), 17, 'zooming back out still waits');
});

test('low-data map: source kinds and whole-state downloads', async () => {
  const { sourceKind, zxyUrl } = await import('../js/offline.js');
  const { STATES, stateTiles, stateTileCount, stateBytes } = await import('../js/states.js');
  assert.equal(sourceKind('data/map/clearway.pmtiles'), 'pmtiles');
  assert.equal(sourceKind('https://x.r2.dev/us.pmtiles?v=2'), 'pmtiles');
  assert.equal(sourceKind('https://api.protomaps.com/tiles/v4/{z}/{x}/{y}.mvt?key=k'), 'zxy');
  assert.equal(sourceKind('https://example.com/map'), '');
  assert.equal(zxyUrl('https://t/{z}/{x}/{y}.mvt', 14, 4779, 6202), 'https://t/14/4779/6202.mvt');
  assert.equal(Object.keys(STATES).length, 51, '50 states and DC');
  const nj = stateTiles('NJ');
  assert.equal(nj.length, stateTileCount('NJ'));
  assert.deepEqual(nj[0].slice(0, 1), [5], 'overview tiles first');
  assert.ok(nj.length > 10000 && nj.length < 20000, `${nj.length} tiles for New Jersey`);
  assert.ok(stateBytes('NJ') < 200e6 && stateBytes('TX') > 2e9, 'New Jersey fits on a phone, Texas does not');
});
