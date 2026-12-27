/* Clearway — turn-by-turn guidance details shared by the phone screen and the car screens (CarPlay, Android Auto):
   one maneuver vocabulary for every router, arrow icons, speed limits along the route, and a speeding check. */
import { MPH } from './units.js';

/** The maneuver names used everywhere (they map 1:1 to CarPlay symbols and Android Auto maneuver types) */
export const MANEUVERS = ['depart', 'arrive', 'straight', 'slight-left', 'left', 'sharp-left', 'slight-right', 'right', 'sharp-right',
  'uturn', 'keep-left', 'keep-right', 'ramp-left', 'ramp-right', 'exit-left', 'exit-right', 'fork-left', 'fork-right', 'merge', 'roundabout'];

const side = (s, dflt = 'right') => /left/.test(s || '') ? 'left' : /right/.test(s || '') ? 'right' : dflt;
const turn = mod => ({ uturn: 'uturn', 'sharp left': 'sharp-left', left: 'left', 'slight left': 'slight-left', straight: 'straight',
  'slight right': 'slight-right', right: 'right', 'sharp right': 'sharp-right' }[mod] || 'straight');

/** OSRM maneuver { type, modifier } */
export function manOSRM(m = {}) {
  switch (m.type) {
    case 'depart': return 'depart';
    case 'arrive': return 'arrive';
    case 'on ramp': return 'ramp-' + side(m.modifier);
    case 'off ramp': return 'exit-' + side(m.modifier);
    case 'fork': return 'fork-' + side(m.modifier);
    case 'merge': return 'merge';
    case 'roundabout': case 'rotary': case 'roundabout turn': case 'exit roundabout': case 'exit rotary': return 'roundabout';
    default: return turn(m.modifier);
  }
}

/** HERE action { action, direction, severity } */
export function manHERE(a = {}) {
  const dir = a.direction, sev = a.severity;
  switch (a.action) {
    case 'depart': return 'depart';
    case 'arrive': return 'arrive';
    case 'turn': return dir === 'middle' ? 'straight' : (sev === 'light' ? 'slight-' : sev === 'heavy' ? 'sharp-' : '') + side(dir);
    case 'uTurn': return 'uturn';
    case 'keep': return dir === 'middle' ? 'straight' : 'keep-' + side(dir);
    case 'ramp': return 'ramp-' + side(dir);
    case 'exit': return 'exit-' + side(dir);
    case 'enterHighway': return 'merge';
    case 'roundaboutEnter': case 'roundaboutPass': case 'roundaboutExit': return 'roundabout';
    default: return 'straight';                                     // continue, continueHighway, …
  }
}

/** OpenRouteService instruction type number */
export function manORS(t) {
  return ['left', 'right', 'sharp-left', 'sharp-right', 'slight-left', 'slight-right', 'straight', 'roundabout', 'roundabout', 'uturn', 'arrive', 'depart', 'keep-left', 'keep-right'][t] || 'straight';
}

/** Small arrow icons (SVG, 24×24) for the phone banner and directions list */
const P = {
  up: 'M12 21V5M6 11l6-6 6 6',
  left: 'M18 21v-8a4 4 0 0 0-4-4H5M10 4 5 9l5 5',
  slightLeft: 'M14 21v-6L8 7M7 13V7h6',
  sharpLeft: 'M16 21V9L7 18M7 12v6h6',
  uturn: 'M16 21V9a5 5 0 0 0-10 0v4M3 10l3 4 3-4',
  merge: 'M8 21v-6l8-8M12 21V3M16 9V3h-6',
  round: 'M12 21v-6M12 15a4 4 0 1 0-4-4M8 11 5 8m3 3L5 14',
  flag: 'M6 21V4h11l-2 4 2 4H6'
};
const GLYPH = { depart: ['up', 1], straight: ['up', 1], arrive: ['flag', 1], left: ['left', 1], right: ['left', -1], 'slight-left': ['slightLeft', 1],
  'slight-right': ['slightLeft', -1], 'sharp-left': ['sharpLeft', 1], 'sharp-right': ['sharpLeft', -1], uturn: ['uturn', 1], 'keep-left': ['slightLeft', 1],
  'keep-right': ['slightLeft', -1], 'ramp-left': ['slightLeft', 1], 'ramp-right': ['slightLeft', -1], 'exit-left': ['slightLeft', 1], 'exit-right': ['slightLeft', -1],
  'fork-left': ['slightLeft', 1], 'fork-right': ['slightLeft', -1], merge: ['merge', 1], roundabout: ['round', 1] };
