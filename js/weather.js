// Weather along the route at the hour the truck gets there: wind gusts (the big one for high-profile trailers),
// snow, freezing rain, heavy rain, fog, storms. Forecast from Open-Meteo, plus National Weather Service alerts
// (US only). Both are free and need no key.
import { pointAt } from './geo.js';

const MI = 1609.344;
export const GUST = { danger: 50, risky: 40, breezy: 30 };          // mph

/** Points every `everyMi` miles (and the end), each with the clock time the truck is there */
export function samplePoints(route, clockAt, { everyMi = 40, max = 40 } = {}) {
  const D = route.distance, step = Math.max(everyMi * MI, D / (max - 1)), out = [];
  for (let a = 0; a < D; a += step) out.push(a);
  out.push(D);
  return out.map(along => { const p = pointAt(route, along); return { along, lat: p[0], lng: p[1], at: clockAt(along) }; });
}

export function openMeteoUrl(points) {
  const f = x => x.toFixed(3);
  return 'https://api.open-meteo.com/v1/forecast?latitude=' + points.map(p => f(p.lat)).join(',') + '&longitude=' + points.map(p => f(p.lng)).join(',')
    + '&hourly=temperature_2m,precipitation,snowfall,weather_code,wind_speed_10m,wind_gusts_10m,visibility'
    + '&wind_speed_unit=mph&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=GMT&forecast_days=7';
}

/** The forecast hour closest to a time, from one Open-Meteo location's hourly block */
export function hourAt(hourly, at) {
  const t = hourly?.time || [];
  if (!t.length) return null;
  let best = -1, gap = Infinity;
  for (let i = 0; i < t.length; i++) { const g = Math.abs(Date.parse(t[i] + 'Z') - at); if (g < gap) { gap = g; best = i; } }
  if (gap > 90 * 60000) return null;                                  // the trip runs past the forecast
  const v = k => hourly[k]?.[best] ?? null;
  return { tempF: v('temperature_2m'), precipIn: v('precipitation'), snowIn: v('snowfall'), code: v('weather_code'), windMph: v('wind_speed_10m'), gustMph: v('wind_gusts_10m'), visM: v('visibility') };
}

/** What a truck driver needs to know about one hour of weather: [{ kind, level: 'warn'|'caution', text }] */
export function judge(h) {
  if (!h) return [];
  const out = [], code = h.code ?? -1, g = Math.round(h.gustMph ?? 0);
  if (g >= GUST.danger) out.push({ kind: 'wind', level: 'warn', text: `Gusts to ${g} mph: dangerous for high-profile trucks` });
  else if (g >= GUST.risky) out.push({ kind: 'wind', level: 'warn', text: `Gusts to ${g} mph: risky with a light or empty trailer` });
  else if (g >= GUST.breezy) out.push({ kind: 'wind', level: 'caution', text: `Gusts to ${g} mph` });
  if ([56, 57, 66, 67].includes(code)) out.push({ kind: 'ice', level: 'warn', text: 'Freezing rain: icy roads' });
  else if ((h.snowIn ?? 0) > 0.02 || [71, 73, 75, 77, 85, 86].includes(code))
    out.push({ kind: 'snow', level: (h.snowIn ?? 0) >= 0.4 || [75, 86].includes(code) ? 'warn' : 'caution', text: `Snow${h.snowIn > 0.02 ? ` (${h.snowIn.toFixed(1)} in/hour)` : ''}` });
  else if ((h.precipIn ?? 0) > 0.01 && h.tempF != null && h.tempF <= 34) out.push({ kind: 'ice', level: 'warn', text: `Rain at ${Math.round(h.tempF)}°F: watch for ice` });
  else if ((h.precipIn ?? 0) >= 0.3 || [65, 82].includes(code)) out.push({ kind: 'rain', level: 'caution', text: 'Heavy rain' });
  if (code >= 95) out.push({ kind: 'storm', level: 'warn', text: 'Thunderstorms' });
  if ((h.visM != null && h.visM < 400) || [45, 48].includes(code)) out.push({ kind: 'fog', level: 'caution', text: `Fog${h.visM != null && h.visM < 400 ? ` (under ${Math.max(100, Math.round(h.visM * 3.281 / 100) * 100)} ft visibility)` : ''}` });
  return out;
}

/** Open-Meteo answer (one location, or an array for several) → findings per sample point, merged into stretches */
export function findings(points, answer) {
  const list = Array.isArray(answer) ? answer : [answer];
  const raw = points.map((p, i) => ({ ...p, hour: hourAt(list[i]?.hourly, +p.at) })).map(p => ({ ...p, issues: judge(p.hour) }));
  const out = [];
  for (const p of raw) for (const it of p.issues) {
    const prev = out.findLast(o => o.kind === it.kind);
    if (prev && p.along - prev.to <= 45 * MI) { prev.to = p.along; if (it.level === 'warn') { prev.level = 'warn'; } if (rank(it) > rank(prev)) prev.text = it.text; prev.untilAt = p.at; }
    else out.push({ ...it, from: p.along, to: p.along, at: p.at, untilAt: p.at, lat: p.lat, lng: p.lng });
  }
  return { points: raw, items: out.sort((a, b) => a.from - b.from), covered: raw.filter(p => p.hour).length };
}
const rank = it => (it.level === 'warn' ? 1000 : 0) + (parseInt((it.text.match(/\d+/) || [0])[0], 10) || 0);

const NWS_EVENTS = /wind|winter|blizzard|ice|snow|freez|fog|storm|tornado|hurricane|flood|dust|squall|avalanche/i;
/** National Weather Service alerts in effect where (and when) the truck will be */
export function nwsRelevant(features, at) {
  return (features || []).map(f => f.properties || {}).filter(p => NWS_EVENTS.test(p.event || '') && p.status !== 'Test'
    && (!p.onset || Date.parse(p.onset) <= +at + 3600000) && (!(p.ends || p.expires) || Date.parse(p.ends || p.expires) >= +at - 3600000));
}
const inUS = p => p.lat > 24 && p.lat < 50 && p.lng > -125 && p.lng < -66 || (p.lat > 51 && p.lat < 72 && p.lng < -129);

/** Fetch it all. Never throws: a failed source is reported in `errors` */
export async function weatherAlong(route, clockAt, { fetchFn = fetch, nwsMax = 12 } = {}) {
  const points = samplePoints(route, clockAt), errors = [];
  let res = { points, items: [], covered: 0 };
  try {
    const r = await fetchFn(openMeteoUrl(points));
    if (!r.ok) throw new Error(`forecast service answered ${r.status}`);
    res = findings(points, await r.json());
  } catch (e) { errors.push(e.message); }
  const us = points.filter(inUS), pick = us.filter((_, i) => i % Math.ceil(us.length / nwsMax || 1) === 0).slice(0, nwsMax);
  const alerts = new Map();
  await Promise.all(pick.map(async p => {
    try {
      const r = await fetchFn(`https://api.weather.gov/alerts/active?point=${p.lat.toFixed(4)},${p.lng.toFixed(4)}`, { headers: { Accept: 'application/geo+json' } });
      if (!r.ok) return;
      for (const a of nwsRelevant((await r.json()).features, p.at)) if (!alerts.has(a.id || a.headline)) alerts.set(a.id || a.headline, { event: a.event, headline: a.headline, area: a.areaDesc, severity: a.severity, along: p.along, at: p.at, lat: p.lat, lng: p.lng });
    } catch { /* alerts are a bonus */ }
  }));
  return { ...res, alerts: [...alerts.values()].sort((a, b) => a.along - b.along), errors };
}
