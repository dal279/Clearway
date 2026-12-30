import { NOTE_SELECTORS } from './roadnotes.js';
import { CONTROL_SELECTORS } from './controls.js';
import { LANE_SELECTORS, osrmLanes } from './lanes.js';
import { trafficSpans } from './traffic.js';
/* Network services: address search, routing (HERE truck → OpenRouteService truck → OSRM car) and Overpass.
   Every function takes what it needs as arguments; nothing here touches the page. */
import { sleep } from './units.js';
import { simplify, square } from './geo.js';
import { normIncident } from './closures.js';
import { manOSRM, manHERE, manORS, speedSpans } from './guidance.js';

const US_BBOX = '-170,15,-50,72';   // Photon bias: North America

/* ---------- addresses ---------- */
const LATLNG = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;

/** "2170 Route 27" is often mapped under the road's local name (Lincoln Highway), so also try other spellings */
export function addressVariants(q) {
  const out = [q], m = q.match(/\b(?:state\s+)?(?:route|rte|rt|highway|hwy|[a-z]{2}-)\s*(\d{1,3})\b/i);
  if (m) for (const r of [`Route ${m[1]}`, `State Route ${m[1]}`, `Highway ${m[1]}`]) out.push(q.replace(m[0], r));
  out.push(q.replace(/^\s*\d+[a-z]?\s+/i, ''));                 // without the house number
  return [...new Set(out)];
}

/** Readable one-line label from a Photon feature */
export function photonLabel(p) {
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  const parts = [p.name && p.name !== street ? p.name : '', street, p.city || p.town || p.village || p.county, p.state, p.postcode];
  return [...new Set(parts.filter(Boolean))].join(', ');
}

/** Address, business name or "lat,lng" → {lat, lng, label}. HERE when there's a key (best address coverage),
 *  else Nominatim (with alternate spellings), else Photon. */
export async function geocode(q, { hereKey } = {}) {
  const m = q.match(LATLNG);
  if (m) return { lat: +m[1], lng: +m[2], label: q.trim() };
  if (hereKey) {
    const r = await fetch(hereUrl('geocode.search.hereapi.com', '/v1/geocode', { q, in: 'countryCode:USA,CAN', limit: 1 }, hereKey));
    const j = await r.json().catch(() => ({}));
    const it = j.items?.[0];
    if (r.ok && it?.position) return { lat: it.position.lat, lng: it.position.lng, label: it.address?.label || it.title };
  }
  const tries = addressVariants(q.trim());
  for (let i = 0; i < tries.length; i++) {
    if (i) await sleep(1100);                                     // Nominatim allows ~1 request/second
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us,ca&q=' + encodeURIComponent(tries[i]));
    if (!r.ok) break;
    const j = await r.json();
    if (j.length) return { lat: +j[0].lat, lng: +j[0].lon, label: j[0].display_name };
  }
  const p = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=1&lang=en&bbox=${US_BBOX}`).then(r => r.ok ? r.json() : null).catch(() => null);
  const f = p?.features?.[0];
  if (f) return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], label: photonLabel(f.properties) };
  throw new Error(`Couldn't find “${q}”. Try the road's local name (for example Lincoln Highway instead of Route 27), a business name with the town, or paste lat,lng.`);
}

/** [lat, lng] → a readable address for "Start from my location" (null if nothing found) */
export async function reverseGeocode(lat, lng, { hereKey } = {}) {
  try {
    if (hereKey) {
      const r = await fetch(hereUrl('revgeocode.search.hereapi.com', '/v1/revgeocode', { at: `${lat},${lng}`, limit: 1 }, hereKey));
      const it = (await r.json().catch(() => ({}))).items?.[0];
      if (r.ok && it) return it.address?.label || it.title;
    }
    const r = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&lang=en`);
    const f = r.ok ? (await r.json()).features?.[0] : null;
    if (f) return photonLabel(f.properties);
  } catch {}
  return null;
}

/** Trip stops ⇄ a compact ?trip= value for shareable links */
export const encodeTrip = stops => JSON.stringify(stops.map(s => [+s.lat.toFixed(5), +s.lng.toFixed(5), s.label]));
export function decodeTrip(v) {
  try {
    const a = JSON.parse(v);
    if (!Array.isArray(a) || a.length < 2 || a.length > 10) return null;
    const stops = a.map(([lat, lng, label]) => ({ lat: +lat, lng: +lng, label: String(label || `${lat}, ${lng}`).slice(0, 200) }));
    return stops.every(s => Math.abs(s.lat) <= 90 && Math.abs(s.lng) <= 180) ? stops : null;
  } catch { return null; }
}

