import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clampCards,
  resolveCards,
  isOverridden,
  labelForCards,
  describeCards,
  CARD_CHOICES,
  DEFAULT_CARDS,
  MAX_CARDS,
} from '../src/cardcount.js';

test('the picker offers every count from none to ten', () => {
  assert.equal(CARD_CHOICES.length, 11);
  assert.equal(CARD_CHOICES[0], 0);
  assert.equal(CARD_CHOICES.at(-1), MAX_CARDS);
});

test('clampCards keeps a number in range and rejects what is not one', () => {
  assert.equal(clampCards(4), 4);
  assert.equal(clampCards('7'), 7);
  assert.equal(clampCards(2.6), 3, 'rounded, not truncated');
  assert.equal(clampCards(-5), 0);
  assert.equal(clampCards(99), MAX_CARDS);
  assert.equal(clampCards(0), 0, 'zero is a real choice, not "unset"');
  for (const nothing of [null, undefined, '', 'lots', NaN, {}]) {
    assert.equal(clampCards(nothing), null, String(nothing));
  }
});

test('a reading’s own count wins; otherwise the Settings default; otherwise three', () => {
  assert.equal(resolveCards({ override: 8, fallback: 3 }), 8);
  assert.equal(resolveCards({ override: null, fallback: 5 }), 5);
  assert.equal(resolveCards({ override: 0, fallback: 5 }), 0, 'zero overrides, it is not "unset"');
  assert.equal(resolveCards({}), DEFAULT_CARDS);
  assert.equal(resolveCards({ override: 'junk', fallback: 'junk' }), DEFAULT_CARDS);
  assert.equal(resolveCards({ override: 40, fallback: 3 }), MAX_CARDS, 'a stored value out of range is clamped');
});

test('a reading counts as overridden only when it differs from the default', () => {
  assert.equal(isOverridden({ override: 8, fallback: 3 }), true);
  assert.equal(isOverridden({ override: 3, fallback: 3 }), false, 'same number as the default is not an override');
  assert.equal(isOverridden({ override: null, fallback: 3 }), false);
  assert.equal(isOverridden({ override: 0, fallback: 3 }), true);
});

test('the labels and the hint read as sentences, and say whose setting is in force', () => {
  assert.equal(labelForCards(0), 'No cards');
  assert.equal(labelForCards(1), '1 card');
  assert.equal(labelForCards(5), '5 cards');

  assert.match(describeCards({ override: null, fallback: 3 }), /At most 3 question cards per page/);
  assert.match(describeCards({ override: null, fallback: 3 }), /the default for every reading/);
  assert.match(describeCards({ override: 6, fallback: 3 }), /At most 6 question cards/);
  assert.match(describeCards({ override: 6, fallback: 3 }), /this reading only/);
  assert.match(describeCards({ override: 1, fallback: 3 }), /1 question card per page/);
  assert.match(describeCards({ override: 0, fallback: 3 }), /No question cards — key claims are still highlighted/);
});
