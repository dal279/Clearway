import test from 'node:test';
import assert from 'node:assert/strict';
import { detourPoints, avoidsAll, doublesBack, insertVia } from '../js/reroute.js';
import { prepRoute } from '../js/geo.js';
import { classify } from '../js/restrictions.js';

const line = (pts, n = 100) => {
  const out = [];
  for (let k = 0; k < pts.length - 1; k++) for (let i = 0; i < n; i++) { const t = i / n; out.push([pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t]); }
  out.push(pts.at(-1));
  return prepRoute({ coords: out, duration: 3600, steps: [] });
};
const east = line([[40, -75], [40, -74]]);                  // a road running due east

test('detour points sit on both sides of a blocked spot, across the road, closest first', () => {
  const pts = detourPoints(east, { lat: 40, lng: -74.5 });
  assert.equal(pts.length, 6);
  assert.ok(Math.abs(pts[0].via[0] - 40) > 0.012 && Math.abs(pts[0].via[0] - 40) < 0.015, 'about 1.5 km north or south');
  assert.ok(Math.abs(pts[0].via[1] - -74.5) < 0.001, 'straight across the road, not along it');
  assert.ok(Math.sign(pts[0].via[0] - 40) === -Math.sign(pts[1].via[0] - 40), 'one on each side');
  assert.ok(pts[4].d > pts[2].d && pts[2].d > pts[0].d);
});

test('a route counts as clear only if it stays away from every blocked spot', () => {
  const bent = line([[40, -75], [40.1, -74.5], [40, -74]]);
  assert.equal(avoidsAll(east, [[40, -74.5]]), false);
  assert.equal(avoidsAll(bent, [[40, -74.5]]), true);
  assert.equal(avoidsAll(bent, [[40, -74.5], [40, -74.0001]]), false, 'the shared end is still on it');
});

test('a side trip out to the through-point and back the same way is not a detour', () => {
  const spur = line([[40, -75], [40, -74.5], [40.05, -74.5], [40, -74.5], [40, -74]]);
  assert.equal(doublesBack(spur, [40.05, -74.5]), true);
  assert.equal(doublesBack(line([[40, -75], [40.05, -74.5], [40, -74]]), [40.05, -74.5]), false);
});

test('a through-point goes between the stops it falls between', () => {
  assert.equal(insertVia([0, 50, 100], 20), 1);
  assert.equal(insertVia([0, 50, 100], 70), 2);
  assert.equal(insertVia([0, 100], 99), 1);
});

test('a "local deliveries only" road is off limits unless one of the stops is on it', () => {
  const sp = { heightM: 4.1, bufferM: 0.08 };
  const ban = () => ({ type: 'ban', raw: 'destination', along: 10000 });
  assert.equal(classify([ban()], sp)[0].level, 'strike');
  assert.equal(classify([ban()], sp, { stopAlongs: [0, 50000] })[0].level, 'strike');
  assert.equal(classify([ban()], sp, { stopAlongs: [0, 11000, 50000] })[0].level, 'tight', 'delivering to a stop 1 km from it is allowed');
  assert.equal(classify([{ type: 'ban', raw: 'no', along: 10000 }], sp, { stopAlongs: [10000] })[0].level, 'strike', 'a full ban blocks even at a stop');
});
