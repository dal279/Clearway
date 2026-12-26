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
 *  An incident counts when at least two of its points (or its only point) lie within `maxM` of the route. */
export function closuresOnRoute(route, closures, { fromAlong = 0, aheadM = 150 * MI, maxM = 40 } = {}) {
  const out = [];
  for (const c of closures) {
    if (!c.closed || !c.points.length) continue;
    const hits = c.points.map(p => snap(route, p)).filter(s => s.d <= maxM);
    if (hits.length < Math.min(2, c.points.length)) continue;
    const along = Math.min(...hits.map(s => s.along));
    if (along < fromAlong - 50 || along > fromAlong + aheadM) continue;
    out.push({ ...c, along });
  }
  return out.sort((a, b) => a.along - b.along);
}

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
