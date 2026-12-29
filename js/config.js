/* Clearway Truck GPS — settings fixed at publish time.
   DEFAULT_SERVER: the Clearway server (HERE key server + parking reports) every copy of the app uses unless a driver
   types another one in Settings. Empty = this site's own /api (what tools/serve.py provides). Set it once the server
   is hosted, e.g. 'https://clearway-server.onrender.com'. The HERE key is never here: it stays on the server. */
export const DEFAULT_SERVER = '';