/** Suggestions while typing → [{label, lat, lng}]. Photon is built for typeahead (Nominatim's policy forbids it). */
export async function suggest(q, { hereKey, near, signal } = {}) {
  if (q.trim().length < 3 || LATLNG.test(q)) return [];
  if (hereKey) {
    const at = near ? `${near[0]},${near[1]}` : '39.8,-98.6';
    const r = await fetch(hereUrl('autosuggest.search.hereapi.com', '/v1/autosuggest', { q, at, in: 'countryCode:USA,CAN', limit: 6 }, hereKey), { signal });
    const j = await r.json().catch(() => ({}));
    if (r.ok) return (j.items || []).filter(i => i.position).map(i => ({ label: i.address?.label || i.title, lat: i.position.lat, lng: i.position.lng }));
  }
  const bias = near ? `&lat=${near[0]}&lon=${near[1]}` : '';
  const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&lang=en&bbox=${US_BBOX}${bias}`, { signal });
  if (!r.ok) return [];
  const j = await r.json();
  return (j.features || []).map(f => ({ label: photonLabel(f.properties), lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] }));
}

/* ---------- routing ---------- */
/* Every engine returns { engine, coords: [[lat,lng]…], steps: [{text, dist, dur, idx|loc}], duration, legs: [endIdx…] } */

export async function routeORS(stops, spec, key, avoid = [], { avoidTolls = false } = {}) {
  const body = {
    coordinates: stops.map(s => [s.lng, s.lat]),
    instructions: true,
    options: {
      vehicle_type: 'hgv',
      avoid_features: avoidTolls ? ['ferries', 'tollways'] : ['ferries'],
      profile_params: { restrictions: {
        height: +spec.heightM.toFixed(2), weight: +(spec.grossKg / 1000).toFixed(1),
        length: +spec.lengthM.toFixed(2), width: +spec.widthM.toFixed(2),
        axleload: +(spec.axleKg / 1000).toFixed(1), hazmat: spec.hazmat
      } }
    }
  };
  if (avoid.length) body.options.avoid_polygons = { type: 'MultiPolygon', coordinates: avoid.map(p => [square(p, 25)]) };
  const r = await fetch('https://api.openrouteservice.org/v2/directions/driving-hgv/geojson', {
    method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('OpenRouteService: ' + (typeof j.error === 'string' ? j.error : j.error?.message || 'HTTP ' + r.status));
  const f = j.features[0], coords = f.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
  const segs = f.properties.segments;
  const steps = segs.flatMap(s => s.steps).map(s => ({ text: s.instruction, dist: s.distance, dur: s.duration, idx: s.way_points[0], man: manORS(s.type), road: s.name && s.name !== '-' ? s.name : '' }));
  const legs = segs.map(s => s.steps[s.steps.length - 1].way_points[1]);
  return { engine: 'ors', coords, steps, duration: f.properties.summary.duration, legs, avoidTolls, tolls: { cost: null, count: null, violated: false } };
}

/** HERE flexible polyline (github.com/heremaps/flexible-polyline) → [[lat, lng], …] */
/** HERE flexible polyline, precision 5, no third dimension (for traffic corridors) */
export function encodeFlexPolyline(pts) {
  const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const uvar = u => { let out = ''; while (u >= 32) { out += ALPHA[(u % 32) + 32]; u = Math.floor(u / 32); } return out + ALPHA[u]; };
  let enc = uvar(1) + uvar(5), plat = 0, plng = 0;
  for (const [lat, lng] of pts) {
    const la = Math.round(lat * 1e5), ln = Math.round(lng * 1e5);
    for (const dv of [la - plat, ln - plng]) enc += uvar(dv >= 0 ? dv * 2 : -dv * 2 - 1);
    plat = la; plng = ln;
  }
  return enc;
}

/** A stretch of route as HERE traffic corridors: simplified, at most 300 points each, overlapping by one point */
export function corridorChunks(coords, { maxPts = 300, tolM = 15 } = {}) {
  const pts = simplify(coords, tolM), out = [];
  for (let i = 0; i < pts.length - 1; i += maxPts - 1) out.push(pts.slice(i, i + maxPts));
  return out;
}

/* ---------- HERE requests: with your own key, or through the Clearway server (which holds the key) ---------- */
const HERE_SERVICES = { 'router.hereapi.com': 'router', 'geocode.search.hereapi.com': 'geocode', 'revgeocode.search.hereapi.com': 'revgeocode',
  'autosuggest.search.hereapi.com': 'autosuggest', 'data.traffic.hereapi.com': 'traffic' };
/** "server:<address>" in place of a key means: ask the Clearway server, which adds the key itself */
export const serverKey = base => 'server:' + base.replace(/\/+$/, '');
export const viaServer = key => typeof key === 'string' && key.startsWith('server:');
export function hereUrl(host, path, params, key) {
  const q = (params instanceof URLSearchParams ? params : new URLSearchParams(params));
  q.delete('apiKey');
  if (viaServer(key)) return `${key.slice(7)}/api/here/${HERE_SERVICES[host]}${path}?${q}`;
  q.set('apiKey', key);
  return `https://${host}${path}?${q}`;
}
const keyHint = key => viaServer(key) ? ' (the Clearway server)' : ' (check the HERE API key in Settings)';

