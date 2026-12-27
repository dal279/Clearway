// Driver alerts that don't block a route but deserve a heads-up: steep grades, sharp curves, railroad crossings.
// Grades and crossings come from OpenStreetMap (incline=*, railway=level_crossing); curves from the route's own shape.
import { snap, pointAt } from './geo.js';
import { speedAt } from './guidance.js';

export const NOTE_SELECTORS = ['way["incline"]["highway"]', 'node["railway"="level_crossing"]'];
const rad = Math.PI / 180;

/** OSM incline: "8%", "-7%", "8 %", "5°" → signed percent (positive = uphill in the way's direction); "up"/"down"/junk → null */
export function parseIncline(v) {
  const m = String(v ?? '').trim().match(/^([+-]?\d+(?:\.\d+)?)\s*(%|°)?$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return m[2] === '°' ? Math.tan(n * rad) * 100 : n;
}

/** Steep stretches on the route, uphill or downhill in the direction you drive, merged into one note per hill */
export function grades(route, elements, { minPct = 6 } = {}) {
  const out = [];
  for (const el of elements) {
    if (el.type !== 'way' || !el.tags?.highway) continue;
    const pct = parseIncline(el.tags.incline);
    if (pct == null || Math.abs(pct) < minPct || Math.abs(pct) > 40) continue;
    const g = el.geometry || [];
    let lo = Infinity, hi = -Infinity, dir = 0;
    for (let i = 0; i < g.length - 1; i++) {
      const a = g[i], b = g[i + 1], mid = [(a.lat + b.lat) / 2, (a.lon + b.lon) / 2], s = snap(route, mid);
      if (s.d > 20) continue;
      const wx = (b.lon - a.lon) * 111320 * Math.cos(mid[0] * rad), wy = (b.lat - a.lat) * 110540;
      const len = Math.hypot(wx, wy) * Math.hypot(s.dx, s.dy) || 1, cos = (wx * s.dx + wy * s.dy) / len;
      if (Math.abs(cos) < 0.85) continue;                            // a road crossing the route, not part of it
      dir += Math.sign(cos);
      for (const p of [a, b]) { const t = snap(route, [p.lat, p.lon]).along; lo = Math.min(lo, t); hi = Math.max(hi, t); }
    }
    if (!dir || !isFinite(lo)) continue;
    const signed = dir > 0 ? pct : -pct;                               // as you drive it
    out.push({ type: 'grade', id: `way/${el.id}`, along: lo, end: hi, pct: Math.abs(signed), down: signed < 0, name: el.tags.name || el.tags.ref || '' });
  }
  out.sort((a, b) => a.along - b.along);
  const merged = [];
  for (const g of out) {
    const p = merged.at(-1);
    if (p && p.down === g.down && g.along - p.end < 400) { p.end = Math.max(p.end, g.end); p.pct = Math.max(p.pct, g.pct); p.name ||= g.name; }
    else merged.push({ ...g });
  }
  for (const g of merged) {
    const p = pointAt(route, g.along);
    Object.assign(g, { lat: p[0], lng: p[1], lengthM: Math.max(0, g.end - g.along) });
  }
  return merged;
}

/** Railroad crossings on the route (one per spot, even where the tracks are mapped as several lines) */
export function crossings(route, elements) {
  const out = [];
  for (const el of elements) {
    if (el.type !== 'node' || el.tags?.railway !== 'level_crossing') continue;
    const s = snap(route, [el.lat, el.lon]);
    if (s.d <= 12) out.push({ type: 'rail', id: `node/${el.id}`, along: s.along, lat: el.lat, lng: el.lon, name: el.tags.name || '' });
  }
  out.sort((a, b) => a.along - b.along);
  return out.filter((c, i) => !i || c.along - out[i - 1].along > 120);
}

const bearing = (a, b) => Math.atan2((b[1] - a[1]) * Math.cos(a[0] * rad), b[0] - a[0]) / rad;
const turnOf = (b1, b2) => ((b2 - b1 + 540) % 360) - 180;

/** Sharp bends the road itself makes, where there's no turn instruction (that's a curve you drive, not a turn you take).
 *  Turning ≥ minTurn degrees within windowM meters counts; ends of the route and spots near a maneuver are left out. */
export function curves(route, { minTurn = 60, windowM = 160, stepM = 20, skipM = 120, minSpeedMps = 13 } = {}) {
  const D = route.distance || route.cum?.at(-1) || 0;
  if (D < 1000) return [];
  const turns = (route.steps || []).filter(s => s.man && s.man !== 'straight').map(s => s.along);   // stops count too: the route bends there
  const pts = []; for (let a = 0; a <= D; a += stepM) pts.push(pointAt(route, a));
  const head = []; for (let i = 0; i < pts.length - 1; i++) head.push(bearing(pts[i], pts[i + 1]));
  const dt = []; for (let i = 0; i < head.length - 1; i++) dt.push(turnOf(head[i], head[i + 1]));
  const w = Math.max(2, Math.round(windowM / stepM)), out = [];
  let sum = 0;
  for (let i = 0; i < dt.length; i++) {
    sum += dt[i]; if (i >= w) sum -= dt[i - w];
    const along = (i - w / 2 + 1) * stepM;
    if (Math.abs(sum) < minTurn || along < 300 || along > D - 300) continue;
    if (turns.some(t => Math.abs(t - along) < skipM)) continue;
    const spd = speedAt(route, along);
    if (spd != null && spd < minSpeedMps) continue;                     // slow city streets: the turn arrows cover it
    const prev = out.at(-1);
    if (prev && along - prev.along < 300) { if (Math.abs(sum) > prev.deg) Object.assign(prev, { along, deg: Math.abs(sum), left: sum < 0 }); continue; }
    out.push({ type: 'curve', along, deg: Math.abs(sum), left: sum < 0 });
  }
  return out.map((c, k) => { const p = pointAt(route, c.along); return { ...c, id: `curve/${k}/${Math.round(c.along)}`, lat: p[0], lng: p[1], name: '' }; });
}

/** Everything above for one route, in route order */
export function roadNotes(route, elements) {
  return [...grades(route, elements), ...crossings(route, elements), ...curves(route)].sort((a, b) => a.along - b.along);
}

/** How a note reads on screen and sounds out loud */
export function noteText(n, { hazmat = false } = {}) {
  if (n.type === 'grade') {
    const len = n.lengthM >= 800 ? ` for ${(n.lengthM / 1609.344).toFixed(1)} mi` : '';
    return { what: `${Math.round(n.pct)}% ${n.down ? 'downgrade' : 'upgrade'}${len}`,
      icon: n.down ? '⬊' : '⬈',
      tip: n.down ? 'Gear down before the top and keep your speed in check' : 'Expect to lose speed; watch your temperatures',
      speak: w => `Steep grade in ${w}. ${Math.round(n.pct)} percent ${n.down ? 'downhill. Gear down before the top.' : 'uphill.'}` };
  }
  if (n.type === 'rail') return { what: 'Railroad crossing', icon: '✕', tip: hazmat ? 'Hazmat: stop between 15 and 50 feet from the tracks' : 'Make sure you can clear the tracks before you cross',
    speak: w => `Railroad crossing in ${w}.${hazmat ? ' Hazmat stop required.' : ''}` };
  return { what: `Sharp curve to the ${n.left ? 'left' : 'right'}`, icon: n.left ? '↶' : '↷', tip: 'Slow down before the curve, not in it',
    speak: w => `Sharp curve to the ${n.left ? 'left' : 'right'} in ${w}.` };
}
