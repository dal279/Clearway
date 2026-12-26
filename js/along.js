/* Clearway — find things along the route: diesel, truck parking, rest areas, food.
   Only places close to the road ahead count, listed in the order you'll reach them, with how far off the route. */
import { snap, simplify, hav } from './geo.js';
import { MI } from './units.js';
import { overpass } from './services.js';

const TRUCK_BRANDS = /\b(pilot|flying j|love'?s|travelcenters|\bta\b|petro|ambest|sapp bros|kwik trip|bosselman|speedway|road ranger|quiktrip)\b/i;
const hgv = t => /^(yes|designated)$/.test(t.hgv || '');

export const CATEGORIES = {
  diesel: {
    label: 'Diesel', reach: 1500,
    query: 'nwr["amenity"="fuel"]',
    match: t => t.amenity === 'fuel' && (t['fuel:diesel'] === 'yes' || t['fuel:HGV_diesel'] === 'yes' || hgv(t) || TRUCK_BRANDS.test(`${t.name || ''} ${t.brand || ''}`)),
    kind: t => hgv(t) || TRUCK_BRANDS.test(`${t.name || ''} ${t.brand || ''}`) ? 'Truck stop' : 'Diesel'
  },
  parking: {
    label: 'Truck parking', reach: 2000,
    query: 'nwr["amenity"="parking"]["hgv"~"^(yes|designated)$"];nwr["highway"~"^(services|rest_area)$"]',
    match: t => (t.amenity === 'parking' && hgv(t)) || t.highway === 'services' || (t.highway === 'rest_area' && t.hgv !== 'no'),
    kind: t => t.amenity === 'parking' ? 'Truck parking' : t.highway === 'services' ? 'Service plaza' : 'Rest area'
  },
  rest: {
    label: 'Rest areas', reach: 1500,
    query: 'nwr["highway"~"^(services|rest_area)$"]',
    match: t => t.highway === 'rest_area' || t.highway === 'services',
    kind: t => t.highway === 'services' ? 'Service plaza' : 'Rest area'
  },
  food: {
    label: 'Food', reach: 800,
    query: 'nwr["amenity"~"^(fast_food|restaurant|cafe)$"]',
    match: t => /^(fast_food|restaurant|cafe)$/.test(t.amenity || ''),
    kind: t => ({ fast_food: 'Fast food', restaurant: 'Restaurant', cafe: 'Café' })[t.amenity]
  }
};

/** Overpass query for one category along a stretch of road */
export function alongQuery(coords, cat) {
  const c = CATEGORIES[cat];
  const line = simplify(coords, 200).map(([a, b]) => a.toFixed(4) + ',' + b.toFixed(4)).join(',');
  const parts = c.query.split(';').map(s => `${s}(around:${c.reach},${line});`).join('');
  return `[out:json][timeout:40];(${parts});out center tags 400;`;
}

/**
 * Places of a category near the road ahead: [{ id, name, kind, lat, lng, along, off, tags }], in route order.
 * Same-named places within 300 m are one place (OpenStreetMap often has the building and the pumps).
 */
export function placesAlong(route, pois, cat, { fromAlong = 0, aheadM = 150 * MI, max = 25 } = {}) {
  const c = CATEGORIES[cat], out = [];
  for (const p of pois) {
    const t = p.tags || {};
    if (!c.match(t)) continue;
    const s = snap(route, [p.lat, p.lng]);
    if (s.d > c.reach || s.along < fromAlong - 200 || s.along > fromAlong + aheadM) continue;
    const name = t.name || t.brand || t.operator || c.kind(t);
    if (out.some(o => o.name === name && hav([o.lat, o.lng], [p.lat, p.lng]) < 300)) continue;
    out.push({ id: p.id, name, kind: c.kind(t), lat: p.lat, lng: p.lng, along: s.along, off: s.d, tags: t });
  }
  return out.sort((a, b) => a.along - b.along).slice(0, max);
}

/** Search the road ahead (from `fromAlong`, up to `aheadM`) for a category. Offline data first when it covers it. */
export async function searchAlong(route, cat, { fromAlong = 0, aheadM = 150 * MI, offline = null, overpassOpts = { attempts: 3, timeoutMs: 45000 } } = {}) {
  let pois = offline ? await offline(route, cat, fromAlong, aheadM) : null;
  if (!pois) {
    const seg = route.coords.filter((_, i) => route.cum[i] >= fromAlong - 500 && route.cum[i] <= fromAlong + aheadM);
    const j = await overpass(alongQuery(seg.length > 1 ? seg : route.coords, cat), overpassOpts);
    pois = j.elements.map(e => ({ id: `${e.type}/${e.id}`, lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon, tags: e.tags || {} })).filter(p => p.lat != null);
  }
  return placesAlong(route, pois, cat, { fromAlong, aheadM });
}
