// Day and night looks. "auto" follows the sun where you are (dark from sunset to sunrise),
// "day" is always light, "night" is always dark.

export const THEMES = ['auto', 'day', 'night'];
const rad = Math.PI / 180;
const toDate = j => new Date((j - 2440587.5) * 86400000);

/** Sunrise and sunset for the solar day numbered n (days since 2000-01-01 noon UTC), at lat/lng (east positive).
 *  Returns { rise, set } as Dates, or { polar: 'night' | 'day' } when the sun doesn't rise or doesn't set. */
function sunDay(n, lat, lng) {
  const jStar = n - lng / 360;                                     // mean solar noon
  const M = (357.5291 + 0.98560028 * jStar) % 360;                 // mean anomaly
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const lam = (M + C + 180 + 102.9372) % 360;                      // ecliptic longitude
  const transit = 2451545 + jStar + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * lam * rad);
  const sinD = Math.sin(lam * rad) * Math.sin(23.4397 * rad), cosD = Math.cos(Math.asin(sinD));
  const cosW = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * sinD) / (Math.cos(lat * rad) * cosD);
  if (cosW > 1) return { polar: 'night' };
  if (cosW < -1) return { polar: 'day' };
  const w = Math.acos(cosW) / rad / 360;
  return { rise: toDate(transit - w), set: toDate(transit + w) };
}

/** Sunrise and sunset on the local solar day containing `date` */
export function sunTimes(date, lat, lng) {
  const j = date.getTime() / 86400000 + 2440587.5;
  return sunDay(Math.round(j - 2451545 + lng / 360), lat, lng);
}

/** Is the sun down at this time and place? */
export function isNight(date, lat, lng) {
  const j = date.getTime() / 86400000 + 2440587.5, n0 = Math.round(j - 2451545 + lng / 360);
  for (const n of [n0 - 1, n0, n0 + 1]) {
    const s = sunDay(n, lat, lng);
    if (s.polar) { if (n === n0) return s.polar === 'night'; continue; }
    if (date >= s.rise && date <= s.set) return false;
  }
  return true;
}

/** Which look to show: 'dark' or 'light' */
export function resolveTheme(pref, { date = new Date(), lat = null, lng = null, prefersDark = false } = {}) {
  if (pref === 'night') return 'dark';
  if (pref === 'day') return 'light';
  if (lat == null || lng == null) return prefersDark ? 'dark' : 'light';
  return isNight(date, lat, lng) ? 'dark' : 'light';
}

/** When the look will next change by itself (for "auto"), to say so in Settings */
export function nextChange(date, lat, lng) {
  const j = date.getTime() / 86400000 + 2440587.5, n0 = Math.round(j - 2451545 + lng / 360);
  const times = [];
  for (const n of [n0 - 1, n0, n0 + 1, n0 + 2]) { const s = sunDay(n, lat, lng); if (!s.polar) times.push({ at: s.rise, to: 'light' }, { at: s.set, to: 'dark' }); }
  return times.filter(t => t.at > date).sort((a, b) => a.at - b.at)[0] || null;
}

export const THEME_COLOR = { dark: '#15191d', light: '#ffffff' };
