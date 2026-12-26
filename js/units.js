/* Units and formatting shared by every part of Clearway. Pure functions, no DOM. */
export const IN = 0.0254, FT = 0.3048, MI = 1609.344, LB = 0.45359237, SHORT_TON = 907.18474, MPH = MI / 3600;

export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** meters → 13′6″ (or "13 feet 6 inches" when spoken) */
export function ftIn(m, spoken) {
  const t = Math.round(Math.abs(m) / IN), f = Math.floor(t / 12), i = t % 12;
  return spoken ? `${f} feet${i ? ` ${i} inches` : ''}` : `${m < 0 ? '−' : ''}${f}′${i}″`;
}
/** kg → short tons, the unit on US weight-limit signs */
export function tons(kg, spoken) {
  const t = kg / SHORT_TON, n = t < 10 ? +t.toFixed(1) : Math.round(t);
  return spoken ? `${n} tons` : `${n} T`;
}
export const lbs = kg => (Math.round(kg / LB / 100) * 100).toLocaleString('en-US') + ' lb';
export const miles = m => (m / MI).toFixed(m < 10 * MI ? 1 : 0);
export function hhmm(s) { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h ${m}m` : `${m} min`; }
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The truck as the checks need it, in SI units */
export function truckSpec(p) {
  return {
    heightM: (p.hFt * 12 + p.hIn) * IN,
    bufferM: p.bufferIn * IN,
    grossKg: p.weightLb * LB,
    axleKg: p.axleLb * LB,
    widthM: p.widthIn * IN,
    lengthM: p.lengthFt * FT,
    hazmat: !!p.hazmat,
    maxMph: p.maxMph || 65,
    axles: p.axles || 5
  };
}
