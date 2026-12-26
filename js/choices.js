/* Clearway — route choices and tolls, like a car GPS shows them: a few real options, each with time, miles,
   tolls and problems, ordered by what the driver asked for. Pure logic; the page does the routing and drawing. */

/** true: no tolls; false: has tolls; null: the router can't tell (free router, OpenRouteService) */
export function tollFree(r) {
  const t = r.tolls;
  if (!t || t.count == null) return null;
  if (t.violated) return false;
  return t.count === 0 || t.cost === 0;
}

export function money(v) { return v == null ? '' : '$' + (v >= 100 ? Math.round(v).toLocaleString('en-US') : v.toFixed(2)); }

/** Short toll label for a route choice */
export function tollLabel(r) {
  const free = tollFree(r);
  if (free === true) return 'No tolls';
  if (free === null) return r.avoidTolls ? 'Avoiding tolls' : '';
  return r.tolls.cost != null ? `${money(r.tolls.cost)} tolls` : 'Tolls';
}

/** Drop near-duplicates: routers often return the same road twice (same length and time within 1%) */
export function dedupe(routes) {
  const out = [];
  for (const r of routes) {
    if (!out.some(o => Math.abs(o.distance - r.distance) <= 0.01 * o.distance && Math.abs((o.duration || 0) - (r.duration || 0)) <= 0.01 * (o.duration || 1))) out.push(r);
  }
  return out;
}

/**
 * Order evaluated routes ({ route, block, hazards… }) best first.
 * Routes the truck can't pass always come last. With avoidTolls: toll-free first, then the cheapest tolls
 * (unknown prices after known ones), then the quickest. Otherwise the quickest.
 */
export function rankChoices(evals, { avoidTolls = false } = {}) {
  const cost = e => { const f = tollFree(e.route); return f === true ? 0 : e.route.tolls?.cost ?? (f === null ? 0.5 : Infinity); };
  return evals.slice().sort((a, b) =>
    (a.block.length > 0) - (b.block.length > 0) || a.block.length - b.block.length ||
    (avoidTolls ? cost(a) - cost(b) : 0) || (a.route.duration || 0) - (b.route.duration || 0));
}

/** Tags for each choice: Fastest, No tolls, Cheapest tolls, Shortest */
export function tagChoices(choices) {
  const ok = choices.filter(c => !c.block.length);
  const tags = new Map(choices.map(c => [c, []]));
  if (!ok.length) return tags;
  const by = f => ok.reduce((a, b) => f(b) < f(a) ? b : a);
  tags.get(by(c => c.route.duration || 0)).push('Fastest');
  const free = ok.filter(c => tollFree(c.route) === true);
  if (free.length && free.length < ok.length) tags.get(free.reduce((a, b) => a.route.duration <= b.route.duration ? a : b)).push('No tolls');
  const priced = ok.filter(c => tollFree(c.route) === false && c.route.tolls?.cost != null);
  if (!free.length && priced.length > 1) tags.get(priced.reduce((a, b) => a.route.tolls.cost <= b.route.tolls.cost ? a : b)).push('Cheapest tolls');
  const short = by(c => c.route.distance);
  if (!tags.get(short).length && short.route.distance < Math.min(...ok.filter(c => c !== short).map(c => c.route.distance)) - 1609) tags.get(short).push('Shortest');
  return tags;
}

/** One sentence about tolls on the chosen route, given what the driver asked for */
export function tollText(chosen, all, { avoidTolls = false, engine = 'here' } = {}) {
  const r = chosen.route, free = tollFree(r);
  if (engine === 'osrm') return avoidTolls ? "Avoiding tolls and toll prices need a HERE key (or an OpenRouteService key for avoiding). This route may have tolls." : '';
  if (free === true) return avoidTolls ? 'No tolls on this route.' : '';
  if (free === null) return avoidTolls ? 'Avoiding tolls where possible. Toll prices need a HERE key.' : '';
  const price = r.tolls.cost != null ? money(r.tolls.cost) : 'an unknown amount';
  if (!avoidTolls) return `Tolls: about ${price} (cheapest way to pay, for your axle count).`;
  const fastest = all.filter(c => !c.block.length).reduce((a, b) => (b.route.duration || 0) < (a.route.duration || 0) ? b : a, chosen);
  const more = fastest !== chosen && fastest.route.tolls?.cost != null && r.tolls.cost != null && fastest.route.tolls.cost > r.tolls.cost
    ? ` The fastest route costs ${money(fastest.route.tolls.cost)} and is ${Math.max(1, Math.round(((r.duration || 0) - (fastest.route.duration || 0)) / 60))} min quicker.` : '';
  return `There's no toll-free route your truck can take, so this is the cheapest toll route: about ${price}.${more}`;
}
