import test from 'node:test';
import assert from 'node:assert/strict';

import { highlightMatches, filterHighlights } from '../src/highlightsearch.js';
import { tokenize, cardMatches } from '../src/cardsearch.js';

const entry = (overrides = {}) => ({
  annotation: {},
  reading: {},
  passage: 'The social contract binds the governed and the government.',
  note: '',
  readingName: 'Locke, Second Treatise',
  ...overrides,
});

/* ---------------- highlightMatches ---------------- */

test('a word in the passage matches, case-insensitively', () => {
  assert.ok(highlightMatches(entry(), tokenize('SOCIAL')));
  assert.ok(!highlightMatches(entry(), tokenize('leviathan')));
});

test('every word must appear, but each can live in a different field', () => {
  // "contract" is in the passage, "locke" only in the reading name.
  assert.ok(highlightMatches(entry(), tokenize('contract locke')));
  // The note alone carries "consent".
  assert.ok(highlightMatches(entry({ note: 'consent of the governed' }), tokenize('contract consent')));
  assert.ok(!highlightMatches(entry(), tokenize('contract hobbes')));
});

test('accents are folded like the cards search', () => {
  assert.ok(highlightMatches(entry({ passage: 'naïve realism' }), tokenize('naive')));
});

test('an empty token list matches everything', () => {
  assert.ok(highlightMatches(entry(), tokenize('   ')));
});

test('missing fields do not throw', () => {
  assert.ok(highlightMatches({ passage: null, note: undefined, readingName: '' }, tokenize('x')) === false);
  assert.ok(highlightMatches({ passage: 'x' }, tokenize('x')));
});

/* ---------------- filterHighlights ---------------- */

test('filterHighlights returns the same shape as filterCards', () => {
  const all = [entry(), entry({ passage: 'unrelated passage' }), entry({ note: 'a note about consent' })];
  const idle = filterHighlights(all, '');
  assert.deepEqual(idle, { highlights: all, tokens: [], total: 3, active: false });

  const found = filterHighlights(all, 'consent');
  assert.equal(found.total, 3);
  assert.equal(found.active, true);
  assert.deepEqual(found.tokens, ['consent']);
  assert.equal(found.highlights.length, 1);
});

test('filterHighlights keeps folder order instead of re-ranking', () => {
  const first = entry({ passage: 'consent appears deep in this long passage about many things' });
  const second = entry({ passage: 'consent' });
  const { highlights } = filterHighlights([first, second], 'consent');
  assert.deepEqual(highlights, [first, second]);
});

test('filterHighlights tolerates a missing list', () => {
  assert.deepEqual(filterHighlights(null, 'x'), { highlights: [], tokens: ['x'], total: 0, active: true });
});

/* ---------------- same searching as the notecard search ---------------- */

const asCard = (hl) => ({ front: hl.passage, back: hl.note, readingName: hl.readingName });

const parityEntries = [
  entry(),
  entry({ passage: 'naïve realism and the social contract', note: 'Rousseau, not Locke' }),
  entry({ passage: 'unrelated passage', note: '', readingName: 'Hobbes, Leviathan' }),
  entry({ passage: null, note: undefined, readingName: '' }),
  entry({ passage: 'CONSENT of the governed', note: 'my own gloss', readingName: 'second treatise' }),
];

const parityQueries = [
  '',
  '   ',
  'consent',
  'SOCIAL contract',
  'naive realism',
  'locke rousseau',
  'hobbes leviathan',
  'nothing matches this',
  'consent consent', // repeated word
  'the', // short word
];

test('highlightMatches agrees with cardMatches on equivalent entries', () => {
  for (const hl of parityEntries) {
    for (const query of parityQueries) {
      const tokens = tokenize(query);
      assert.equal(
        highlightMatches(hl, tokens),
        cardMatches(asCard(hl), tokens),
        `diverged for query ${JSON.stringify(query)} on ${JSON.stringify(hl.passage)}`
      );
    }
  }
});

test('the folder search inherits the card search’s case and accent folding', () => {
  const hl = entry({ passage: 'naïve Café SOCIETY' });
  for (const query of ['NAIVE', 'café', 'society', 'naïve café society']) {
    assert.ok(highlightMatches(hl, tokenize(query)), query);
  }
  assert.ok(!highlightMatches(hl, tokenize('naivee')));
});

test('every query word must appear, across passage, note, or reading name', () => {
  const hl = entry({ passage: 'the social contract', note: 'consent of the governed' });
  assert.ok(highlightMatches(hl, tokenize('contract consent locke')));
  assert.ok(!highlightMatches(hl, tokenize('contract consent hobbes')));
});
