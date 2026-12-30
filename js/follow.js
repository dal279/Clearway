// Keeping the map on the truck while driving: how far to zoom in, and where to put the truck so more of the
// road ahead is on screen. Pure math; the page applies it to the map.
import { pointAt } from './geo.js';

const rad = Math.PI / 180;
/** Compass bearing (0 = north, 90 = east) from a to b, [lat, lng] */
export const bearing = (a, b) => (Math.atan2((b[1] - a[1]) * Math.cos(a[0] * rad), b[0] - a[0]) / rad + 360) % 360;

/** Direction the route goes at this point (looks 40 m ahead so a GPS wobble doesn't spin it) */
export function routeHeading(R, along) {
  const D = R.distance || R.cum?.at(-1) || 0;
  const a = pointAt(R, Math.max(0, Math.min(along, D - 1))), b = pointAt(R, Math.min(D, along + 40));
  return a[0] === b[0] && a[1] === b[1] ? null : bearing(a, b);
}

/** Zoom for driving: street level in town, farther out on the highway, closer just before a turn on slow roads.
 *  Each zoom change reloads the whole map view (on the picture map), so there are only three levels. */
export function followZoom(speedMps, toTurnM = Infinity) {
  const v = speedMps ?? 0;
  if (v < 20) return toTurnM < 250 && v < 11 ? 17 : 16;            // under 45 mph; right at a turn in town, closer
  return toTurnM < 800 ? 16 : 15;                                   // highway; an exit coming up
}

/** Keep the zoom steady: change only when the new zoom has been wanted for `holdMs`, except zooming in right
 *  before a turn, which happens at once. g is a small state object kept between calls. */
export function steadyZoom(g, target, t = Date.now(), { holdMs = 4000, now = false } = {}) {
  if (g.z == null) { Object.assign(g, { z: target, want: target, since: t }); return target; }
  if (target !== g.want) { g.want = target; g.since = t; }
  if (target !== g.z && (now && target > g.z || t - g.since >= holdMs)) g.z = target;
  return g.z;
}

/** Map center (in screen pixels) that puts the truck behind the middle of the screen, opposite the way it's heading:
 *  on a north-up map that leaves the road ahead on screen whichever way you drive. The shift is a share of the
 *  screen's width sideways and of its height up and down, so a narrow phone keeps the truck well inside the edge. */
export function aheadCenter(truckPx, headingDeg, size, frac = 0.22) {
  if (headingDeg == null) return { x: truckPx.x, y: truckPx.y };
  return { x: truckPx.x + Math.sin(headingDeg * rad) * size.x * frac, y: truckPx.y - Math.cos(headingDeg * rad) * size.y * frac };
}

/** Is the truck driving away from the route? (heading more than 100° off the route's direction) */
export const headingAway = (gpsHeading, routeHdg) =>
  gpsHeading != null && routeHdg != null && Math.abs(((gpsHeading - routeHdg + 540) % 360) - 180) > 100;

/* ---------- heading-up map: the map turns so the road ahead points up ---------- */
/** Side of the square map that still covers a w×h screen at any angle (the screen's diagonal) */
export const coverSize = (w, h) => Math.ceil(Math.hypot(w, h)) + 2;

/** Next map bearing, kept continuous (359° → 361°, not back to 1°) so the turn animation takes the short way.
 *  Changes under minStep degrees are ignored so GPS wobble doesn't keep the map twitching. */
export function nextBearing(prev, heading, minStep = 3) {
  if (heading == null || !isFinite(heading)) return prev;
  const d = ((heading - prev) % 360 + 540) % 360 - 180;
  return Math.abs(d) < minStep ? prev : prev + d;
}

/** A finger movement on the turned map (screen pixels) as a movement on the map itself (the map is turned by -bearing) */
export function screenToMap(dx, dy, bearingDeg) {
  const b = bearingDeg * rad, c = Math.cos(b), s = Math.sin(b);
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}
