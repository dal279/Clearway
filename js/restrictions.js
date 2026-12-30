/* Height limits, weight limits, axle limits and truck bans: parsing OpenStreetMap tags, matching them
   to a route and judging them against a truck. Pure, no DOM. */
import { IN, LB, SHORT_TON, ftIn, tons, lbs } from './units.js';
import { snap, hav } from './geo.js';

export const NODE_M = 15, WAY_M = 8;   // how close a mapped restriction must be to count as "on the route"

/** OSM maxheight: "4.1", "4.1 m", "13'6\"", "13'", "12 ft", "none"… → meters or null */
export function parseHeight(v) {
  if (!v) return null;
  v = String(v).trim().toLowerCase().split(';')[0].replace(',', '.');
  if (/^(none|default|below_default|no_indications|no_sign|unsigned|signals)$/.test(v)) return null;
  let m = v.match(/^(\d+)\s*(?:'|′|ft)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|''|″|in)?)?$/);
  if (m) return (+m[1] * 12 + (+m[2] || 0)) * IN;
  m = v.match(/^(\d+(?:\.\d+)?)\s*m?$/);
  if (m) { const n = +m[1]; return n > 0 && n < 10 ? n : null; }
  return null;
}
/** OSM maxweight / maxaxleload: "10" (metric t), "10 t", "20 st" (short tons), "15 tons", "10000 lbs", "8000 kg" → kg or null */
export function parseWeight(v) {
  if (!v) return null;
  v = String(v).trim().toLowerCase().split(';')[0].replace(',', '.');
  const m = v.match(/^(\d+(?:\.\d+)?)\s*(t|st|tons?|lbs?|kg)?$/);
  if (!m) return null;
  const n = +m[1], u = m[2] || 't';
  const kg = u === 'st' || u.startsWith('ton') ? n * SHORT_TON : u.startsWith('lb') ? n * LB : u === 'kg' ? n : n * 1000;
  return kg >= 500 && kg < 200000 ? kg : null;
}

export function clearanceOf(t) {
  const v = [parseHeight(t.maxheight), parseHeight(t['maxheight:physical'])].filter(x => x != null);
  return v.length ? Math.min(...v) : null;
}
const isBridge = t => t.bridge && t.bridge !== 'no';
export function heightKind(t) {
  if (t.tunnel && t.tunnel !== 'no') return 'Tunnel';
  if (t.barrier === 'height_restrictor') return 'Height barrier';
  if (t.covered === 'yes' || t.building) return 'Covered roadway';
  if (t.amenity === 'parking' || t.parking) return 'Parking structure';
  if (isBridge(t)) return 'Bridge structure';
  return 'Low overpass';
}
/** Every restriction one OSM element carries (an element can carry several) */
export function limitsOf(t) {
  const out = [];
  const h = clearanceOf(t);
  if (h != null) out.push({ type: 'height', limit: h, raw: t.maxheight || t['maxheight:physical'], kind: heightKind(t) });
  const w = [parseWeight(t['maxweight:hgv']), parseWeight(t.maxweight)].filter(x => x != null);
  if (w.length) out.push({ type: 'weight', limit: Math.min(...w), raw: t['maxweight:hgv'] || t.maxweight, kind: isBridge(t) ? 'Weight-limited bridge' : 'Weight-limited road' });
  const a = parseWeight(t.maxaxleload);
  if (a != null) out.push({ type: 'axle', limit: a, raw: t.maxaxleload, kind: isBridge(t) ? 'Axle-limited bridge' : 'Axle-limited road' });
  if (/^(no|destination|delivery)$/.test(t.hgv || '')) out.push({ type: 'ban', limit: null, raw: t.hgv, kind: t.hgv === 'no' ? 'No trucks' : 'Local deliveries only' });
  return out;
}

/** Where an OSM element touches the route, or null. A way counts only if it runs ALONG the route,
 *  not if it just crosses under or over it. */
/** Points along a restricted road to steer the router away from all of it, not just where it meets our route.
 *  (A router told to avoid one spot could otherwise join the same banned road a little further on.) */
export function wayPoints(el, stepM = 150, max = 8) {
  const g = el.geometry || [];
  if (el.type === 'node' || g.length < 2) return null;
  const pts = [[g[0].lat, g[0].lon]];
  let acc = 0;
  for (let i = 1; i < g.length; i++) {
    const a = [g[i - 1].lat, g[i - 1].lon], b = [g[i].lat, g[i].lon], d = hav(a, b);
    for (acc += d; acc >= stepM; acc -= stepM) { const f = 1 - (acc - stepM) / d; pts.push([a[0] + (b[0] - a[0]) * Math.min(1, f), a[1] + (b[1] - a[1]) * Math.min(1, f)]); }
  }
  pts.push([g.at(-1).lat, g.at(-1).lon]);
  return spread(pts, max);
}
/** At most n points, evenly picked, always keeping both ends */
export function spread(pts, n) {
  if (pts.length <= n) return pts;
  return Array.from({ length: n }, (_, i) => pts[Math.round(i * (pts.length - 1) / (n - 1))]);
}

export function onRoute(route, el) {
  if (el.type === 'node') { const s = snap(route, [el.lat, el.lon]); return s.d <= NODE_M ? { s, p: [el.lat, el.lon] } : null; }
  const g = el.geometry || [];
  for (let i = 0; i < g.length - 1; i++) {
    const a = g[i], b = g[i + 1];
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      const p = [a.lat + (b.lat - a.lat) * f, a.lon + (b.lon - a.lon) * f], s = snap(route, p);
      if (s.d > WAY_M) continue;
      const wx = (b.lon - a.lon) * 111320 * Math.cos(p[0] * Math.PI / 180), wy = (b.lat - a.lat) * 110540;
      const cos = Math.abs(wx * s.dx + wy * s.dy) / ((Math.hypot(wx, wy) * Math.hypot(s.dx, s.dy)) || 1);
      if (cos >= 0.85) return { s, p };
    }
  }
  return null;
}

/** OSM elements (+ any warnings from a routing engine) → one warning per restriction per stretch of road, in route order */
export function analyze(route, elements, extra = []) {
  const out = [...extra];
  for (const el of elements) {
    const t = el.tags || {}, lims = limitsOf(t);
    if (!lims.length) continue;
    const hit = onRoute(route, el); if (!hit) continue;
    const avoidPts = wayPoints(el);
    for (const l of lims) out.push({ ...l, avoidPts, id: `${el.type}/${el.id}/${l.type}`, osm: el.id > 0 ? `https://www.openstreetmap.org/${el.type}/${el.id}` : null, src: el.src || 'OpenStreetMap', lat: hit.p[0], lng: hit.p[1], along: hit.s.along, name: t.name || t.ref || '' });
  }
  out.sort((a, b) => a.along - b.along);
  // one road is often split into many OSM pieces: keep one warning per stretch
  const last = {};
  return out.filter(h => {
    const p = last[h.type], gap = h.type === 'ban' ? 1000 : 60;
    const dup = p && h.along - p.along < gap && (h.limit == null || Math.abs(h.limit - p.limit) < 0.05 * p.limit);
    if (dup) { if (h.avoidPts && p.avoidPts) p.avoidPts = spread([...p.avoidPts, ...h.avoidPts], 8); return false; }   // the kept warning covers both pieces
    last[h.type] = h;
    return true;
  });
}

/** Sets level (strike / tight / ok) and margin on each warning for this truck */
/** Judge each warning for this truck: 'strike' (can't or mustn't go there), 'tight' (close; check the sign), 'ok'.
 *  stopAlongs: where the trip's stops sit along the route. A "local deliveries only" road is allowed only for
 *  reaching a stop on it, so it's a strike unless a stop is within `localM` of it. */
export function classify(hazards, spec, { stopAlongs = null, localM = 2000, nearStopM = 1000 } = {}) {
  for (const h of hazards) {
    if (h.type === 'ban' && h.raw !== 'no') {
      h.margin = null;
      h.local = !!stopAlongs?.some(a => Math.abs(a - h.along) <= localM);
      h.level = h.local ? 'tight' : 'strike';
      continue;
    }
    if (h.type === 'height') { h.margin = h.limit - spec.heightM; h.level = h.margin < 0 ? 'strike' : h.margin < spec.bufferM ? 'tight' : 'ok'; }
    else if (h.type === 'ban') { h.margin = null; h.level = h.raw === 'no' ? 'strike' : 'tight'; }
    else if (h.type === 'restrict' || h.type === 'closed') {
      h.margin = null;
      // a closure (or a road HERE says is blocked) right at one of your stops: there's no way around it, so show the
      // route with a warning instead of no route at all; you may have to stop short or call ahead
      const temporary = h.type === 'closed' || /blocked/i.test(h.raw || '');
      h.nearStop = temporary && !!stopAlongs?.some(a => Math.abs(a - h.along) <= nearStopM);
      h.level = h.nearStop ? 'tight' : 'strike';
    }
    else { const mine = h.type === 'weight' ? spec.grossKg : spec.axleKg; h.margin = h.limit - mine; h.level = mine > h.limit ? 'strike' : mine > 0.95 * h.limit ? 'tight' : 'ok'; }
  }
  return hazards;
}

/* How each kind of warning is labelled on the map, in lists, on the drive banner and out loud */
export const VERDICT = {
  height: { strike: 'Will not fit', tight: 'Inside your buffer', ok: 'Fits' },
  weight: { strike: 'Over the weight limit', tight: 'Within 5% of the limit', ok: 'Under the limit' },
  axle: { strike: 'Over the axle limit', tight: 'Within 5% of the axle limit', ok: 'Under the axle limit' },
  ban: { strike: 'Trucks not allowed', tight: 'Local deliveries only: OK for your stop here' },
  restrict: { strike: 'Route breaks a truck restriction', tight: 'Blocked near your stop: you may have to stop short', ok: 'Truck restriction' },
  closed: { strike: 'Road closed', tight: 'Closed near your stop: you may have to stop short' }
};
export function hazSign(h) {
  if (h.type === 'height') return { txt: ftIn(h.limit), cls: 's-' + h.level };
  if (h.type === 'ban') return { txt: h.raw === 'no' ? 'NO TRUCKS' : 'LOCAL ONLY', cls: 't-ban s-' + h.level };
  if (h.type === 'restrict') return { txt: 'RESTRICTED', cls: 't-ban s-' + h.level };
  if (h.type === 'closed') return { txt: 'CLOSED', cls: 't-ban s-' + h.level };
  return { txt: tons(h.limit) + (h.type === 'axle' ? '/axle' : ''), cls: 't-weight s-' + h.level };
}
export function hazMargin(h) {
  if (h.type === 'height') return ftIn(h.margin);
  if (h.type === 'ban' || h.type === 'restrict') return '';
  return h.margin < 0 ? `${lbs(-h.margin)} over` : `${lbs(h.margin)} to spare`;
}
/** Would this restriction stop or worry this truck? (used when scanning an area, not a route) */
export function exceeds(l, spec) {
  if (l.type === 'height') return l.limit < spec.heightM + spec.bufferM;
  if (l.type === 'weight') return spec.grossKg > 0.95 * l.limit;
  if (l.type === 'axle') return spec.axleKg > 0.95 * l.limit;
  return false;
}
