// Live traffic on a HERE route: how much it slows the trip, and where the slow stretches are.
// HERE returns, per stretch of road (spans=dynamicSpeedInfo), the expected speed with today's traffic and without it.

/** HERE spans → [{ idx, traffic, base }] in m/s, one entry per change */
export function trafficSpans(spans = [], base = 0) {
  const out = [];
  for (const sp of spans) {
    const d = sp.dynamicSpeedInfo;
    if (!d || typeof d.trafficSpeed !== 'number' || typeof d.baseSpeed !== 'number') continue;
    out.push({ idx: base + (sp.offset || 0), traffic: d.trafficSpeed, base: d.baseSpeed });
  }
  return out;
}

/** Slow stretches on a prepared route (R.cum, R.traffic): [{ from, to, level: 'slow'|'jam', mph }] in meters along.
 *  Slow = under 60% of the usual speed, jam = under 35%. Short blips are dropped and close stretches merged. */
export function slowSections(R, { slow = 0.6, jam = 0.35, minM = 150, gapM = 250 } = {}) {
  const t = R?.traffic, cum = R?.cum;
  if (!t?.length || !cum) return [];
  const raw = [];
  for (let i = 0; i < t.length; i++) {
    const from = cum[t[i].idx] ?? 0, to = i + 1 < t.length ? cum[t[i + 1].idx] ?? cum.at(-1) : cum.at(-1);
    const ratio = t[i].base > 0 ? t[i].traffic / t[i].base : 1;
    if (ratio >= slow || to <= from) continue;
    raw.push({ from, to, level: ratio < jam ? 'jam' : 'slow', mps: t[i].traffic });
  }
  const out = [];
  for (const s of raw) {
    const p = out.at(-1);
    if (p && s.from - p.to < gapM) { p.to = s.to; if (s.level === 'jam') p.level = 'jam'; p.mps = Math.min(p.mps, s.mps); }
    else out.push({ ...s });
  }
  return out.filter(s => s.to - s.from >= minM).map(s => ({ from: s.from, to: s.to, level: s.level, mph: Math.round(s.mps / 0.44704) }));
}

/** "Traffic adds about 12 min" — or "Light traffic" — or '' when the route has no traffic data */
export function delayText(R) {
  if (R?.baseDuration == null || !R.duration) return '';
  const min = Math.round((R.duration - R.baseDuration) / 60);
  if (min < 3) return 'Light traffic';
  return min < 60 ? `Traffic adds about ${min} min` : `Traffic adds about ${Math.floor(min / 60)} h ${min % 60} min`;
}

/** The next slow stretch that starts (or is under way) within `withinM` ahead */
export function slowAhead(sections, along, withinM = 8000) {
  return (sections || []).find(s => s.to > along && s.from - along <= withinM) || null;
}
