import test from 'node:test';
import assert from 'node:assert/strict';
import { placeFor, withPlace, updatePlace } from '../js/places.js';

const depot = { label: 'Acme DC, Edison', lat: 40.5200, lng: -74.3800, note: 'Gate 3 after 6 PM. Check in at the guard shack.', entrance: { lat: 40.5231, lng: -74.3755 } };
const home = { label: 'Home', lat: 40.4, lng: -74.4 };

test('a stop is matched to its saved place by spot or by exact name', () => {
  assert.equal(placeFor({ lat: 40.52001, lng: -74.38001, label: 'x' }, [home, depot]), depot);
  assert.equal(placeFor({ lat: 0, lng: 0, label: 'acme dc, edison ' }, [home, depot]), depot);
  assert.equal(placeFor({ lat: 41, lng: -75, label: 'Somewhere' }, [home, depot]), null);
});

test('a saved truck entrance becomes the point the route goes to, and the note comes along', () => {
  const s = withPlace({ lat: 40.52, lng: -74.38, label: 'Acme DC, Edison' }, [depot]);
  assert.deepEqual([s.lat, s.lng, s.entrance], [40.5231, -74.3755, true]);
  assert.equal(s.note, depot.note);
  assert.equal(s.label, 'Acme DC, Edison');
  assert.equal(withPlace({ lat: 40.52, lng: -74.38, label: '40.52, -74.38' }, [depot]).label, 'Acme DC, Edison', 'typed coordinates show the saved name');
  const plain = withPlace({ lat: 40.4, lng: -74.4, label: 'Home' }, [home]);
  assert.equal(plain.entrance, undefined); assert.equal(plain.note, undefined);
});

test('editing a place changes only that place', () => {
  const out = updatePlace([home, depot], { lat: 40.4, lng: -74.4 }, { note: 'Park on the street' });
  assert.equal(out[0].note, 'Park on the street'); assert.equal(out[1], depot);
});
