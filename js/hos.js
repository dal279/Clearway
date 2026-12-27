/* Hours of service (FMCSA, property-carrying drivers, 49 CFR 395.3) and truck-stop suggestions. Pure except findStops.
 *   11 hours driving after 10 consecutive hours off · no driving past the 14th hour on duty ·
 *   30-minute break after 8 hours of driving · 70 hours on duty in 8 days (34-hour restart) */
import { MPH, MI } from './units.js';
import { simplify, snap } from './geo.js';
import { overpass } from './services.js';

const H = 3600;
export const RULES = { drive: 11 * H, window: 14 * H, breakAfter: 8 * H, breakLen: 0.5 * H, rest: 10 * H, cycle: 70 * H, restart: 34 * H };

/** Driving time per step for a truck. OSRM's car durations are capped at the truck's top speed;
 *  HERE and OpenRouteService already use truck speeds. Returns [[seconds, meters along], …] breakpoints. */
export function timeline(route, spec) {
  const cap = (spec.maxMph || 65) * MPH, pts = [[0, 0]];
  let t = 0;
  const steps = route.steps.filter(s => s.along != null);
  if (!steps.length || steps.every(s => !s.dur)) {          // no per-step times: scale the total
    const dur = route.engine === 'osrm' ? Math.max(route.duration, route.distance / cap) : route.duration;
    return [[0, 0], [dur, route.distance]];
  }
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], end = i + 1 < steps.length ? steps[i + 1].along : route.distance;
    const dist = Math.max(0, end - s.along);
    const dur = route.engine === 'osrm' ? Math.max(s.dur || 0, dist / cap) : (s.dur || dist / cap);
    if (s.along > pts.at(-1)[1]) pts.push([t, s.along]);   // gap before the first step
    t += dur; pts.push([t, end]);
  }
  return pts;
}
export const driveSeconds = tl => tl.at(-1)[0];
/** Seconds of driving to reach a distance along the route (inverse of alongAt) */
export function secsAt(tl, along) {
  let lo = 0, hi = tl.length - 1;
  if (along >= tl[hi][1]) return tl[hi][0];
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tl[m][1] <= along) lo = m; else hi = m; }
  const [t0, d0] = tl[lo], [t1, d1] = tl[hi];
  return t0 + (t1 - t0) * ((along - d0) / ((d1 - d0) || 1));
}
/** Distance along the route reached after `secs` of driving */
export function alongAt(tl, secs) {
  let lo = 0, hi = tl.length - 1;
  if (secs >= tl[hi][0]) return tl[hi][1];
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tl[m][0] <= secs) lo = m; else hi = m; }
  const [t0, d0] = tl[lo], [t1, d1] = tl[hi];
  return d0 + (d1 - d0) * ((secs - t0) / ((t1 - t0) || 1));
}

/** Where the rules force a break, a 10-hour rest or a 34-hour restart, and the arrival time.
 *  used: { drive, duty, cycle } hours already used before departure (since the last 10-hour rest / in the 8-day cycle). */
export function planHOS(tl, { start = new Date(), used = {}, rules = RULES } = {}) {
  const total = driveSeconds(tl);
  let drive = (used.drive || 0) * H, win = (used.duty || 0) * H, cycle = (used.cycle || 0) * H;
  // past 8 hours of driving today, the driver must already have taken the 30-minute break at hour 8
  let since = drive > rules.breakAfter ? drive - rules.breakAfter : drive;
  let driven = 0, clock = +start;
  const stops = [];
  for (let guard = 0; driven < total - 1 && guard < 200; guard++) {
    const can = Math.min(total - driven, rules.drive - drive, rules.window - win, rules.breakAfter - since, rules.cycle - cycle);
    if (can > 0) { driven += can; drive += can; win += can; since += can; cycle += can; clock += can * 1000; }
    if (driven >= total - 1) break;
    const along = alongAt(tl, driven);
    let type, len;
    if (rules.cycle - cycle <= 0) { type = 'restart'; len = rules.restart; drive = win = since = 0; cycle = 0; }
    else if (rules.drive - drive <= 0 || rules.window - win <= 0) { type = 'rest'; len = rules.rest; drive = win = since = 0; }
    else { type = 'break'; len = rules.breakLen; since = 0; win += len; cycle += len; }
    stops.push({ type, driven, along, at: new Date(clock), until: new Date(clock + len * 1000), len });
    clock += len * 1000;
  }
  return { driveSecs: total, stops, arrival: new Date(clock), tripSecs: (clock - start) / 1000 };
}
export const STOP_LABEL = { break: '30-minute break', rest: '10-hour rest', restart: '34-hour restart' };

