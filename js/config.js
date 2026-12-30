/* Clearway Truck GPS — settings fixed at publish time.
   DEFAULT_SERVER: the Clearway server (HERE key server + parking reports) every copy of the app uses unless a driver
   types another one in Settings. Empty = this site's own /api (what tools/serve.py provides). Set it once the server
   is hosted, e.g. 'https://clearway-server.onrender.com'. The HERE key is never here: it stays on the server. */
export const DEFAULT_SERVER = '';

/* DEFAULT_MAP_SOURCE: the low-data vector map every copy of the app uses unless a driver types another in Settings.
   Either a .pmtiles file hosted anywhere that serves byte ranges (Cloudflare R2, S3, your own server), or a tile
   service URL with {z}/{x}/{y} (for example the Protomaps API, whose key is limited to this site's address).
   Empty = look for data/map/clearway.pmtiles next to the app; if there's none, the picture map is used. */
export const DEFAULT_MAP_SOURCE = '';
