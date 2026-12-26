/* Route geometry: distances, simplification, a spatial index and snapping points onto the route. Pure, no DOM. */

/** Great-circle distance in meters between [lat, lng] points */
export function hav(a, b) {
  const R = 6371008.8, r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/** Douglas–Peucker simplification with a tolerance in meters */
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  // a loop that ends where it started (a round trip) would collapse to two points: split it at its farthest point
  if (hav(pts[0], pts[pts.length - 1]) < tol) {
    let far = 0, fd = -1;
    for (let i = 1; i < pts.length - 1; i++) { const d = hav(pts[0], pts[i]); if (d > fd) { fd = d; far = i; } }
    if (fd > tol) return [...simplify(pts.slice(0, far + 1), tol).slice(0, -1), ...simplify(pts.slice(far), tol)];
  }
  const P = pts.map(([la, ln]) => [ln * 111320 * Math.cos(la * Math.PI / 180), la * 110540]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop(); let md = 0, mi = -1;
    const [ax, ay] = P[s], [bx, by] = P[e], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9;
    for (let i = s + 1; i < e; i++) { const d = Math.abs((P[i][0] - ax) * dy - (P[i][1] - ay) * dx) / L; if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/* Spatial index: which route segments touch each ~1 km grid cell (makes long routes fast) */
export const CELL = 0.01;
export function indexRoute(route) {
  const grid = new Map(), C = route.coords;
  for (let i = 0; i < C.length - 1; i++) {
    const a = C[i], b = C[i + 1];
    const la0 = Math.floor(Math.min(a[0], b[0]) / CELL), la1 = Math.floor(Math.max(a[0], b[0]) / CELL);
    const ln0 = Math.floor(Math.min(a[1], b[1]) / CELL), ln1 = Math.floor(Math.max(a[1], b[1]) / CELL);
    for (let x = la0; x <= la1; x++) for (let y = ln0; y <= ln1; y++) {
      const k = x + ':' + y; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(i);
    }
  }
  route.grid = grid;
}

/** Nearest point on the route to [lat, lng]: distance (m), distance along the route, route direction there.
 *  Uses the 3×3 cells around the point; falls back to a full scan for points far off the route. */
export function snap(route, [lat, lng]) {
  if (route.grid) {
    const x = Math.floor(lat / CELL), y = Math.floor(lng / CELL), seen = new Set();
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const s of route.grid.get((x + i) + ':' + (y + j)) || []) seen.add(s);
    if (seen.size) return snapSegs(route, lat, lng, seen);
  }
  return snapSegs(route, lat, lng, null);
}
export function snapSegs(route, lat, lng, segs) {
  const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540, C = route.coords;
  let best = { d: Infinity, along: 0, dx: 1, dy: 0 };
  for (const i of segs || C.keys()) {
    if (i >= C.length - 1) continue;
    const ax = (C[i][1] - lng) * kx, ay = (C[i][0] - lat) * ky, bx = (C[i + 1][1] - lng) * kx, by = (C[i + 1][0] - lat) * ky;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let t = L2 ? -(ax * dx + ay * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, dx, dy, along: route.cum[i] + t * (route.cum[i + 1] - route.cum[i]) };
  }
  return best;
}

/** [lat, lng] at a distance along the route */
export function pointAt(route, along) {
  const c = route.cum; let lo = 0, hi = c.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= along) lo = m; else hi = m; }
  const t = Math.min(1, Math.max(0, (along - c[lo]) / ((c[hi] - c[lo]) || 1))), a = route.coords[lo], b = route.coords[hi];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Closed [lng, lat] ring of a square `half` meters from p in each direction (GeoJSON order) */
export function square([lat, lng], half) {
  const dLat = half / 110540, dLng = half / (111320 * Math.cos(lat * Math.PI / 180));
  return [[lng - dLng, lat - dLat], [lng + dLng, lat - dLat], [lng + dLng, lat + dLat], [lng - dLng, lat + dLat], [lng - dLng, lat - dLat]];
}

/** [south, west, north, east] of the route, padded by `pad` degrees */
export function routeBounds(route, pad = 0) {
  let s = 90, w = 180, n = -90, e = -180;
  for (const [la, ln] of route.coords) { if (la < s) s = la; if (la > n) n = la; if (ln < w) w = ln; if (ln > e) e = ln; }
  return [s - pad, w - pad, n + pad, e + pad];
}

/** Grid cells (~1 km) the route passes through, for a fast "near the route?" prefilter of point data */
export function routeCells(route) {
  const cells = new Set(), add = (la, ln) => { const a = Math.floor(la * 100), b = Math.floor(ln * 100); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) cells.add((a + i) + ':' + (b + j)); };
  const C = route.coords;
  for (let i = 0; i < C.length - 1; i++) {
    const a = C[i], b = C[i + 1], n = Math.ceil((route.cum[i + 1] - route.cum[i]) / 300) || 1;
    for (let k = 0; k < n; k++) add(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n);
  }
  const last = C[C.length - 1]; add(last[0], last[1]);
  return cells;
}
export const cellOf = (lat, lng) => Math.floor(lat * 100) + ':' + Math.floor(lng * 100);

/** Adds cumulative distances, the spatial index and step positions to a route from any engine */
export function prepRoute(r) {
  r.cum = [0]; for (let i = 1; i < r.coords.length; i++) r.cum.push(r.cum[i - 1] + hav(r.coords[i - 1], r.coords[i]));
  r.distance = r.cum[r.cum.length - 1];
  indexRoute(r);
  for (const s of r.steps) {
    if (s.idx != null) { s.idx = Math.min(s.idx, r.coords.length - 1); s.loc = r.coords[s.idx]; s.along = r.cum[s.idx]; }
    else s.along = snap(r, s.loc).along;
  }
  return r;
}
