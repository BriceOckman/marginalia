import test from 'node:test';
import assert from 'node:assert/strict';

import { findPhrase, findQuote, normalizeWhitespace, CONTEXT_LENGTH } from '../src/anchor/text.js';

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

/* ------------------------------------------------------------------ */
/* findPhrase                                                           */
/* ------------------------------------------------------------------ */

test('findPhrase matches a verbatim phrase with flexible whitespace', () => {
  const hit = findPhrase('Reading   without\nreflection', 'Reading without reflection');
  assert.ok(hit);
  assert.equal('Reading   without\nreflection'.slice(hit.start, hit.end), 'Reading   without\nreflection');
});

test('findPhrase pins matches to word boundaries', () => {
  assert.equal(findPhrase('the Workload is heavy', 'load'), null);
  assert.ok(findPhrase('the load is heavy', 'LOAD'));
});

test('findPhrase resolves a quote whose trailing clause was trimmed', () => {
  const passage = 'The mitochondria is the powerhouse of the cell, generating adenosine triphosphate';
  const text = `Intro. ${passage} through oxidative phosphorylation. Outro.`;
  const quote = `${passage} and then the model invented this trailing clause which appears nowhere`;
  const hit = findPhrase(text, quote);
  assert.ok(hit);
  assert.equal(text.slice(hit.start, hit.end), passage);
});

test('findPhrase returns null quickly for a long quote absent from a long document', () => {
  const para =
    'The mitochondria is the powerhouse of the cell, generating adenosine ' +
    'triphosphate through oxidative phosphorylation in the inner membrane. ';
  const text = para.repeat(4000); // ~550KB, a long-document worst case
  const quote = (
    'Photosynthesis converts light energy into chemical energy within the ' +
    'chloroplasts of plant cells using chlorophyll pigments. '
  ).repeat(8).trim();
  assert.ok(quote.split(/\s+/).length > 100);
  const started = Date.now();
  const hit = findPhrase(text, quote);
  const elapsed = Date.now() - started;
  assert.equal(hit, null);
  assert.ok(elapsed < 3000, `took ${elapsed}ms — must not freeze the app`);
});

test('findPhrase rejects an empty phrase', () => {
  assert.equal(findPhrase('some text', '   '), null);
  assert.equal(findPhrase('some text', null), null);
});
