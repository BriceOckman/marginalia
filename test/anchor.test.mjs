import test from 'node:test';
import assert from 'node:assert/strict';

import { findQuote, normalizeWhitespace, CONTEXT_LENGTH } from '../src/anchor/text.js';

const PASSAGE =
  'The mind is not a vessel to be filled but a fire to be kindled. ' +
  'Reading without reflection is mere consumption. ' +
  'The mind is not a vessel to be filled, said the second author, quoting the first. ' +
  'Everything else follows from that distinction.';

function selectorFor(text, exact, occurrence = 0) {
  let index = -1;
  for (let i = 0; i <= occurrence; i += 1) index = text.indexOf(exact, index + 1);
  return {
    exact,
    start: index,
    prefix: text.slice(Math.max(0, index - CONTEXT_LENGTH), index),
    suffix: text.slice(index + exact.length, index + exact.length + CONTEXT_LENGTH),
  };
}

test('an unchanged document resolves at the stored offset', () => {
  const selector = selectorFor(PASSAGE, 'fire to be kindled');
  const hit = findQuote(PASSAGE, selector);
  assert.equal(hit.confidence, 'exact');
  assert.equal(PASSAGE.slice(hit.start, hit.end), 'fire to be kindled');
});

test('context disambiguates repeated text when offsets shift', () => {
  const exact = 'The mind is not a vessel to be filled';
  const second = selectorFor(PASSAGE, exact, 1);

  // Simulate an edit upstream that pushes everything later in the document.
  const shifted = `A new opening sentence was added here. ${PASSAGE}`;
  const hit = findQuote(shifted, second);

  assert.equal(shifted.slice(hit.start, hit.end), exact);
  // It must find the SECOND occurrence, not the first, because the suffix matches.
  assert.equal(hit.start, shifted.indexOf(exact, shifted.indexOf(exact) + 1));
});

test('the first occurrence is still preferred when its context matches', () => {
  const exact = 'The mind is not a vessel to be filled';
  const first = selectorFor(PASSAGE, exact, 0);
  const shifted = `Prelude. ${PASSAGE}`;
  const hit = findQuote(shifted, first);
  assert.equal(hit.start, shifted.indexOf(exact));
});

test('re-flowed whitespace still resolves, flagged as fuzzy', () => {
  const selector = selectorFor(PASSAGE, 'Reading without reflection');
  const reflowed = PASSAGE.replace('Reading without reflection', 'Reading   without\n  reflection');
  const hit = findQuote(reflowed, selector);
  assert.equal(hit.confidence, 'fuzzy');
  assert.equal(normalizeWhitespace(reflowed.slice(hit.start, hit.end)), 'Reading without reflection');
});

test('deleted text resolves to nothing rather than to the wrong place', () => {
  const selector = selectorFor(PASSAGE, 'Everything else follows');
  const without = PASSAGE.replace('Everything else follows from that distinction.', '');
  assert.equal(findQuote(without, selector), null);
});

test('a missing or empty selector is rejected', () => {
  assert.equal(findQuote(PASSAGE, null), null);
  assert.equal(findQuote(PASSAGE, { exact: '' }), null);
});
