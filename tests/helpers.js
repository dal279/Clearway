/* Shared test fixtures: synthetic routes, OSM elements and a fetch mock. */
import { prepRoute } from '../js/geo.js';
import { truckSpec } from '../js/units.js';

export const DEFAULT_PROFILE = { hFt: 13, hIn: 6, weightLb: 80000, lengthFt: 72, widthIn: 102, axleLb: 34000, bufferIn: 3, hazmat: false };
export const spec = (over = {}) => truckSpec({ ...DEFAULT_PROFILE, ...over });

/** Straight route north from (lat0, lng) with n points ~111 m apart */
export function northRoute(lat0 = 40.80, lng = -74.15, n = 61, extra = {}) {
  const coords = []; for (let i = 0; i < n; i++) coords.push([lat0 + i * 0.001, lng]);
  return prepRoute({ coords, steps: [], duration: 600, engine: 'osrm', ...extra });
}
export const way = (id, lat0, lat1, tags, lng = -74.15) => ({ type: 'way', id, tags, geometry: [{ lat: lat0, lon: lng }, { lat: lat1, lon: lng }] });

/** Replace global fetch with a router: [[regexOrString, (url, opts) => response-like], …] */
export function mockFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts });
    for (const [m, h] of routes) if (m instanceof RegExp ? m.test(url) : String(url).includes(m)) return h(String(url), opts);
    throw new Error('unmocked fetch ' + url);
  };
  return calls;
}
export const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

/** Minimal HERE flexible-polyline encoder (precision 5, 2D) for building mock responses */
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const uv = n => { let s = ''; while (n > 31) { s += ALPHA[(n % 32) | 32]; n = Math.floor(n / 32); } return s + ALPHA[n]; };
const sv = n => uv(n < 0 ? -2 * n - 1 : 2 * n);
export function encodeFlex(pts) {
  let s = uv(1) + uv(5), la = 0, ln = 0;
  for (const [a, b] of pts) { const A = Math.round(a * 1e5), B = Math.round(b * 1e5); s += sv(A - la) + sv(B - ln); la = A; ln = B; }
  return s;
}

/** A prepared straight route from a to b with n segments */
export function straightRoute(a, b, n = 200, extra = {}) {
  const coords = Array.from({ length: n + 1 }, (_, i) => [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
  return prepRoute({ coords, steps: [], duration: 3600, engine: 'here', ...extra });
}
