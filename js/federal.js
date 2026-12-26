/* Federal bridge records (National Bridge Inventory + FRA rail bridges) built by tools/build_clearances.py
   into data/clearances/. Loading needs fetch; judging and labels are pure. */
import { esc, ftIn, tons } from './units.js';
import { snap, routeBounds, routeCells, cellOf } from './geo.js';

export const FED_KIND = { U: 'Low structure over the road', O: 'Overhead limit on the bridge deck', W: 'Narrow bridge deck',
  R: 'Railroad bridge over the road', P: 'Bridge posted for weight', K: 'Closed bridge' };
export const CONCERN = { strike: 'Too low for your truck', tight: 'Inside your safety buffer', unknown: 'Height not recorded',
  narrow: 'Too narrow for your width', closed: 'Closed to traffic', overweight: 'Rated below your weight',
  posted: 'Weight limit posted, check the sign', restricted: 'Posted speed or lane restriction' };
export const SEVERE = new Set(['strike', 'closed', 'overweight']);
const POSTING = { P: 'Posted for load', B: 'Posting recommended (signs may not be up yet)', R: 'Posted for another restriction (speed, lanes)', K: 'Closed to all traffic' };
const ITEM70 = { 5: 'at or above legal loads', 4: 'up to 10% below legal loads', 3: '10–20% below legal loads', 2: '20–30% below legal loads', 1: '30–40% below legal loads', 0: 'over 40% below legal loads' };
export const fedCategory = k => k === 'P' || k === 'K' ? 'weight' : k === 'W' ? 'width' : 'height';

/** A loader for one folder of per-state files (index.json + XX.json). Shared by federal and OSM data. */
export function stateData(base) {
  const files = new Map(); let index;
  async function getIndex() {
    if (index !== undefined) return index;
    try { const r = await fetch(base + 'index.json'); index = r.ok ? await r.json() : null; } catch { index = null; }
    return index;
  }
  async function rows([s, w, n, e]) {
    const idx = await getIndex(); if (!idx) return [];
    const out = [];
    for (const [st, info] of Object.entries(idx.states)) {
      const [bs, bw, bn, be] = info.bbox;
      if (bs > n || bn < s || bw > e || be < w) continue;
      if (!files.has(st)) files.set(st, fetch(base + info.file).then(r => r.json())
        .then(j => j.rows.map(r => Object.fromEntries(j.cols.map((c, i) => [c, r[i]])))).catch(() => []));
      for (const r of await files.get(st)) if (r.lat >= s && r.lat <= n && r.lng >= w && r.lng <= e) out.push(r);
    }
    return out;
  }
  return { getIndex, rows, get index() { return index; } };
}
export const fedData = stateData('data/clearances/');

/** Why a federal record matters for this truck (or null if it doesn't) */
export function fedConcern(r, spec) {
  if (r.k === 'K') return 'closed';
  if (r.k === 'P') {
    if (r.ps === 'R') return 'restricted';
    const t = spec.grossKg / 1000;                    // metric tons, like the NBI
    if (r.wt != null) return t > r.wt ? 'overweight' : null;
    return r.or != null && t > r.or ? 'overweight' : 'posted';
  }
  if (r.k === 'R') return 'unknown';
  if (r.v != null && r.v < spec.heightM) return 'strike';
  if (r.v != null && r.v < spec.heightM + spec.bufferM) return 'tight';
  if (r.h && r.h < spec.widthM + 0.6) return 'narrow';
  return null;
}
export function fedLabel(r) {
  if (r.k === 'K') return 'CLOSED';
  if (r.k === 'P') return r.wt != null ? tons(r.wt * 1000) : 'WT LIMIT';
  if (r.k === 'R') return 'RR ?';
  return r.v == null ? '↔ ' + ftIn(r.h) : ftIn(r.v);
}
export const fedSignCls = r => 's-fed' + (r.k === 'P' ? ' t-weight' : r.k === 'K' ? ' t-ban' : '');
export function fedPopup(r) {
  const p = [`<b>${esc(FED_KIND[r.k])}</b>`];
  if (r.k === 'R') p.push('Height is not in federal data. Check posted signs.');
  if (r.ps) p.push(esc(POSTING[r.ps] || r.ps));
  if (r.wt != null) p.push(`Posted limit: ${esc(tons(r.wt * 1000))}`);
  if (r.or != null) p.push(`Rated capacity about ${esc(tons(r.or * 1000))} (engineering rating, not the posted sign)`);
  if (r.pb != null && ITEM70[r.pb]) p.push(`Capacity is ${esc(ITEM70[r.pb])}`);
  if (r.v != null) p.push(`Vertical clearance: ${esc(ftIn(r.v))}`);
  if (r.h) p.push(`${r.k === 'U' ? 'Horizontal opening' : 'Roadway width'}: ${esc(ftIn(r.h))}`);
  if (r.lr || r.ll) p.push(`Lane edge to supports: right ${r.lr ? esc(ftIn(r.lr)) : '—'}, left ${r.ll ? esc(ftIn(r.ll)) : '—'}`);
  if (r.over) p.push(`${r.k === 'R' ? 'Railroad' : 'Carries'}: ${esc(r.over)}`);
  if (r.under) p.push(`${r.k === 'R' || r.k === 'U' ? 'Road beneath' : 'Crosses'}: ${esc(r.under)}`);
  if (r.yr) p.push(`Built ${esc(r.yr)}`);
  p.push(`<small>${r.k === 'R' ? 'FRA railroad bridges' : 'National Bridge Inventory'} · ${esc(r.id)}</small>`);
  return p.join('<br>');
}

/** Federal records within 40 m of the route that matter for this truck, skipping spots OSM/HERE already flag */
export function fedNearRoute(route, rows, hazards, spec) {
  const cells = routeCells(route), out = [];
  const cat = { height: 'height', weight: 'weight', axle: 'weight', ban: 'ban', restrict: 'restrict' };
  for (const r of rows) {
    const c = fedConcern(r, spec); if (!c) continue;
    if (!cells.has(cellOf(r.lat, r.lng))) continue;
    const s = snap(route, [r.lat, r.lng]); if (s.d > 40) continue;
    if (hazards.some(h => cat[h.type] === fedCategory(r.k) && Math.abs(h.along - s.along) < 80)) continue;
    out.push({ ...r, concern: c, along: s.along });
  }
  return out.sort((a, b) => a.along - b.along);
}
export async function fedAlongRoute(route, hazards, spec) {
  return fedNearRoute(route, await fedData.rows(routeBounds(route, 0.01)), hazards, spec);
}
