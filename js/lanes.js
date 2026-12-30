// Which lane to be in for the next maneuver.
// Free routing (OSRM) gives lanes with each step. For HERE routes, lanes come from OpenStreetMap's turn:lanes
// on the road just before the maneuver (fetched with the other map data along the route).
import { snap } from './geo.js';

export const LANE_SELECTORS = ['way["turn:lanes"]["highway"]', 'way["turn:lanes:forward"]["highway"]', 'way["turn:lanes:backward"]["highway"]'];
const rad = Math.PI / 180;

/** "left|through;right|right" → [['left'], ['through','right'], ['right']]; empty or "none" lanes are through lanes */
export function parseTurnLanes(v) {
  if (!v || typeof v !== 'string') return null;
  const lanes = v.split('|').map(l => l.split(';').map(x => x.trim().toLowerCase()).filter(x => x && x !== 'none'))
    .map(l => l.length ? l : ['through']);
  return lanes.length >= 2 && lanes.length <= 10 ? lanes : null;
}

/** Lane arrows that fit a maneuver, most fitting first */
const FITS = {
  left: ['left', 'sharp_left'], 'sharp-left': ['sharp_left', 'left'], 'slight-left': ['slight_left', 'left', 'merge_to_left'],
  right: ['right', 'sharp_right'], 'sharp-right': ['sharp_right', 'right'], 'slight-right': ['slight_right', 'right', 'merge_to_right'],
  uturn: ['reverse', 'left'], straight: ['through'], merge: ['through']
};
for (const s of ['left', 'right']) for (const k of ['keep', 'ramp', 'exit', 'fork']) FITS[`${k}-${s}`] = [`slight_${s}`, s, `merge_to_${s}`];

/** Which lanes to use: [{ dirs, use }] left to right, or null when lanes don't help (no data, or every lane works) */
export function laneHint(man, lanes) {
  const fit = FITS[man];
  if (!fit || !lanes?.length) return null;
  let use = null;
  for (const want of fit) {                                         // the most specific arrow that some lane shows
    const u = lanes.map(dirs => dirs.includes(want));
    if (u.some(Boolean)) { use = u; break; }
  }
  if (!use || use.every(Boolean)) return null;
  return lanes.map((dirs, i) => ({ dirs, use: use[i] }));
}

/** OSRM step → lanes at its maneuver ([{ indications, valid }] on the first intersection) */
export function osrmLanes(step) {
  const ln = step?.intersections?.[0]?.lanes;
  if (!ln?.length || ln.length < 2) return null;
  const out = ln.map(l => ({ dirs: (l.indications || []).filter(x => x && x !== 'none').map(x => x.replace(' ', '_')), use: !!l.valid }));
  for (const l of out) if (!l.dirs.length) l.dirs = ['through'];
  return out.some(l => l.use) && !out.every(l => l.use) ? out : null;
}

/** Lanes the driver sees going along the way in the direction of travel (cos: +1 forward along the way, -1 backward) */
function lanesAlong(tags, forward) {
  const oneway = tags.oneway === 'yes' || tags.oneway === '1' || tags.oneway === '-1' || /^motorway/.test(tags.highway) || tags.junction === 'roundabout';
  const fwd = tags.oneway === '-1' ? !forward : forward;
  if (tags[`turn:lanes:${fwd ? 'forward' : 'backward'}`]) return parseTurnLanes(tags[`turn:lanes:${fwd ? 'forward' : 'backward'}`]);
  if (tags['turn:lanes'] && oneway && fwd) return parseTurnLanes(tags['turn:lanes']);
  return null;
}

/** For each route step (with .along on a prepared route), the lanes from OSM on the last stretch of road before it.
 *  Returns Map(stepIndex → [{ dirs, use }]) for steps where a lane hint helps. */
