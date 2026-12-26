/* Clearway — "Save for offline": the trip and the map along it, for driving without cell service.
   The map comes from a map pack (a .pmtiles file of OpenStreetMap vector tiles) that you host next to the app.
   OpenStreetMap's own tile server forbids prefetching and offline use, so it is never bulk-downloaded. */
import { hav, pointAt } from './geo.js';

/* ---------- which tiles to keep ---------- */
const R_EARTH = 6378137;
export const tileOf = (lat, lng, z) => {
  const n = 2 ** z, s = Math.sin(lat * Math.PI / 180);
  return [Math.floor((lng + 180) / 360 * n), Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)];
};
/** Width of one tile in meters at this latitude */
export const tileMeters = (lat, z) => 2 * Math.PI * R_EARTH * Math.cos(lat * Math.PI / 180) / 2 ** z;

/** How wide a strip of map to keep at each zoom: wide and coarse for the overview, narrow and detailed for driving.
 *  Zooms past the pack's last zoom are drawn by enlarging (overzoom), so they need no tiles. */
export const BANDS = [
  { z: 5, m: 40000 }, { z: 6, m: 40000 }, { z: 7, m: 30000 }, { z: 8, m: 20000 }, { z: 9, m: 15000 },
  { z: 10, m: 8000 }, { z: 11, m: 5000 }, { z: 12, m: 3000 }, { z: 13, m: 2000 }, { z: 14, m: 800 }
];
/** A wider street-level area around turns and stops, where you're most likely to look around */
export const DETAIL = [{ z: 14, m: 1600 }];
/** The offline map draws every zoom from these tiles; closer zooms are enlarged */
export const OFFLINE_MAX_ZOOM = 14;

function addAround(set, lat, lng, z, m) {
  const dLat = m / 111320, dLng = m / (111320 * Math.cos(lat * Math.PI / 180));
  const [x0, y1] = tileOf(lat - dLat, lng - dLng, z), [x1, y0] = tileOf(lat + dLat, lng + dLng, z);
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) set.add(`${z}/${x}/${y}`);
}

/** Tiles [z, x, y] covering the route corridor, plus detail around turns and stops */
export function corridorTiles(route, { spots = [], maxZoom = OFFLINE_MAX_ZOOM, bands = BANDS, detail = DETAIL } = {}) {
  const set = new Set();
  for (const { z, m } of bands) {
    if (z > maxZoom) continue;
    const step = Math.max(200, Math.min(m, tileMeters(40, z)) / 2);
    for (let d = 0; d <= route.distance + step; d += step) {
      const [lat, lng] = pointAt(route, Math.min(d, route.distance));
      addAround(set, lat, lng, z, m);
    }
  }
  const pts = [...(route.steps || []).map(s => s.loc), ...spots].filter(Boolean);
  for (const { z, m } of detail) if (z <= maxZoom) for (const [lat, lng] of pts) addAround(set, lat, lng, z, m);
  return [...set].map(k => k.split('/').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

/** Rough download size before starting: vector tiles average ~12 KB along roads (less at low zoom) */
export const estimateBytes = tiles => tiles.reduce((n, [z]) => n + (z <= 8 ? 25e3 : z <= 12 ? 14e3 : 10e3), 0);
export const mb = bytes => bytes < 1e6 ? '<1' : String(Math.round(bytes / 1e6));

/* ---------- storage on the device (IndexedDB) ---------- */
let dbp = null;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('clearway-offline', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('ranges'); r.result.createObjectStore('trip'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), req = fn(t.objectStore(store));
    t.oncomplete = () => res(req?.result);
    t.onerror = t.onabort = () => rej(t.error || new Error('Storage failed'));
  });
}
export const idbGet = (store, key) => tx(store, 'readonly', s => s.get(key));
export const idbPut = (store, key, val) => tx(store, 'readwrite', s => s.put(val, key));
export const idbClear = store => tx(store, 'readwrite', s => s.clear());

