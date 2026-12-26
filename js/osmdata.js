/* Offline OpenStreetMap restriction data built by tools/build_osm_data.py into data/osm/ (one file per state).
   Rows: { id, k: 'w' way | 'n' node | 'p' truck-stop POI, lat, lng, t: tags, g: [lat, lng, lat, lng…] } */
import { stateData } from './federal.js';
import { routeBounds, routeCells, cellOf, snap } from './geo.js';
import { MI } from './units.js';

export const osmData = stateData('data/osm/');
const SRC = 'OpenStreetMap (offline)';

export function toElement(r) {
  if (r.k !== 'w') return { type: 'node', id: r.id, lat: r.lat, lon: r.lng, tags: r.t || {}, src: SRC };
  const g = []; for (let i = 0; i + 1 < r.g.length; i += 2) g.push({ lat: r.g[i], lon: r.g[i + 1] });
  return { type: 'way', id: r.id, tags: r.t || {}, geometry: g, src: SRC };
}

/** Ray-casting point-in-polygon; poly = [[lat, lng], …] */
export function pointInPoly([lat, lng], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ai, oi] = poly[i], [aj, oj] = poly[j];
    if ((ai > lat) !== (aj > lat) && lng < (oj - oi) * (lat - ai) / (aj - ai) + oi) inside = !inside;
  }
  return inside;
}
const inState = (p, info) => info.poly?.length ? info.poly.some(ring => pointInPoly(p, ring))
  : p[0] >= info.bbox[0] && p[0] <= info.bbox[2] && p[1] >= info.bbox[1] && p[1] <= info.bbox[3];

/** Stretches of the route (as coordinate lists) that no installed state covers */
export function uncoveredRuns(route, index) {
  const states = Object.values(index?.states || {}), runs = [];
  let cur = null, lastTested = -Infinity, lastIn = false;
  for (let i = 0; i < route.coords.length; i++) {
    const p = route.coords[i];
    if (route.cum[i] - lastTested >= 1000 || i === route.coords.length - 1) {   // test about once per km
      lastTested = route.cum[i];
      lastIn = states.some(s => p[0] >= s.bbox[0] - 0.05 && p[0] <= s.bbox[2] + 0.05 && p[1] >= s.bbox[1] - 0.05 && p[1] <= s.bbox[3] + 0.05 && inState(p, s));
    }
    if (!lastIn) { if (!cur) { cur = i ? [route.coords[i - 1]] : []; runs.push(cur); } cur.push(p); }
    else if (cur) { cur.push(p); cur = null; }
  }
  return runs.filter(r => r.length > 1);
}

/** Restriction elements along the route from offline files, plus the stretches still needing a live check.
 *  Returns null when no offline data is installed. */
export async function osmAlongRoute(route) {
  const idx = await osmData.getIndex(); if (!idx) return null;
  const rows = await osmData.rows(routeBounds(route, 0.05));
  const cells = routeCells(route), elements = [];
  for (const r of rows) {
    if (r.k === 'p') continue;
    let near = cells.has(cellOf(r.lat, r.lng));
    for (let i = 0; !near && r.g && i + 1 < r.g.length; i += 2) near = cells.has(cellOf(r.g[i], r.g[i + 1]));
    if (near) elements.push(toElement(r));
  }
  return { elements, uncovered: uncoveredRuns(route, idx), states: Object.keys(idx.states) };
}

/** Public truck weigh stations (see tools/build_osm_data.py for which tags count) */
const WEIGH_NAME = /\b(weigh|inspection|port of entry|scale house)\b/i;
export const isWeighStation = (t = {}) => t.amenity === 'weigh_station' || t.amenity === 'truck_scale' || t.service === 'weigh_station'
  || (t.amenity === 'weighbridge' && WEIGH_NAME.test(t.name || ''));
/** Weigh stations within 300 m of the route from offline data (null when no offline data is installed) */
export async function weighAlongRoute(route) {
  const idx = await osmData.getIndex(); if (!idx) return null;
  const cells = routeCells(route), out = [];
  for (const r of await osmData.rows(routeBounds(route, 0.02))) {
    if (r.k !== 'p' || !isWeighStation(r.t) || !cells.has(cellOf(r.lat, r.lng))) continue;
    const s = snap(route, [r.lat, r.lng]);
    if (s.d <= 300) out.push({ id: r.id, lat: r.lat, lng: r.lng, name: r.t.name || 'Weigh station', along: s.along });
  }
  out.sort((a, b) => a.along - b.along);
  return out.filter((w, i) => !i || w.along - out[i - 1].along > 1000);   // one per station
}

/** Truck-stop POIs near the 60 miles of route before `along`, from offline files (null if not covered) */
export async function offlineStops(route, along) { return offlinePois(route, along - 60 * MI, along); }

/** Offline truck places (fuel, truck stops, parking, rest areas) along the route, for "find along the route".
 *  Food isn't in the offline data, so that always goes online. */
export async function offlineAlong(route, cat, from, ahead) { return cat === 'food' ? null : offlinePois(route, from, from + ahead); }

/** Truck places from the offline data between two distances along the route, or null if it doesn't cover all of it */
async function offlinePois(route, a, b) {
  const idx = await osmData.getIndex(); if (!idx) return null;
  const seg = route.coords.filter((_, i) => route.cum[i] <= b && route.cum[i] >= a);
  if (seg.length < 2) return null;
  const sub = { coords: seg }, runs = uncoveredRuns({ coords: seg, cum: route.cum.filter(c => c <= b && c >= a) }, idx);
  if (runs.length) return null;                                   // not fully covered: let the caller ask Overpass
  const rows = await osmData.rows(routeBounds(sub, 0.05));
  return rows.filter(r => r.k === 'p' && r.t?.amenity !== 'weighbridge' && !isWeighStation(r.t)).map(r => ({ id: `osm/${r.id}`, lat: r.lat, lng: r.lng, tags: r.t || {} }));
}