/* ---------- truck stops ---------- */
/** What kind of truck-friendly place an OSM element is, or null */
export function stopKind(t = {}) {
  const hgv = /^(yes|designated)$/.test(t.hgv || '');
  if (t.amenity === 'fuel' && (hgv || /\b(pilot|flying j|love'?s|travelcenters|\bta\b|petro|ambest|sapp bros|kwik trip|bosselman|speedway)\b/i.test(`${t.name || ''} ${t.brand || ''}`))) return 'Truck stop';
  if (t.highway === 'services') return 'Service plaza';
  if (t.highway === 'rest_area') return hgv || t.hgv == null ? 'Rest area' : null;
  if (t.amenity === 'parking' && hgv) return 'Truck parking';
  return null;
}
const RANK = { 'Truck stop': 0, 'Service plaza': 1, 'Truck parking': 2, 'Rest area': 3 };
/** Best places to take a stop that must happen by `along`: within `reach` m of the route, in the last `window` m before it */
export function pickStops(route, pois, along, { window = 60 * MI, reach = 3000, max = 3 } = {}) {
  const out = [];
  for (const p of pois) {
    const kind = stopKind(p.tags); if (!kind) continue;
    const s = snap(route, [p.lat, p.lng]);
    if (s.d > reach || s.along > along || s.along < along - window) continue;
    out.push({ ...p, kind, along: s.along, off: s.d });
  }
  // latest usable stop first (uses the most of your hours), better facilities break ties within ~5 miles
  out.sort((a, b) => Math.round((b.along - a.along) / 8000) || RANK[a.kind] - RANK[b.kind]);
  const seen = new Set();
  return out.filter(p => { const k = `${p.kind}:${Math.round(p.along / 500)}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, max);
}

/** Truck stops near the stretch of route before each HOS stop: from offline data when installed, else Overpass.
 *  Each result is a list of picks, or { error } when the map server couldn't be reached (not the same as "none found"). */
export async function findStops(route, hosStops, { offline, overpassOpts = { attempts: 2, timeoutMs: 45000 } } = {}) {
  const results = [];
  for (const st of hosStops) {
    let pois = offline ? await offline(route, st.along) : null;
    if (!pois) {
      const seg = route.coords.filter((_, i) => route.cum[i] <= st.along && route.cum[i] >= st.along - 60 * MI);
      const line = simplify(seg.length > 1 ? seg : route.coords, 200).map(([a, b]) => a.toFixed(4) + ',' + b.toFixed(4)).join(',');
      const q = `[out:json][timeout:40];(nwr["amenity"="fuel"](around:3000,${line});nwr["highway"~"^(rest_area|services)$"](around:3000,${line});nwr["amenity"="parking"]["hgv"~"^(yes|designated)$"](around:3000,${line}););out center tags;`;
      try {
        const j = await overpass(q, overpassOpts);
        pois = j.elements.map(e => ({ id: `${e.type}/${e.id}`, lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon, tags: e.tags || {} })).filter(p => p.lat != null);
      } catch (err) { results.push({ error: err.message }); continue; }
    }
    results.push(pickStops(route, pois, st.along));
  }
  return results;
}

/** Clock time when the truck reaches a point along the route, counting the planned breaks and rests before it */
export function clockAt(tl, hos, start, along) {
  const d = secsAt(tl, along);
  const stopped = hos.stops.filter(s => s.driven <= d).reduce((t, s) => t + s.len, 0);
  return new Date(+start + (d + stopped) * 1000);
}
