// Traffic lights and stop signs on the route, from OpenStreetMap (highway=traffic_signals, highway=stop).
import { snap } from './geo.js';
import { speedAt } from './guidance.js';

export const CONTROL_SELECTORS = ['node["highway"="traffic_signals"]', 'node["highway"="stop"]'];

/** Lights and stop signs you drive through, in route order. One per intersection: a light mapped on each
 *  corner of a wide intersection counts once. Stop signs on fast roads are left out (on a highway the sign
 *  is almost always for the cross street). */
export function trafficControls(route, elements, { maxOffM = 12, mergeM = 60, fastMps = 20 } = {}) {
  const out = [];
  for (const el of elements) {
    if (el.type !== 'node') continue;
    const h = el.tags?.highway;
    if (h !== 'traffic_signals' && h !== 'stop') continue;
    const s = snap(route, [el.lat, el.lon]);
    if (s.d > maxOffM) continue;
    if (h === 'stop') {
      const v = speedAt(route, s.along);
      if (v != null && v >= fastMps) continue;
    }
    out.push({ type: h === 'stop' ? 'stop' : 'signal', allWay: el.tags.stop === 'all', id: `node/${el.id}`, along: s.along, lat: el.lat, lng: el.lon });
  }
  out.sort((a, b) => a.along - b.along);
  const merged = [];
  for (const c of out) {
    const p = merged.at(-1);
    if (p && c.along - p.along < mergeM) { if (c.type === 'signal') p.type = 'signal'; continue; }   // a light wins over a stop sign
    merged.push(c);
  }
  return merged;
}

/** The next light or stop sign ahead, if it's within `withinM` */
export function controlAhead(list, along, withinM = 400) {
  const c = (list || []).find(x => x.along > along + 5);
  return c && c.along - along <= withinM ? c : null;
}

export const controlLabel = c => c.type === 'signal' ? 'Traffic light' : c.allWay ? 'All-way stop' : 'Stop sign';
export const controlIcon = c => c.type === 'signal' ? '🚦' : '🛑';
