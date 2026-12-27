// Saved places can carry the driver's own notes (gate code, dock hours, check-in) and a truck-entrance pin.
// A trip to a saved place with an entrance pin is routed to the entrance, not to the address's front door.
export const samePlace = (a, b) => Math.abs(a.lat - b.lat) < 2e-4 && Math.abs(a.lng - b.lng) < 2e-4;

/** The saved place a stop refers to (same spot, or the exact saved name), if any */
export function placeFor(stop, places) {
  return places.find(p => samePlace(p, stop)) || places.find(p => p.label && stop.label && p.label.trim().toLowerCase() === stop.label.trim().toLowerCase()) || null;
}

/** A stop with its saved place's note and truck entrance applied */
export function withPlace(stop, places) {
  const p = placeFor(stop, places);
  if (!p) return stop;
  const out = { ...stop, place: { lat: p.lat, lng: p.lng, label: p.label } };
  if (/^\s*-?\d+(\.\d+)?\s*,\s*-?\d/.test(stop.label || '') && p.label) out.label = p.label;   // typed coordinates: use the saved name
  if (p.note?.trim()) out.note = p.note.trim();
  if (p.entrance) Object.assign(out, { lat: p.entrance.lat, lng: p.entrance.lng, entrance: true });
  return out;
}

/** Update one saved place (matched by spot) and return the new list */
export function updatePlace(places, which, change) {
  return places.map(p => samePlace(p, which) ? { ...p, ...change } : p);
}