export function arrowSvg(man, size = 28) {
  const [k, flip] = GLYPH[man] || GLYPH.straight;
  return `<svg class="arrow" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"${flip < 0 ? ' style="transform:scaleX(-1)"' : ''}><path d="${P[k]}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

/* ---------- speed limits ---------- */
/** HERE maxSpeed spans → [{ idx, mps }] (mps null = no limit known, Infinity = unlimited) */
export function speedSpans(spans = [], base = 0) {
  const out = [];
  for (const sp of spans) {
    if (!('maxSpeed' in sp)) continue;
    const v = sp.maxSpeed === 'unlimited' ? Infinity : typeof sp.maxSpeed === 'number' ? sp.maxSpeed : null;
    if (!out.length || out.at(-1).mps !== v) out.push({ idx: base + (sp.offset || 0), mps: v });
  }
  return out;
}
/** Speed limit in m/s at a distance along a prepared route, or null if unknown */
export function speedAt(R, along) {
  const sp = R?.speeds;
  if (!sp?.length || !R.cum) return null;
  let v = null;
  for (const s of sp) { if ((R.cum[s.idx] ?? Infinity) <= along + 1) v = s.mps; else break; }
  return v;
}
/** US signs show whole 5 mph steps */
export const mphSign = mps => mps == null || !isFinite(mps) ? null : Math.round(mps / MPH / 5) * 5;

/**
 * Speeding warning that doesn't nag: only after `holdMs` continuously more than `overMph` above the posted limit,
 * and at most once per `quietMs`. update() → 'ok' | 'over' (show it) | 'warn' (show it and say it now)
 */
export function speedMonitor({ overMph = 5, holdMs = 5000, quietMs = 120000 } = {}) {
  let since = null, lastWarn = -Infinity;
  return {
    update({ mps, limitMps, t = Date.now() }) {
      if (mps == null || limitMps == null || !isFinite(limitMps) || mps <= limitMps + overMph * MPH) { since = null; return 'ok'; }
      since ??= t;
      if (t - since >= holdMs && t - lastWarn >= quietMs) { lastWarn = t; return 'warn'; }
      return 'over';
    }
  };
}

/** When to speak a turn: on fast roads at 2 mi, ½ mi and just before it; on slow roads at ¼ mi and just before.
 *  Returns the stage ({ key, lead }) the driver is in at this distance, or null when it's too far to mention. */
export function turnStage(distM, speedMps) {
  const fast = (speedMps ?? 0) >= 20;                               // about 45 mph and up
  const stages = fast ? [[3300, 'In 2 miles,'], [900, 'In half a mile,'], [260, '']] : [[420, 'In a quarter mile,'], [80, '']];
  for (let i = stages.length - 1; i >= 0; i--) if (distM <= stages[i][0]) return { key: (fast ? 'f' : 's') + i, lead: stages[i][1], last: i === stages.length - 1 };
  return null;
}

/** Instruction text as it should sound: "I-95" → "I 95", "N" → "North", "St" → "Street" */
export function spokenText(t) {
  return String(t || '')
    .replace(/\b(I|US|SR|CR|NJ|NY|PA|CA)-(\d+)/g, (m, a, n) => `${a === 'US' ? 'U S' : a === 'I' ? 'I' : a} ${n}`)
    .replace(/\b([NSEW])\b(?=[^a-z]|$)/g, m => ({ N: 'North', S: 'South', E: 'East', W: 'West' })[m])
    .replace(/\bSt\b/g, 'Street').replace(/\bAve\b/g, 'Avenue').replace(/\bRd\b/g, 'Road').replace(/\bHwy\b/g, 'Highway').replace(/\bTpke\b/g, 'Turnpike')
    .replace(/\((.*?)\)/g, '$1');
}
