import { hav, snap, pointAt } from './geo.js';
/* Clearway — automatic rerouting around restrictions the truck can't pass.
   Pure logic: the page passes in how to check a route and how to ask for a new one, so this is unit-tested. */

/** Why a route can't be trusted to follow real roads, or [] if it can.
 *  Router geometry is dense: real roads in the live router never jumped more than ~5.5 km between points, even on
 *  straight Nevada interstate, so a longer straight jump means the line isn't on a road. Ferries and car trains are out. */
export function roadProblems(route, { maxGapM = 15000 } = {}) {
  const out = [], c = route?.coords || [];
  if (c.length < 2) return ['the route has no road geometry'];
  if (route.ferry) out.push('it uses a ferry or car train');
  let worst = 0;
  for (let i = 1; i < c.length; i++) worst = Math.max(worst, hav(c[i - 1], c[i]));
  if (worst > maxGapM) out.push(`it has a ${(worst / 1609.344).toFixed(0)}-mile straight line that isn't on a road`);
  return out;
}

/** Warnings that make a route impossible for this truck: too low, too heavy, trucks banned */
export const blockers = hazards => hazards.filter(h => h.level === 'strike');

const spotKey = h => `${h.lat.toFixed(4)},${h.lng.toFixed(4)}`;

/** Is candidate a better than b? Fewer blockers first, then less driving time. */
export function better(a, b) {
  if (!b) return true;
  if (a.block.length !== b.block.length) return a.block.length < b.block.length;
  return (a.route.duration || 0) < (b.route.duration || 0);
}

/**
 * Find a route the truck can actually drive.
 *  candidates: routes already in hand (the first route, plus any alternatives the router offered)
 *  evaluate(route) → { hazards, ... }   checks a route against height/weight/ban data
 *  reroute(avoidSpots) → route          asks the router again, avoiding [lat, lng] spots (null if the router can't avoid)
 * Each round adds the spots blocking the latest route to the avoid list, until a route is clear,
 * the router gives up, no new spots turn up, or the limits are hit.
 */
export async function passableRoute({ candidates, evaluate, reroute = null, maxRounds = 6, maxAvoid = 60, onRound = () => {}, onRoads = () => [], known = new Map() }) {
  let best = null, current = null, error = null, rounds = 0;
  const avoid = [], seen = new Set(), tried = [];
  const check = async (route, avoided) => {
    const ev = known.get(route) || await evaluate(route);           // already checked routes aren't checked twice
    const c = { route, ...ev, block: blockers(ev.hazards), avoided: avoided.slice() };
    tried.push(c);
    if (better(c, best)) best = c;
    return c;
  };

  const real = candidates.filter(r => !onRoads(r).length);        // alternatives that leave the road network are never offered
  if (!real.length) throw new Error(`The router's route can't be used: ${onRoads(candidates[0]).join(', ')}.`);
  for (const r of real) {
    current = await check(r, []);
    if (!current.block.length) break;                                  // the first clear one wins
  }
  current = best;
  while (best.block.length && reroute && rounds < maxRounds) {
    const add = current.block.filter(h => !seen.has(spotKey(h)));
    const pts = add.flatMap(h => h.avoidPts?.length ? h.avoidPts : [[h.lat, h.lng]]);   // a banned road: steer clear of all of it
    if (!add.length || avoid.length + pts.length > maxAvoid) break;
    for (const h of add) seen.add(spotKey(h));
    avoid.push(...pts);
    rounds++;
    onRound(rounds, avoid.length);
    let r;
    try { r = await reroute(avoid.slice()); } catch (e) { error = e; break; }
    const bad = onRoads(r);
    if (bad.length) { error = new Error(`skipped a detour because ${bad.join(' and ')}`); break; }
    current = await check(r, avoid);
  }
  const first = tried[0];
  return {
    best, first, rounds, error, tried: tried.length,
    rerouted: best !== first,
    cleared: first.block.length && !best.block.length,
    // blockers on the first route that the chosen route no longer passes
    avoidedSpots: best === first ? [] : first.block.filter(h => !best.block.some(b => spotKey(b) === spotKey(h)))
  };
}

