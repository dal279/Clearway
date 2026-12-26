import test from 'node:test';
import assert from 'node:assert/strict';
import { tollFree, tollLabel, dedupe, rankChoices, tagChoices, tollText, money } from '../js/choices.js';
import { hereTolls } from '../js/services.js';

const R = (name, mins, mi, tolls, extra = {}) => ({ name, duration: mins * 60, distance: mi * 1609.344, engine: 'here', tolls, ...extra });
const T = (cost, count = cost ? 1 : 0, violated = false) => ({ cost, count, violated });
const E = (route, block = []) => ({ route, block, hazards: block });
const blocked = [{ type: 'height', level: 'strike' }];

test('reading HERE toll prices: section totals, else the cheapest fare per toll', () => {
  assert.deepEqual(hereTolls({ sections: [{ summary: { tolls: { total: { value: 12.4 } } }, tolls: [{}] }, { summary: { tolls: { total: { value: 3.1 } } }, tolls: [{}] }] }), { cost: 15.5, count: 2, violated: false });
  const fares = { tolls: [{ fares: [{ price: { value: 9.5 } }, { price: { value: 7.25 } }] }, { fares: [{ convertedPrice: { value: 2 }, price: { value: 1.8 } }] }] };
  assert.deepEqual(hereTolls({ sections: [fares] }), { cost: 9.25, count: 2, violated: false });
  assert.deepEqual(hereTolls({ sections: [{ tolls: [{ fares: [] }] }] }), { cost: null, count: 1, violated: false });
  assert.equal(hereTolls({ sections: [{ notices: [{ code: 'violatedAvoidTollRoad' }], tolls: [] }] }).violated, true);
  assert.deepEqual(hereTolls({ sections: [{}] }), { cost: 0, count: 0, violated: false });
});

test('toll labels and money', () => {
  assert.equal(tollFree(R('a', 1, 1, T(0))), true);
  assert.equal(tollFree(R('a', 1, 1, T(0, 0, true))), false);          // HERE says it couldn't avoid them
  assert.equal(tollFree(R('a', 1, 1, null, { engine: 'osrm' })), null);
  assert.equal(tollLabel(R('a', 1, 1, T(12.4))), '$12.40 tolls');
  assert.equal(tollLabel(R('a', 1, 1, T(0))), 'No tolls');
  assert.equal(money(1234.5), '$1,235');
});

test('near-identical routes are shown once', () => {
  const a = R('a', 60, 50, T(0)), b = R('b', 60.3, 50.2, T(0)), c = R('c', 75, 58, T(0));
  assert.deepEqual(dedupe([a, b, c]).map(r => r.name), ['a', 'c']);
});

test('avoid tolls: toll-free first; if none, the cheapest tolls; blocked routes always last', () => {
  const fastPricey = E(R('fast', 60, 50, T(31.2))), cheap = E(R('cheap', 75, 55, T(12.4))), free = E(R('free', 90, 60, T(0)));
  const freeBlocked = E(R('freeBlocked', 70, 52, T(0)), blocked);
  assert.deepEqual(rankChoices([fastPricey, cheap, free, freeBlocked], { avoidTolls: true }).map(e => e.route.name), ['free', 'cheap', 'fast', 'freeBlocked']);
  assert.deepEqual(rankChoices([fastPricey, cheap], { avoidTolls: true }).map(e => e.route.name), ['cheap', 'fast']);
  assert.deepEqual(rankChoices([cheap, fastPricey, free], { avoidTolls: false }).map(e => e.route.name), ['fast', 'cheap', 'free']);
  // a route the truck can't drive is never preferred, even if it's toll-free and fast
  assert.equal(rankChoices([freeBlocked, cheap], { avoidTolls: true })[0].route.name, 'cheap');
});

test('choices get Google-style tags', () => {
  const fast = E(R('fast', 60, 50, T(31.2))), free = E(R('free', 90, 60, T(0))), x = E(R('x', 80, 52, T(0)), blocked);
  const tags = tagChoices([fast, free, x]);
  assert.deepEqual(tags.get(fast), ['Fastest']);
  assert.deepEqual(tags.get(free), ['No tolls']);
  assert.deepEqual(tags.get(x), []);
  const a = E(R('a', 60, 50, T(31.2))), b = E(R('b', 70, 51, T(12.4)));
  const t2 = tagChoices([a, b]);
  assert.deepEqual([t2.get(a), t2.get(b)], [['Fastest'], ['Cheapest tolls']]);
});

test('toll messages say what happened', () => {
  const fast = E(R('fast', 60, 50, T(31.2))), cheap = E(R('cheap', 75, 55, T(12.4))), free = E(R('free', 90, 60, T(0)));
  assert.equal(tollText(free, [fast, free], { avoidTolls: true }), 'No tolls on this route.');
  assert.equal(tollText(cheap, [fast, cheap], { avoidTolls: true }),
    "There's no toll-free route your truck can take, so this is the cheapest toll route: about $12.40. The fastest route costs $31.20 and is 15 min quicker.");
  assert.equal(tollText(fast, [fast], { avoidTolls: false }), 'Tolls: about $31.20 (cheapest way to pay, for your axle count).');
  assert.match(tollText(E(R('o', 1, 1, null, { engine: 'osrm' })), [], { avoidTolls: true, engine: 'osrm' }), /need a HERE key/);
});
