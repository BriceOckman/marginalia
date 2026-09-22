import test from 'node:test';
import assert from 'node:assert/strict';

import { highlightMatches, rankHighlight, filterHighlights } from '../src/highlightsearch.js';
import { tokenize, cardMatches, matchRank, filterCards, markSegments } from '../src/cardsearch.js';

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

test('filterHighlights ranks exactly like filterCards', () => {
  // Best answer first: the passage the query names, then passages carrying
  // every word, then note/reading-name-only matches — the card order.
  const named = entry({ passage: 'consent' });
  const carrying = entry({ passage: 'consent appears deep in this long passage about many things' });
  const elsewhere = entry({ passage: 'unrelated words here', note: 'a note about consent' });
  const { highlights } = filterHighlights([elsewhere, carrying, named], 'consent');
  assert.deepEqual(highlights, [named, carrying, elsewhere]);
});

test('equal ranks keep arrival order, like the cards', () => {
  const first = entry({ passage: 'consent and taxes' });
  const second = entry({ passage: 'consent and trade' });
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

/* ---------------- rank parity with the notecard search ---------------- */

test('rankHighlight agrees with matchRank on equivalent entries', () => {
  for (const hl of parityEntries) {
    for (const query of parityQueries) {
      const tokens = tokenize(query);
      assert.equal(
        rankHighlight(hl, tokens, query),
        matchRank(asCard(hl), tokens, query),
        `rank diverged for query ${JSON.stringify(query)} on ${JSON.stringify(hl.passage)}`
      );
    }
  }
});

test('filterHighlights orders exactly like filterCards on equivalent lists', () => {
  for (const query of parityQueries) {
    const cards = parityEntries.map(asCard);
    const expected = filterCards(cards, query).cards;
    const { highlights } = filterHighlights(parityEntries, query);
    assert.deepEqual(
      highlights.map((hl) => hl.passage),
      expected.map((card) => card.front),
      `order diverged for query ${JSON.stringify(query)}`
    );
  }
});

test('ranking puts the named passage first, like the cards', () => {
  const named = entry({ passage: 'social contract' });
  const carrying = entry({ passage: 'a long passage about the social contract and other things' });
  const noted = entry({ passage: 'something else entirely', note: 'the social contract' });
  const { highlights } = filterHighlights([noted, carrying, named], 'social contract');
  assert.deepEqual(highlights, [named, carrying, noted]);
  // The equivalent cards come out in the same order.
  const { cards } = filterCards([noted, carrying, named].map(asCard), 'social contract');
  assert.deepEqual(cards.map((c) => c.front), ['social contract', carrying.passage, noted.passage]);
});

/* ---------------- mark parity with the notecard search ---------------- */

test('markSegments marks highlight text exactly like card text', () => {
  for (const hl of parityEntries) {
    for (const query of parityQueries) {
      const tokens = tokenize(query);
      assert.deepEqual(
        markSegments(hl.passage ?? '', tokens),
        markSegments(asCard(hl).front ?? '', tokens),
        `passage marks diverged for query ${JSON.stringify(query)}`
      );
      assert.deepEqual(
        markSegments(hl.note ?? '', tokens),
        markSegments(asCard(hl).back ?? '', tokens),
        `note marks diverged for query ${JSON.stringify(query)}`
      );
    }
  }
});

test('matched words are found as segments for highlighting', () => {
  const segments = markSegments('The social contract binds all', tokenize('social contract'));
  const hits = segments.filter((s) => s.hit).map((s) => s.text);
  assert.deepEqual(hits, ['social', 'contract']);
  assert.ok(segments.some((s) => !s.hit && s.text.length > 0));
});
