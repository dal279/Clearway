// Parking reports from other drivers: how many are parked at a rest area or truck stop now, and how busy it is (1-5).
// Talks to server/parking.py. Where it lives is a setting; by default the app asks its own site (/api/parking),
// which is where tools/serve.py answers.
export const BUSY = { 1: 'Plenty of room', 2: 'Some room', 3: 'Filling up', 4: 'Nearly full', 5: 'Packed' };
export const NEAR_M = 1500;

/** Places worth a parking report: truck parking, rest areas, service plazas and truck stops */
export const parkable = p => /^(Truck parking|Rest area|Service plaza|Truck stop)$/.test(p.kind || '');

export function apiBase(setting, origin = '') {
  const s = (setting || '').trim().replace(/\/+$/, '');
  if (s) return /\/api\/parking$/.test(s) ? s : s + '/api/parking';
  return origin.replace(/\/+$/, '') + '/api/parking';
}

/** A random id for this phone, kept in the browser: no name, no account */
export function deviceId(storage) {
  let id = storage.get('cw.device', null);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id || '')) {
    const b = new Uint8Array(16); crypto.getRandomValues(b);
    id = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    storage.set('cw.device', id);
  }
  return id;
}

/** One line for a place: "🅿 3 drivers parked now · Nearly full (4.2/5, 2 reports, 20 min ago)" */
export function statusText(st, now = Date.now() / 1000) {
  if (!st) return '';
  const parked = st.parked ? `${st.parked} ${st.parked === 1 ? 'driver' : 'drivers'} parked now` : 'No one checked in';
  if (st.busy == null) return `🅿 ${parked} · no busy reports in the last 3 hours`;
  const ago = Math.max(0, Math.round((now - st.lastAt) / 60));
  const when = ago < 1 ? 'just now' : ago < 60 ? `${ago} min ago` : `${Math.round(ago / 60)} h ago`;
  return `🅿 ${parked} · ${BUSY[Math.min(5, Math.max(1, Math.round(st.busy)))]} (${st.busy}/5, ${st.reports} ${st.reports === 1 ? 'report' : 'reports'}, last ${when})`;
}
export const busyLevel = st => st?.busy == null ? 'none' : st.busy >= 4.5 ? 'full' : st.busy >= 3.5 ? 'high' : st.busy >= 2.5 ? 'mid' : 'low';

async function call(base, path, { body, fetchFn = fetch } = {}) {
  const r = await fetchFn(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  let out = null;
  try { out = await r.json(); } catch { /* not our server */ }
  if (!r.ok || !out) throw new Error(out?.error || (r.status === 404 ? 'no parking server here' : `parking server answered ${r.status}`));
  return out;
}

export const parkingStatus = (base, ids, opt) => ids.length ? call(base, '/status?ids=' + ids.map(encodeURIComponent).join(','), opt).then(o => o.places) : Promise.resolve({});
export const myCheckin = (base, device, opt) => call(base, '/me?device=' + device, opt).then(o => o.checkin);
export const checkIn = (base, { device, place, busy, lat, lng }, opt) =>
  call(base, '/checkin', { ...opt, body: { device, busy, lat, lng, place: { id: place.id, name: place.name, lat: place.lat, lng: place.lng } } });
export const checkOut = (base, device, opt) => call(base, '/checkout', { ...opt, body: { device } });
