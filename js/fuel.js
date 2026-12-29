// Fuel plan: where the truck will need diesel, from tank size, miles per gallon, fuel on board and the reserve
// the driver never wants to go below. Plus how much fuel the trip burns and what it costs at the driver's price.
const MI = 1609.344;
export const FUEL_DEFAULTS = { tankGal: 200, mpg: 6.5, fuelPct: 100, reservePct: 25, dieselPrice: 3.75 };

/** { gallons, cost, rangeMi, firstMi, stops: [{ along }] } — each stop is the last point to fill up before the reserve */
export function fuelPlan(distanceM, f = FUEL_DEFAULTS) {
  const tank = Math.max(1, +f.tankGal || FUEL_DEFAULTS.tankGal), mpg = Math.max(1, +f.mpg || FUEL_DEFAULTS.mpg);
  const num = (v, d) => Number.isFinite(+v) && v !== '' && v != null ? +v : d;
  const reserve = Math.min(90, Math.max(0, num(f.reservePct, 0))), now = Math.min(100, Math.max(0, num(f.fuelPct, 100)));
  const fullRangeMi = tank * (100 - reserve) / 100 * mpg;           // a full tank down to the reserve
  const firstMi = Math.max(0, tank * (now - reserve) / 100 * mpg);   // what's on board down to the reserve
  const tripMi = distanceM / MI, stops = [];
  for (let mi = firstMi; mi < tripMi - 1; mi += fullRangeMi) { stops.push({ along: mi * MI }); if (fullRangeMi < 1 || stops.length > 50) break; }
  const gallons = tripMi / mpg;
  return { gallons, cost: gallons * (+f.dieselPrice || 0), rangeMi: fullRangeMi, firstMi, stops };
}

/** Where to look for diesel for a fill-up due at `dueAlong`: the stretch before it (never before where you are now) */
export function fuelWindow(dueAlong, fromAlong = 0, windowM = 150 * MI) {
  const start = Math.max(fromAlong, dueAlong - windowM);
  return { fromAlong: start, aheadM: Math.max(10 * MI, dueAlong - start) };
}