export function lanesForSteps(route, elements, { beforeM = 250 } = {}) {
  const segs = [];                                                   // [{ along, lanes }] stretches of tagged road on the route
  for (const el of elements) {
    if (el.type !== 'way' || !el.tags) continue;
    if (!el.tags['turn:lanes'] && !el.tags['turn:lanes:forward'] && !el.tags['turn:lanes:backward']) continue;
    const g = el.geometry || [];
    for (let i = 0; i < g.length - 1; i++) {
      const a = g[i], b = g[i + 1], mid = [(a.lat + b.lat) / 2, (a.lon + b.lon) / 2], s = snap(route, mid);
      if (s.d > 15) continue;
      const wx = (b.lon - a.lon) * 111320 * Math.cos(mid[0] * rad), wy = (b.lat - a.lat) * 110540;
      const len = Math.hypot(wx, wy) * Math.hypot(s.dx, s.dy) || 1, cos = (wx * s.dx + wy * s.dy) / len;
      if (Math.abs(cos) < 0.85) continue;
      const lanes = lanesAlong(el.tags, cos > 0);
      if (lanes) segs.push({ along: s.along, lanes });
    }
  }
  const out = new Map();
  (route.steps || []).forEach((st, i) => {
    if (st.lanes || st.along == null) return;
    let best = null;
    for (const sg of segs) if (sg.along <= st.along + 5 && sg.along >= st.along - beforeM && (!best || sg.along > best.along)) best = sg;
    const h = best && laneHint(st.man, best.lanes);
    if (h) out.set(i, h);
  });
  return out;
}

/** Spoken hint: "Use the right 2 lanes." / "Use the left lane." / "Use the middle lane." */
export function laneWords(hint) {
  if (!hint) return '';
  const n = hint.length, used = hint.map((l, i) => l.use ? i : -1).filter(i => i >= 0), k = used.length;
  if (!k) return '';
  const lanes = k === 1 ? 'lane' : `${k} lanes`;
  if (used[0] === 0 && used.at(-1) === k - 1) return `Use the left ${lanes}.`;
  if (used.at(-1) === n - 1 && used[0] === n - k) return `Use the right ${lanes}.`;
  if (k === 1 && n === 3 && used[0] === 1) return 'Use the middle lane.';
  return `Use ${k === 1 ? 'lane' : 'lanes'} ${used.map(i => i + 1).join(' and ')} from the left.`;
}

const LANE_PATH = {
  through: 'M12 21V4M7 9l5-5 5 5', left: 'M14 21v-8a4 4 0 0 0-4-4H5M9 5L5 9l4 4', right: 'M10 21v-8a4 4 0 0 1 4-4h5M15 5l4 4-4 4',
  slight_left: 'M14 21v-7L7 6M7 12V6h6', slight_right: 'M10 21v-7l7-8M11 6h6v6', sharp_left: 'M15 21V8L6 17M6 11v6h6', sharp_right: 'M9 21V8l9 9M12 17h6v-6',
  reverse: 'M15 21V9a4 4 0 0 0-8 0v6M4 12l3 3 3-3', merge_to_left: 'M14 21v-7L7 6M7 12V6h6', merge_to_right: 'M10 21v-7l7-8M11 6h6v6'
};
/** The lane strip under the directions, like Google Maps: every lane, left to right. The lanes to use are bold white,
 *  and in a lane with several arrows only the one you follow is lit (a "through or right" lane for a right exit
 *  shows the right arrow bold and the straight arrow dim). The others are dimmed. */
export function laneSvg(hint, man = null, size = 38) {
  if (!hint) return '';
  const fit = FITS[man] || [];
  return `<div class="lane-strip" role="img" aria-label="${laneWords(hint)}">${hint.map(l => {
    const mine = l.use ? (fit.find(f => l.dirs.includes(f)) ?? null) : null;
    const paths = l.dirs.slice(0, 3).map(d => {
      const on = l.use && (mine == null || d === mine);
      return `<path class="${on ? 'on' : 'off'}" d="${LANE_PATH[d] || LANE_PATH.through}"/>`;
    });
    paths.sort((a, b) => (a.includes('"on"') ? 1 : 0) - (b.includes('"on"') ? 1 : 0));   // bold arrow drawn on top
    return `<span class="lane${l.use ? ' use' : ''}"><svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">${paths.join('')}</svg></span>`;
  }).join('')}</div>`;
}
