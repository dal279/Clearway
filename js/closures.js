/* Clearway — road closures: which ones sit on the route, which detours Clearway is taking around them,
   and whether a reopened road is worth going back to. Pure logic; HERE traffic requests live in services.js. */
import { snap, hav } from './geo.js';
import { MI } from './units.js';

/** One HERE Traffic API v7 incident → { id, closed, type, text, until, points, lat, lng } */
export function normIncident(res) {
  const d = res.incidentDetails || {}, links = res.location?.shape?.links || [];
  const points = links.flatMap(l => (l.points || []).map(p => [p.lat, p.lng]));
  const mid = points[Math.floor(points.length / 2)] || [NaN, NaN];
  const text = d.description?.value || d.summary?.value || d.typeDescription?.value || 'Road closed';
  return { id: String(d.id ?? d.originalId ?? `${mid[0]},${mid[1]}`), closed: d.roadClosed === true, type: d.type || '',
           text, until: d.endTime || null, points, lat: mid[0], lng: mid[1] };
}

/** Closed incidents that lie on the route, at or ahead of `fromAlong` and within `aheadM`, nearest first.
 *  An incident counts only where it runs ALONG the route, not across it: its stretches must lie on the route line
 *  (any direction, for a road both ways use) or on the other side of a divided road going the same way, and cover
 *  at least `minRunM` of it. So a closed road that crosses under or over the route, or the opposite carriageway of
 *  a divided highway, doesn't block the trip. A one-point incident counts when it sits on the route line. */
export function closuresOnRoute(route, closures, { fromAlong = 0, aheadM = 150 * MI, onLineM = 12, maxM = 40, minRunM = 20 } = {}) {
  const out = [];
  for (const c of closures) {
    if (!c.closed || !c.points.length) continue;
    const alongs = [];
    let run = 0;
    if (c.points.length === 1) {
      const s = snap(route, c.points[0]);
      if (s.d <= onLineM) { alongs.push(s.along); run = minRunM; }
    }
    for (let i = 0; i < c.points.length - 1; i++) {
      const a = c.points[i], b = c.points[i + 1], len = hav(a, b);
      if (len < 2) continue;
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], s = snap(route, mid);
      if (s.d > maxM) continue;
      const wx = (b[1] - a[1]) * 111320 * Math.cos(mid[0] * Math.PI / 180), wy = (b[0] - a[0]) * 110540;
      const cos = (wx * s.dx + wy * s.dy) / ((Math.hypot(wx, wy) * Math.hypot(s.dx, s.dy)) || 1);
      if (s.d <= onLineM ? Math.abs(cos) < 0.9 : cos < 0.9) continue;   // across the route (even at a shallow angle), or the other carriageway
      run += len;
      alongs.push(s.along, snap(route, a).along, snap(route, b).along);
    }
    if (!alongs.length || run < Math.min(minRunM, totalLen(c.points) * 0.9)) continue;
    const along = Math.min(...alongs);
    if (along < fromAlong - 50 || along > fromAlong + aheadM) continue;
    out.push({ ...c, along });
  }
  return out.sort((a, b) => a.along - b.along);
}
const totalLen = pts => pts.reduce((t, p, i) => i ? t + hav(pts[i - 1], p) : t, 0) || 1;

/** As a warning in the same shape as height/weight warnings, so it is listed, mapped, spoken and rerouted around */
export function closureHazard(c) {
  return { id: 'closure/' + c.id, type: 'closed', kind: 'Road closed', limit: null, raw: c.text, src: 'HERE Traffic',
           osm: null, name: c.text, lat: c.lat, lng: c.lng, along: c.along ?? 0, closureId: c.id, until: c.until };
}

/** Is a closure we detoured around still in force, judging by a fresh look at that spot?
 *  Incident ids can change when an agency updates a closure, so any closed incident within `nearM` also counts. */
export function stillClosed(detour, fresh, nearM = 150) {
  return fresh.some(c => c.closed && (c.id === detour.id || c.points.some(p => hav(p, [detour.lat, detour.lng]) <= nearM)));
}

/** Minutes saved by going back through a reopened road, or 0 when it isn't worth offering */
export function worthOffering(remainingSecs, altSecs, { minSaveSecs = 180, minSaveFrac = 0.03 } = {}) {
  const save = remainingSecs - altSecs;
  return save >= minSaveSecs && save >= minSaveFrac * remainingSecs ? Math.round(save / 60) : 0;
}