/** Ask the browser not to clear our storage when space runs low (best effort) */
export async function keepStorage() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}

/* ---------- the map pack, read through a cache ---------- */
/** A pmtiles Source: byte ranges saved for the trip come from the device, anything else from the network.
 *  While `recording`, every range fetched is saved, so the same requests work later without service. */
export class SavedRangeSource {
  constructor(url, FetchSource) { this.url = url; this.net = new FetchSource(url); this.recording = false; this.bytes = 0; }
  getKey() { return this.url; }
  async getBytes(offset, length, signal, etag) {
    const key = `${this.url}|${offset}:${length}`;
    const hit = await idbGet('ranges', key).catch(() => null);
    if (hit) return { data: hit };
    if (this.offlineOnly && !navigator.onLine) throw new Error('Not saved for offline');   // don't even try the network
    const r = await this.net.getBytes(offset, length, signal, etag);
    if (this.recording) { await idbPut('ranges', key, r.data); this.bytes += r.data.byteLength; }
    return r;
  }
}

/** Is there a map pack at this URL? (HEAD request; a pack is at least a header long) */
export async function packAvailable(url) {
  try { const r = await fetch(url, { method: 'HEAD', cache: 'no-store' }); return r.ok && +(r.headers.get('content-length') || 1e9) > 127; }
  catch { return false; }
}

/**
 * Download the map along the route into the device. Replaces any earlier saved map.
 * lib = { PMTiles, FetchSource } from the pmtiles script. Returns { tiles, missing, bytes }.
 */
export async function downloadMap(route, { url, lib, spots = [], onProgress = () => {}, signal } = {}) {
  await idbClear('ranges');
  const src = new SavedRangeSource(url, lib.FetchSource);
  src.recording = true;
  const pm = new lib.PMTiles(src);                                   // a fresh instance: its header and directories get saved too
  const header = await pm.getHeader();
  const tiles = corridorTiles(route, { spots, maxZoom: Math.min(OFFLINE_MAX_ZOOM, header.maxZoom ?? 15) })
    .filter(([z]) => z >= (header.minZoom ?? 0));
  let done = 0, missing = 0;
  const queue = tiles.slice();
  const worker = async () => {
    while (queue.length) {
      if (signal?.aborted) throw new DOMException('Download cancelled', 'AbortError');
      const [z, x, y] = queue.shift();
      const t = await pm.getZxy(z, x, y, signal);
      if (!t) missing++;
      onProgress(++done, tiles.length, src.bytes);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return { tiles: tiles.length, missing, bytes: src.bytes };
}

/* ---------- the trip itself ---------- */
/** What's needed to drive the trip later with no service: route, warnings, stops, plan. JSON-safe. */
export function tripSnapshot(state, extra = {}) {
  const R = state.route;
  return {
    v: 1, savedAt: new Date().toISOString(), stops: state.stops,
    route: { coords: R.coords, steps: R.steps, duration: R.duration, engine: R.engine, legLocs: R.legLocs || null },
    hazards: state.hazards, fed: state.fed, weigh: state.weigh, hosStops: state.hosStops, avoid: state.avoid,
    notes: state.notes, detours: state.detours, ...extra
  };
}
export const saveTrip = snap => idbPut('trip', 'saved', snap);
export const loadTrip = () => idbGet('trip', 'saved').catch(() => null);
export async function deleteTrip() { await idbPut('trip', 'saved', null); await idbClear('ranges'); }

/** "Edison, NJ → Chicago, IL" */
export const tripName = snap => `${snap.stops[0]?.label || 'Start'} → ${snap.stops.at(-1)?.label || 'Destination'}`;
/** Did the saved trip's start/end match what's planned now (so we can say it's already saved)? */
export const sameTrip = (snap, stops) => !!snap && snap.stops.length === stops.length &&
  snap.stops.every((s, i) => hav([s.lat, s.lng], [stops[i].lat, stops[i].lng]) < 50);