/** HERE Traffic API v7 incidents in an area ("corridor:…;r=…" or "circle:lat,lng;r=…"), normalized */
export async function hereIncidents(key, area) {
  const r = await fetch(hereUrl('data.traffic.hereapi.com', '/v7/incidents', { in: area, locationReferencing: 'shape' }, key));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('HERE traffic: ' + (j.title || j.error_description || 'HTTP ' + r.status));
  return (j.results || []).map(normIncident);
}

/** Closures along a stretch of route (one request per 300-point corridor) */
export async function closuresAlong(key, coords, radiusM = 50) {
  const seen = new Map();
  for (const chunk of corridorChunks(coords)) {
    for (const c of await hereIncidents(key, `corridor:${encodeFlexPolyline(chunk)};r=${radiusM}`)) seen.set(c.id, c);
  }
  return [...seen.values()];
}

export function decodeFlexPolyline(enc) {
  const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const nums = []; let acc = 0, shift = 0;
  for (const ch of enc) {
    const v = ALPHA.indexOf(ch); if (v < 0) throw new Error('Bad route geometry from HERE');
    acc += (v & 31) * 2 ** shift; shift += 5;
    if (!(v & 32)) { nums.push(acc); acc = 0; shift = 0; }
  }
  if (nums[0] !== 1) throw new Error('Unsupported HERE polyline version');
  const h = nums[1], f = 10 ** (h & 15), step = (h >> 4) & 7 ? 3 : 2;
  const signed = u => u % 2 ? -(u + 1) / 2 : u / 2;
  const out = []; let lat = 0, lng = 0;
  for (let i = 2; i + 1 < nums.length; i += step) { lat += signed(nums[i]); lng += signed(nums[i + 1]); out.push([lat / f, lng / f]); }
  return out;
}

/** HERE Routing v8, truck mode: plans around height/weight/axle/hazmat restrictions and reports
 *  (as "critical notices", located with spans=notices) any it could not avoid */
export async function routeHERE(stops, spec, key, avoid = [], opts = {}) { return (await routeHEREAll(stops, spec, key, avoid, opts))[0]; }

/** Notices that are about preferences, not about whether the truck may legally use the road */
const SOFT_NOTICES = new Set(['violatedAvoidTollRoad', 'violatedAvoidUTurns', 'violatedAvoidDifficultTurns', 'violatedAvoidControlledAccessHighway', 'violatedAvoidTunnel']);

/** Cheapest way to pay one toll: HERE lists a fare per payment method (cash, transponder…) */
function cheapestFare(toll) {
  const prices = (toll.fares || []).map(f => f.convertedPrice?.value ?? f.price?.value).filter(v => typeof v === 'number');
  return prices.length ? Math.min(...prices) : null;
}
/** Toll cost of a HERE route in USD: the section totals when HERE sums them, else the cheapest fare of each toll */
export function hereTolls(route) {
  let cost = 0, known = true, count = 0, violated = false;
  for (const s of route.sections || []) {
    if ((s.notices || []).some(n => n.code === 'violatedAvoidTollRoad')) violated = true;
    const tolls = s.tolls || [];
    count += tolls.length;
    const total = s.summary?.tolls?.total?.value;
    if (typeof total === 'number') { cost += total; continue; }
    for (const t of tolls) { const c = cheapestFare(t); if (c == null) known = false; else cost += c; }
  }
  return { cost: known ? Math.round(cost * 100) / 100 : null, count, violated };
}

