/* Clearway service worker: works offline once opened.
   - App shell (HTML, CSS, JS, icons, Leaflet): cache first, refreshed in the background.
   - Offline data (data/**): network first, cached copy when offline.
   - Map tiles: cache first, at most MAX_TILES kept (oldest dropped). Only tiles you've viewed are kept.
   - Routing, address search and Overpass: never cached (always live). */
const VERSION = 'clearway-v28';
const SHELL = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/units.js', 'js/geo.js', 'js/restrictions.js', 'js/services.js', 'js/federal.js', 'js/osmdata.js', 'js/hos.js', 'js/reroute.js', 'js/closures.js', 'js/offline.js', 'js/choices.js', 'js/guidance.js', 'js/carbridge.js', 'js/along.js', 'js/theme.js', 'js/roadnotes.js', 'js/weather.js', 'js/fuel.js', 'js/places.js', 'js/parking.js', 'js/config.js', 'js/lanes.js', 'js/controls.js', 'js/traffic.js', 'js/follow.js', 'js/states.js', 'vendor/pmtiles.js', 'vendor/protomaps-leaflet.js',
  'vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/images/marker-icon.png', 'vendor/leaflet/images/layers.png'];
const TILES = 'clearway-tiles', MAX_TILES = 3000;

self.addEventListener('install', e => {
  // cache: 'reload' skips the browser's own short-term cache, so a new version never stores the old version's files
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

async function trimTiles() {
  const c = await caches.open(TILES), keys = await c.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await c.delete(keys[i]);
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  if (url.hostname === 'tiles.openfreemap.org' && (url.pathname.startsWith('/styles/') || !/\.(pbf|png|json)$/.test(url.pathname) && !url.pathname.includes('/fonts/'))) {
    // the style and the tile set description change when OpenFreeMap publishes new tiles: network first
    e.respondWith(fetch(req).then(res => { if (res.ok) caches.open(TILES).then(c => c.put(req, res.clone())); return res; })
      .catch(() => caches.match(req).then(r => r || new Response('', { status: 504 }))));
    return;
  }
  if (url.hostname === 'tile.openstreetmap.org' || url.hostname === 'tiles.openfreemap.org') {   // map tiles, fonts, sprites (versioned): kept for next time
    e.respondWith(caches.open(TILES).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) { c.put(req, res.clone()); trimTiles(); }
      return res;
    }));
    return;
  }
  if (url.pathname.includes('/api/')) return;                       // Clearway server (routing, parking): always live, never cached
  if (url.pathname.endsWith('.pmtiles')) return;                   // map pack: range requests, saved trip tiles live in IndexedDB
  if (url.origin === location.origin && url.pathname.includes('/data/')) {
    e.respondWith(fetch(req).then(res => { if (res.ok) caches.open(VERSION).then(c => c.put(req, res.clone())); return res; })
      .catch(() => caches.match(req).then(r => r || new Response('', { status: 404 }))));
    return;
  }
  const shell = url.origin === location.origin || url.hostname === 'unpkg.com' || url.hostname.endsWith('fonts.googleapis.com') || url.hostname.endsWith('fonts.gstatic.com');
  if (!shell) return;                                              // APIs: always live
  e.respondWith(caches.match(req).then(hit => {
    const own = url.origin === location.origin;                     // own files: ask the site whether they changed (cheap when they didn't)
    const net = fetch(own ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : req).then(res => { if (res.ok || res.type === 'opaque') caches.open(VERSION).then(c => c.put(req, res.clone())); return res; });
    return hit || net;
  }));
});