/**
 * Decides, fix by fix, whether the driver has really left the route.
 * GPS jumps around, so one bad fix never triggers a reroute: it takes `fixes` in a row farther than `limitM`
 * (or 1.5× the fix's own accuracy, whichever is larger), and fixes vaguer than `maxAccuracyM` are ignored.
 * After a reroute it waits `cooldownMs` before allowing another.
 * update() → 'on' | 'maybe' (looks off, not sure yet) | 'off' (reroute now) | 'unsure' (fix too vague)
 */
export function offRouteMonitor({ limitM = 60, fixes = 3, maxAccuracyM = 100, cooldownMs = 30000 } = {}) {
  let count = 0, last = -Infinity;
  return {
    /** away: the truck is heading away from the route (wrong turn), so fewer fixes are needed to be sure */
    update({ offBy, accuracy = 0, t = Date.now(), away = false }) {
      if (accuracy > maxAccuracyM) return 'unsure';
      const off = offBy > Math.max(limitM, accuracy * 1.5);
      count = off ? count + 1 : 0;
      if (!off) return 'on';
      return count >= (away ? Math.min(2, fixes) : fixes) && t - last >= cooldownMs ? 'off' : 'maybe';
    },
    /** a reroute failed: try again sooner than the normal cooldown */
    retrySoon(t = Date.now(), inMs = 10000) { last = t - cooldownMs + inMs; count = 0; },
    rerouted(t = Date.now()) { last = t; count = 0; }
  };
}

/** Stops still ahead after driving `passedM` along the old route (alongs[i] = where stop i sits on it).
 *  The start is dropped, stops already reached are dropped, and the destination is always kept. */
export function stopsAhead(stops, alongs, passedM, marginM = 100) {
  const rest = stops.slice(1, -1).filter((s, i) => alongs[i + 1] > passedM + marginM);
  return [...rest, stops.at(-1)];
}

/* ---------- detours for a router that can't be told to avoid a spot (the free one) ---------- */
/** Points beside a blocked spot, on both sides of the road and at growing distances: routing through one of them
 *  (on real roads) forces a way around the spot. Closest first. */
export function detourPoints(route, spot, dists = [1500, 4000, 10000]) {
  const s = snap(route, [spot.lat, spot.lng]);
  const a = pointAt(route, Math.max(0, s.along - 300)), b = pointAt(route, Math.min(route.distance, s.along + 300));
  const kx = 111320 * Math.cos(spot.lat * Math.PI / 180), ky = 110540;
  const dx = (b[1] - a[1]) * kx, dy = (b[0] - a[0]) * ky, len = Math.hypot(dx, dy) || 1;
  const ex = -dy / len, ny = dx / len;                              // unit vector across the road
  const out = [];
  for (const d of dists) for (const side of [1, -1]) out.push({ via: [spot.lat + side * ny * d / ky, spot.lng + side * ex * d / kx], along: s.along, d });
  return out;
}

/** Does the route stay clear of every one of these points? */
export const avoidsAll = (route, pts, m = 40) => pts.every(p => snap(route, p).d > m);

/** Does the route go out to the point and straight back the same way (a dead end, not a detour)? */
export function doublesBack(route, pt, m = 250) {
  const s = snap(route, pt);
  if (s.along < m || s.along > route.distance - m) return false;
  const p0 = pointAt(route, s.along - m), p1 = pointAt(route, s.along), p2 = pointAt(route, s.along + m);
  const v1 = [p1[0] - p0[0], (p1[1] - p0[1]) * Math.cos(p1[0] * Math.PI / 180)], v2 = [p2[0] - p1[0], (p2[1] - p1[1]) * Math.cos(p1[0] * Math.PI / 180)];
  const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / ((Math.hypot(...v1) * Math.hypot(...v2)) || 1);
  return cos < -0.85;                                               // turned around by more than ~150°
}

/** Where a through-point goes among the trip's stops: after the last stop that comes before it on the route */
export function insertVia(stopAlongs, viaAlong) {
  let i = 0;
  while (i < stopAlongs.length - 1 && stopAlongs[i + 1] <= viaAlong) i++;
  return Math.min(i + 1, stopAlongs.length - 1);
}