/** HERE truck routes, best first. alternatives: how many more to ask for (only for a plain A→B trip). */
export async function routeHEREAll(stops, spec, key, avoid = [], { departureTime, alternatives = 0, avoidTolls = false, course = null } = {}) {
  const p = new URLSearchParams({
    // origin course: the way the truck faces, so a new route from a moving truck goes forward
    transportMode: 'truck', origin: `${stops[0].lat},${stops[0].lng}${course != null ? `;course=${Math.round(course) % 360}` : ''}`, destination: `${stops.at(-1).lat},${stops.at(-1).lng}`,
    return: 'polyline,summary,actions,instructions,tolls', spans: 'notices,maxSpeed,dynamicSpeedInfo', currency: 'USD', 'tolls[summaries]': 'total',
    'vehicle[height]': Math.ceil(spec.heightM * 100),            // centimeters
    'vehicle[width]': Math.ceil(spec.widthM * 100),
    'vehicle[length]': Math.ceil(spec.lengthM * 100),
    'vehicle[grossWeight]': Math.round(spec.grossKg),            // kilograms
    'vehicle[weightPerAxle]': Math.round(spec.axleKg),
    'vehicle[axleCount]': spec.axles || 5,                        // toll prices depend on it
    'avoid[features]': avoidTolls ? 'ferry,carShuttleTrain,uTurns,difficultTurns,tollRoad' : 'ferry,carShuttleTrain,uTurns,difficultTurns'   // roads only, and no U-turns or tight turns unless there's no other way
  });
  for (const s of stops.slice(1, -1)) p.append('via', `${s.lat},${s.lng}`);
  if (spec.hazmat) p.set('vehicle[shippedHazardousGoods]', 'other');
  if (departureTime) p.set('departureTime', departureTime);     // 'any' = ignore today's traffic and short closures
  if (alternatives && stops.length === 2) p.set('alternatives', String(alternatives));
  if (avoid.length) p.set('avoid[areas]', avoid.map(([la, ln]) => {
    const d = 25 / 110540, e = 25 / (111320 * Math.cos(la * Math.PI / 180));
    return `bbox:${(ln - e).toFixed(6)},${(la - d).toFixed(6)},${(ln + e).toFixed(6)},${(la + d).toFixed(6)}`;
  }).join('|'));
  const r = await fetch(hereUrl('router.hereapi.com', '/v8/routes', p, key));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('HERE truck routing: ' + (j.title || j.error_description || j.error || 'HTTP ' + r.status) + (r.status === 401 || r.status === 403 || r.status === 429 ? keyHint(key) : ''));
  if (!j.routes?.length) throw new Error('HERE found no truck route' + (j.notices?.length ? ': ' + j.notices.map(n => n.title).join('; ') : '.'));
  return j.routes.map((route, alt) => parseHERE(route, alt, avoidTolls));
}

function parseHERE(route, alt = 0, avoidTolls = false) {
  const coords = [], steps = [], notices = [], legs = [], speeds = [], traffic = []; let duration = 0, baseDuration = 0, ferry = false;
  for (const s of route.sections) {
    if (s.type === 'ferry' || s.transport?.mode === 'ferry' || s.transport?.mode === 'carShuttleTrain') ferry = true;
    const base = coords.length ? coords.length - 1 : 0, pts = decodeFlexPolyline(s.polyline);
    coords.push(...(coords.length ? pts.slice(1) : pts));
    legs.push(coords.length - 1);
    duration += s.summary?.duration || 0;
    baseDuration += s.summary?.baseDuration ?? s.summary?.duration ?? 0;
    for (const act of s.actions || []) steps.push({ text: act.instruction || act.action, dist: act.length, dur: act.duration, idx: base + (act.offset || 0), man: manHERE(act) });
    speeds.push(...speedSpans(s.spans, base));
    traffic.push(...trafficSpans(s.spans, base));
    const where = {};                                             // notice index → first polyline point it applies to
    for (const sp of s.spans || []) for (const n of sp.notices || []) if (where[n] == null) where[n] = sp.offset;
    (s.notices || []).forEach((n, i) => notices.push({ ...n, idx: base + (where[i] ?? 0) }));
  }
  return { engine: 'here', coords, steps, duration, notices, legs, ferry, alt, tolls: hereTolls(route), avoidTolls, speeds,
           traffic, baseDuration: traffic.length ? baseDuration : null };
}
/** HERE's critical notices → Clearway warnings (the route must already have .cum) */
export function hereHazards(R) {
  const out = [];
  (R.notices || []).filter(n => n.severity === 'critical' && !SOFT_NOTICES.has(n.code)).forEach((n, k) => {
    const d = (n.details || [])[0] || {}, idx = Math.min(n.idx, R.coords.length - 1), [lat, lng] = R.coords[idx];
    const cm = d.maxHeight, kg = d.maxGrossWeight ?? d.maxWeight?.value, axle = d.maxWeightPerAxle;
    const base = { id: `here/${k}`, osm: null, src: 'HERE', lat, lng, along: R.cum[idx], name: '', raw: d.cause || n.title || n.code };
    if (cm) out.push({ ...base, type: 'height', limit: cm / 100, kind: 'Height restriction' });
    else if (kg) out.push({ ...base, type: 'weight', limit: kg, kind: 'Weight restriction' });
    else if (axle) out.push({ ...base, type: 'axle', limit: axle, kind: 'Axle restriction' });
    else out.push({ ...base, type: 'restrict', limit: null, kind: n.title || 'Truck restriction' });
  });
  return out;
}

