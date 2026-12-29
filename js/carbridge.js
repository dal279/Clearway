/* Clearway — bridge to the car screens (CarPlay, Android Auto) when Clearway runs as the native app.
   The route, warnings and guidance stay in the web app; once a second it sends the car screen what to show.
   In a normal browser there is no native side and every call here does nothing. */

const cap = () => (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) ? window.Capacitor : null;
const plugin = name => cap()?.Plugins?.[name] || null;

/** Running inside the native app (iPhone/Android), so car screens may be connected */
export const isNative = () => !!cap();

/** Route points from just behind the truck to `aheadM` ahead, at most `max` of them (for the car map) */
export function routeAhead(R, along, aheadM = 40000, behindM = 300, max = 300) {
  const pts = [];
  for (let i = 0; i < R.coords.length; i++) {
    const c = R.cum[i];
    if (c < along - behindM) continue;
    if (c > along + aheadM) { pts.push(R.coords[i]); break; }
    pts.push(R.coords[i]);
  }
  if (pts.length <= max) return pts;
  const step = (pts.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, k) => pts[Math.round(k * step)]);
}

/**
 * Everything the car screen shows, as plain JSON:
 * the next maneuver, the one after, distance/time left, arrival time, the route ahead, the next warning, speeds.
 */
export function carPayload({ R, along, pos, heading = null, destination = '', alert = null, speedLimitMph = null, speedMph = null, now = Date.now() }) {
  const i = R.steps.findIndex(s => s.along > along + 5);
  const step = i >= 0 ? R.steps[i] : null, after = i >= 0 ? R.steps[i + 1] : null;
  const remainingM = Math.max(0, R.distance - along);
  const remainingS = Math.round((R.duration || 0) * (remainingM / (R.distance || 1)));
  const pack = s => s && { text: s.text, man: s.man || 'straight', road: s.road || '', distanceM: Math.max(0, Math.round(s.along - along)) };
  return {
    navigating: true,
    position: pos, heading,
    step: step ? pack(step) : { text: 'Arrive at your destination', man: 'arrive', road: '', distanceM: Math.round(remainingM) },
    next: pack(after),
    remainingM: Math.round(remainingM), remainingS, etaMs: now + remainingS * 1000,
    destination,
    route: routeAhead(R, along),
    alert: alert && { id: alert.id, text: alert.text, detail: alert.detail || '', distanceM: Math.round(alert.distanceM), sign: alert.sign || '', kind: alert.kind || 'warning' },
    speedLimitMph, speedMph: speedMph == null ? null : Math.round(speedMph)
  };
}

let last = 0;
/** Send the car screen an update (at most once a second unless forced) */
export function sendToCar(payload, { now = Date.now(), force = false } = {}) {
  const p = plugin('CarNav');
  if (!p || (!force && now - last < 1000)) return false;
  last = now;
  p.update(payload).catch(() => {});
  return true;
}
/** A warning to pop up on the car screen right away (low bridge, weigh station, closure ahead) */
export function carAlert(a) { plugin('CarNav')?.alert(a).catch(() => {}); }
/** Navigation finished or stopped: the car screen goes back to its idle map */
export function carEnd() { last = 0; plugin('CarNav')?.update({ navigating: false }).catch(() => {}); }
/** The driver pressed Stop on the car screen */
export function onCarStop(fn) { plugin('CarNav')?.addListener?.('stopNavigation', fn); }

/**
 * GPS that keeps working with the screen off in the native app (background location),
 * and plain browser GPS everywhere else. Returns a function that stops watching.
 */
export async function watchPosition(onFix, onError) {
  const bg = plugin('BackgroundGeolocation');
  if (bg) {
    const id = await bg.addWatcher({ backgroundTitle: 'Clearway Truck GPS is navigating', backgroundMessage: 'Keeping your truck route and warnings live.', requestPermissions: true, stale: false, distanceFilter: 10 },
      (loc, err) => err ? onError({ code: err.code === 'NOT_AUTHORIZED' ? 1 : 2, message: err.message }) :
        onFix({ coords: { latitude: loc.latitude, longitude: loc.longitude, accuracy: loc.accuracy, speed: loc.speed, heading: loc.bearing } }));
    return () => bg.removeWatcher({ id });
  }
  const id = navigator.geolocation.watchPosition(onFix, onError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  return () => navigator.geolocation.clearWatch(id);
}