/** Free OSRM demo server: car routing only, used when there's no truck-routing key */
export async function routeOSRM(stops) { return (await routeOSRMAll(stops, false))[0]; }

/** OSRM routes, best first. With alternatives (only possible for a plain A→B trip) the server offers up to 2 more,
 *  so a car-router trip can still dodge a low bridge by picking another way. */
/** Free router, trip with stops: each leg asked separately with its own alternatives, so one leg's low bridge
 *  can be dodged without giving up the others. Returns [[leg routes], …] (best first in each). */
export async function routeOSRMLegs(stops) {
  const out = [];
  for (let i = 0; i < stops.length - 1; i++) out.push(await routeOSRMAll([stops[i], stops[i + 1]], true));
  return out;
}
/** Join one route per leg into a single trip route */
export function stitch(legs) {
  const coords = [], steps = [], legLocs = [];
  let duration = 0, ferry = false;
  for (const r of legs) {
    coords.push(...(coords.length ? r.coords.slice(1) : r.coords));
    steps.push(...steps.length ? r.steps.filter((s, i) => i > 0) : r.steps);
    legLocs.push(...(r.legLocs || []));
    duration += r.duration || 0;
    ferry ||= !!r.ferry;
  }
  return { engine: legs[0].engine, coords, steps, duration, legLocs, ferry, alt: legs.map(r => r.alt || 0).join('-') };
}

export async function routeOSRMAll(stops, alternatives = true, { course = null } = {}) {
  const alt = alternatives && stops.length === 2 && !stops.some(s => s.via) ? '&alternatives=2' : '';
  // through-points (s.via) bend the route without being stops: no leg ends, no "arrive" there
  const wp = stops.some(s => s.via) ? '&waypoints=' + stops.map((s, i) => s.via ? null : i).filter(i => i != null).join(';') : '';
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${stops.map(s => `${s.lng},${s.lat}`).join(';')}?overview=full&geometries=geojson&steps=true${alt}${wp}${course != null ? '&bearings=' + [`${Math.round(course) % 360},60`, ...stops.slice(1).map(() => '')].join(';') : ''}`);
  const j = await r.json().catch(() => ({}));
  if (j.code !== 'Ok') throw new Error('Routing failed: ' + (j.message || j.code || r.status));
  return j.routes.map((rt, i) => {
    const coords = rt.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    const steps = rt.legs.flatMap(l => l.steps).map(s => ({ text: osrmText(s), dist: s.distance, dur: s.duration, loc: [s.maneuver.location[1], s.maneuver.location[0]], man: manOSRM(s.maneuver), road: (s.ref || '').split(';')[0] || s.name || '', lanes: osrmLanes(s), ...signOf(s) }));
    if (steps.at(-1)?.man === 'arrive') steps.at(-1).text = 'Arrive at your destination';
    return { engine: 'osrm', coords, steps, duration: rt.duration, alt: i, legLocs: rt.legs.map(l => l.steps.at(-1).maneuver.location),
             ferry: rt.legs.some(l => l.steps.some(s => s.mode === 'ferry' || s.mode === 'train')) };
  });
}
/** Exit number and sign text of an OSRM step: exits "9A;9B", destinations "I 95 South: Trenton, New Brunswick" */
export function signOf(s) {
  const exit = (s.exits || '').split(';')[0].trim() || null;
  const d = (s.destinations || '').trim(), colon = d.indexOf(':');
  const toward = (colon >= 0 ? d.slice(colon + 1) : d).split(',').map(x => x.trim()).filter(Boolean).slice(0, 2).join(', ') || null;
  const signRef = colon >= 0 ? d.slice(0, colon).split(',')[0].trim().replace(/^(I|US|[A-Z]{2}) (\d)/, '$1-$2') : null;
  return { exit, toward, signRef };
}
export function osrmText(s) {
  const m = s.maneuver, ref = (s.ref || '').split(';')[0].replace(/^(I|US|[A-Z]{2}) (\d)/, '$1-$2');
  const road = ref && s.name && !s.name.includes(ref) ? `${ref} (${s.name})` : ref || s.name || '';
  const { exit, toward, signRef } = signOf(s);
  const where = m.modifier && /left|right/.test(m.modifier) ? ` on the ${m.modifier.includes('left') ? 'left' : 'right'}` : '';
  if (m.type === 'off ramp' && (exit || toward)) return `Take ${exit ? 'exit ' + exit : 'the exit'}${where}${toward ? ' toward ' + toward : ''}`;
  if ((m.type === 'on ramp' || m.type === 'fork') && (signRef || toward)) {
    const verb = m.type === 'fork' ? `Keep ${m.modifier?.includes('left') ? 'left' : 'right'}` : `Take the ramp${where}`;
    return `${verb}${signRef ? ' onto ' + signRef : ''}${toward ? ' toward ' + toward : ''}`;
  }
  const verb = { depart: 'Head out', arrive: 'Arrive at stop', turn: 'Turn', 'new name': 'Continue', merge: 'Merge', 'on ramp': 'Take the ramp', 'off ramp': 'Take the exit', fork: 'Keep', 'end of road': 'Turn', continue: 'Continue', roundabout: 'Enter the roundabout', rotary: 'Enter the rotary' }[m.type] || 'Continue';
  const mod = m.modifier && m.type !== 'depart' && m.type !== 'arrive' ? ' ' + m.modifier : '';
  return verb + mod + (road && m.type !== 'arrive' ? ' onto ' + road : '');
}

/* ---------- Overpass (live OpenStreetMap queries) ---------- */
/* Public servers are often busy (429) or briefly down (502/504), and one mirror answers 200 with an error page:
   retry with backoff across mirrors, time out hung requests and accept only real Overpass JSON */
export const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
export async function overpass(q, { attempts = 6, timeoutMs = 100000, wait = sleep } = {}) {
  let status = 0;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(OVERPASS[attempt % OVERPASS.length], {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q), signal: ctl.signal
      });
      status = r.status;
      if (r.status === 400) break;                                // bad query: retrying won't help
      if (r.ok) {
        const j = await r.json().catch(() => null);
        if (j && Array.isArray(j.elements) && !j.remark?.includes('runtime error')) return j;
        status = 'bad response';
      }
    } catch { status = 0; } finally { clearTimeout(timer); }
    if (attempt < attempts - 1) await wait(2000 * (attempt + 1));
  }
  throw new Error(`Map data servers are busy${status ? ' (' + status + ')' : ''}. Wait a minute and plan again.`);
}

export const ROUTE_SELECTORS = ['way["maxheight"]', 'way["maxheight:physical"]', 'node["maxheight"]', 'node["maxheight:physical"]',
  'way["maxweight"]', 'way["maxweight:hgv"]', 'way["maxaxleload"]', 'way["hgv"~"^(no|destination|delivery)$"]'];
/** Every mapped height/weight/axle limit and truck ban within 25 m of the route, via live Overpass */
export async function fetchRestrictions(route, onProgress = () => {}) {
  const pts = simplify(route.coords, 8), found = new Map(), N = 180;
  const chunks = []; for (let i = 0; i < pts.length - 1; i += N) chunks.push(pts.slice(i, i + N + 1));
  const sel = [...ROUTE_SELECTORS, ...NOTE_SELECTORS, ...CONTROL_SELECTORS, ...LANE_SELECTORS].map(s => s.replace(/^way/, 'way.w').replace(/^node/, 'node.n')).join(';');
  for (let k = 0; k < chunks.length; k++) {
    onProgress(k + 1, chunks.length);
    const line = chunks[k].map(([la, ln]) => la.toFixed(5) + ',' + ln.toFixed(5)).join(',');
    const j = await overpass(`[out:json][timeout:90];way(around:25,${line})->.w;node(around:25,${line})->.n;(${sel};);out geom;`);
    for (const el of j.elements) found.set(el.type + el.id, el);
  }
  return [...found.values()];
}
