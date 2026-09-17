import test from 'node:test';
import assert from 'node:assert/strict';

import { findAllPhrases } from '../src/anchor/text.js';
import { buildTermIndex, termOccurrences, isMarkableTerm, termKey, highlightTerm, pickHoverWinner } from '../src/terms.js';
import { filterCards, markSegments, tokenize, newestFirst, matchRank } from '../src/cardsearch.js';

/* ---------------- findAllPhrases ---------------- */

test('findAllPhrases returns every boundary-respecting, case-insensitive hit in order', () => {
  const text = 'Entropy rises. The entropy of a closed system, and its Entropy alone, never falls. Workload.';
  const hits = findAllPhrases(text, 'entropy');
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.map((hit) => text.slice(hit.start, hit.end)), ['Entropy', 'entropy', 'Entropy']);
  assert.deepEqual(findAllPhrases(text, 'load'), [], 'must not match inside "Workload"');
});

test('findAllPhrases tolerates line breaks inside a multi-word term and honours the limit', () => {
  const text = 'social\ncontract here, social contract there, social  contract everywhere';
  assert.equal(findAllPhrases(text, 'social contract').length, 3);
  assert.equal(findAllPhrases(text, 'social contract', { limit: 2 }).length, 2);
  assert.deepEqual(findAllPhrases(text, ''), []);
});

/* ---------------- term eligibility ---------------- */

test('a term is a short front, not a highlighted passage or a stop word', () => {
  assert.ok(isMarkableTerm('Entropy'));
  assert.ok(isMarkableTerm('social contract theory'));
  assert.ok(isMarkableTerm('GDP'));
  assert.ok(!isMarkableTerm('the'), 'stop words never light up');
  assert.ok(!isMarkableTerm('is'), 'too short');
  assert.ok(!isMarkableTerm('A book worth reading twice is rarely a book that yields itself on the first pass.'));
  assert.ok(!isMarkableTerm('one two three four five six seven'));
  assert.ok(!isMarkableTerm('...'));
});

test('termKey folds case, accents and trailing punctuation', () => {
  assert.equal(termKey('Laissez-faire:'), 'laissez-faire');
  assert.equal(termKey('  Régime  '), 'regime');
});

/* ---------------- term index ---------------- */

const local = [
  { id: 'c1', front: 'Entropy', back: 'A measure of disorder.' },
  { id: 'c2', front: 'The mind is not a vessel to be filled but a fire to be kindled', back: 'Plutarch' },
];
const folderReadings = [
  { id: 'r1', name: 'This reading', flashcards: [{ id: 'x', front: 'Entropy', back: 'should be skipped, it is the local reading' }] },
  { id: 'r2', name: 'Week 2', flashcards: [{ id: 'c3', front: 'entropy', back: 'From week 2.' }, { id: 'c4', front: 'Enthalpy', back: 'Heat content.' }] },
  { id: 'r3', name: 'Week 3', flashcards: [{ id: 'c5', front: 'Enthalpy', back: 'Later duplicate.' }, { id: 'c6', front: 'Gibbs free energy', back: 'G = H − TS.' }] },
];

test('buildTermIndex merges local and folder cards, local first, longest term first', () => {
  const terms = buildTermIndex({ local, localReading: { id: 'r1', name: 'This reading' }, folderReadings });
  const byKey = Object.fromEntries(terms.map((term) => [term.key, term]));

  assert.equal(byKey.entropy.cardId, 'c1', 'the local card wins over a folder card for the same term');
  assert.equal(byKey.entropy.local, true);
  assert.equal(byKey.enthalpy.cardId, 'c4', 'first folder definition wins');
  assert.equal(byKey.enthalpy.readingName, 'Week 2');
  assert.equal(byKey.enthalpy.local, false);
  assert.ok(byKey['gibbs free energy']);
  assert.ok(!terms.some((term) => term.front.startsWith('The mind is not')), 'a passage is not a term');
  assert.equal(terms[0].front, 'Gibbs free energy', 'longest first so it claims its span before shorter terms');
});

test('buildTermIndex with nothing known is empty', () => {
  assert.deepEqual(buildTermIndex({}), []);
  assert.deepEqual(buildTermIndex({ local: [{ id: 'c', front: '', back: '' }] }), []);
});

/* ---------------- highlight hover ---------------- */

const hoverCards = [
  { id: 'c1', front: 'Entropy', back: 'A measure of disorder.', annotationId: 'a1' },
  { id: 'c2', front: 'What is entropy?', back: 'A measure of disorder.', annotationId: 'a2' },
  { id: 'c3', front: 'Enthalpy', back: 'Heat content.', annotationId: null },
];
const hoverTerms = buildTermIndex({ local: hoverCards, localReading: { id: 'r1', name: 'This reading' } });

test('highlightTerm prefers the card linked to the highlight', () => {
  const term = highlightTerm({ id: 'a1', selector: { exact: 'Entropy' } }, hoverCards, hoverTerms);
  assert.equal(term?.cardId, 'c1');
  assert.equal(term?.back, 'A measure of disorder.');
});

test('highlightTerm falls back to the highlight text matching a known term', () => {
  // A word highlighted by hand that already has an (unlinked) card.
  const term = highlightTerm({ id: 'a9', selector: { exact: 'enthalpy' } }, hoverCards, hoverTerms);
  assert.equal(term?.cardId, 'c3');
});

test('highlightTerm shows nothing for fact cards, passages and unknown words', () => {
  // c2 is a question card: never in the term index, so no tooltip.
  assert.equal(highlightTerm({ id: 'a2', selector: { exact: 'What is entropy?' } }, hoverCards, hoverTerms), null);
  assert.equal(highlightTerm({ id: 'a9', selector: { exact: 'calorimetry' } }, hoverCards, hoverTerms), null);
  assert.equal(highlightTerm(null, hoverCards, hoverTerms), null);
  assert.equal(highlightTerm({ id: 'a9', selector: {} }, hoverCards, hoverTerms), null);
});

/* ---------------- hover priority ---------------- */

const rankCards = [
  { id: 'c1', front: 'Entropy', back: 'A measure of disorder.', annotationId: 'a1' },
  // A fact card linked to a study highlight: never a term, so never wins on vocab.
  { id: 'c2', front: 'What is entropy?', back: 'A measure of disorder.', annotationId: 'a3' },
];
const rankTerms = buildTermIndex({ local: rankCards, localReading: { id: 'r1' } });
const rankVocab = { id: 'a1', selector: { exact: 'Entropy' }, tags: ['vocab', 'auto'] };
const rankMine = { id: 'a2', selector: { exact: 'Entropy' }, tags: [] };
const rankStudy = { id: 'a3', selector: { exact: 'Entropy' }, tags: ['fact', 'auto'] };

test('pickHoverWinner puts the vocab-linked highlight first whatever painted last', () => {
  assert.equal(pickHoverWinner([rankStudy, rankMine, rankVocab], rankCards, rankTerms), rankVocab);
  assert.equal(pickHoverWinner([rankVocab, rankStudy, rankMine], rankCards, rankTerms), rankVocab);
  assert.equal(pickHoverWinner([rankMine, rankVocab, rankStudy], rankCards, rankTerms), rankVocab);
});

test('pickHoverWinner prefers the reader highlight over a study one', () => {
  assert.equal(pickHoverWinner([rankStudy, rankMine], rankCards, rankTerms), rankMine);
  assert.equal(pickHoverWinner([rankStudy], rankCards, rankTerms), rankStudy);
});

test('pickHoverWinner tolerates missing tags and empty sets', () => {
  const legacy = { id: 'a9', selector: { exact: 'Entropy' } }; // an old highlight without tags: the reader's
  assert.equal(pickHoverWinner([rankStudy, legacy], rankCards, rankTerms), legacy);
  assert.equal(pickHoverWinner([], rankCards, rankTerms), null);
  assert.equal(pickHoverWinner([null, undefined], rankCards, rankTerms), null);
});

test('the hover winner resolves to the vocab definition', () => {
  const winner = pickHoverWinner([rankStudy, rankMine, rankVocab], rankCards, rankTerms);
  assert.equal(highlightTerm(winner, rankCards, rankTerms)?.back, 'A measure of disorder.');
});

/* ---------------- occurrences ---------------- */

test('termOccurrences skips the highlighted first mention and marks the later ones', () => {
  const text = 'Entropy is disorder. Later, entropy again; and ENTROPY once more. Enthalpy too.';
  const terms = buildTermIndex({ local, localReading: { id: 'r1' }, folderReadings });
  const first = findAllPhrases(text, 'Entropy')[0];

  const hits = termOccurrences(text, terms, [first]);
  const words = hits.map((hit) => text.slice(hit.start, hit.end));
  assert.deepEqual(words, ['entropy', 'ENTROPY', 'Enthalpy']);
  assert.ok(hits.every((hit, i) => i === 0 || hit.start >= hits[i - 1].end), 'in order and non-overlapping');
  assert.equal(hits[2].term.readingName, 'Week 2');
});

test('termOccurrences never lets a shorter term sit inside a longer one', () => {
  const terms = buildTermIndex({
    local: [
      { id: 'a', front: 'free energy', back: '' },
      { id: 'b', front: 'Gibbs free energy', back: '' },
    ],
    localReading: { id: 'r' },
  });
  const text = 'Gibbs free energy differs from free energy in general.';
  const hits = termOccurrences(text, terms, []);
  assert.deepEqual(
    hits.map((hit) => text.slice(hit.start, hit.end)),
    ['Gibbs free energy', 'free energy']
  );
});

test('termOccurrences caps runaway terms per scope', () => {
  const text = Array.from({ length: 40 }, () => 'ion').join(' ');
  const terms = buildTermIndex({ local: [{ id: 'a', front: 'ion', back: '' }], localReading: { id: 'r' } });
  assert.equal(termOccurrences(text, terms, [], { maxPerTerm: 5 }).length, 5);
});

/* ---------------- card search ---------------- */

const cards = [
  { id: '1', front: 'Social contract', back: 'Locke and Rousseau: legitimacy rests on consent.', source: 'p. 4', tags: [] },
  { id: '2', front: 'Sovereignty', back: 'Supreme authority within a territory.', source: 'p. 9', tags: ['auto'] },
  { id: '3', front: 'Régime', back: 'A system of government.', source: '', tags: ['vocab'] },
];

test('filterCards requires every word, in any order, in any field', () => {
  assert.deepEqual(filterCards(cards, 'contract locke').cards.map((card) => card.id), ['1']);
  assert.deepEqual(filterCards(cards, 'LOCKE contract').cards.map((card) => card.id), ['1']);
  assert.deepEqual(filterCards(cards, 'authority').cards.map((card) => card.id), ['2']);
  assert.deepEqual(filterCards(cards, 'vocab').cards.map((card) => card.id), ['3'], 'tags are searchable');
  assert.deepEqual(filterCards(cards, 'p. 9').cards.map((card) => card.id), ['2'], 'so is the source');
  assert.deepEqual(filterCards(cards, 'contract authority').cards, [], 'words must all be on one card');
});

test('filterCards ignores accents and is inactive on an empty query', () => {
  assert.deepEqual(filterCards(cards, 'regime').cards.map((card) => card.id), ['3']);
  const idle = filterCards(cards, '   ');
  assert.equal(idle.active, false);
  assert.equal(idle.cards.length, 3);
  assert.equal(filterCards(null, 'x').total, 0);
});

test('markSegments wraps each matched word and leaves the rest intact', () => {
  const segments = markSegments('Locke and Rousseau on consent', tokenize('locke consent'));
  assert.equal(segments.map((segment) => segment.text).join(''), 'Locke and Rousseau on consent');
  assert.deepEqual(
    segments.filter((segment) => segment.hit).map((segment) => segment.text),
    ['Locke', 'consent']
  );
  assert.deepEqual(markSegments('plain', []), [{ text: 'plain', hit: false }]);
});

test('markSegments falls back to unmarked text when folding would shift offsets', () => {
  // The combining mark is stripped by folding, so offsets no longer line up.
  const segments = markSegments('Régime', tokenize('regime'));
  assert.deepEqual(segments, [{ text: 'Régime', hit: false }]);
});


/* ---------------- the order the deck is shown in ---------------- */

test('newestFirst puts the most recent card at the top', () => {
  const cards = [
    { id: 'old', createdAt: '2026-01-01T10:00:00.000Z' },
    { id: 'newer', createdAt: '2026-03-04T09:00:00.000Z' },
    { id: 'newest', createdAt: '2026-03-04T09:30:00.000Z' },
  ];
  assert.deepEqual(newestFirst(cards).map((card) => card.id), ['newest', 'newer', 'old']);
});

test('cards written in one go keep their order, reversed, so a page stays together', () => {
  // A study pass writes a page's terms within the same millisecond.
  const sameInstant = '2026-03-04T09:00:00.000Z';
  const cards = [
    { id: 'first', createdAt: sameInstant },
    { id: 'second', createdAt: sameInstant },
    { id: 'third', createdAt: sameInstant },
  ];
  assert.deepEqual(newestFirst(cards).map((card) => card.id), ['third', 'second', 'first']);
});

test('a card with no createdAt falls back to where it sits in the deck', () => {
  const cards = [{ id: 'a' }, { id: 'b' }, { id: 'c', createdAt: 'not a date' }];
  assert.deepEqual(newestFirst(cards).map((card) => card.id), ['c', 'b', 'a']);
});

test('newestFirst does not disturb the stored deck', () => {
  const cards = [{ id: 'a', createdAt: '2026-01-01T00:00:00.000Z' }, { id: 'b', createdAt: '2026-02-01T00:00:00.000Z' }];
  const before = cards.map((card) => card.id);
  newestFirst(cards);
  assert.deepEqual(cards.map((card) => card.id), before, 'the sidecar keeps its chronological order');
  assert.deepEqual(newestFirst([]), []);
  assert.deepEqual(newestFirst(null), []);
});


/* ---------------- what a search puts first ---------------- */

const ranked = [
  { id: 'mentions', front: 'Judicial review', back: 'Established in Marbury v. Madison, 1803.' },
  { id: 'exact', front: 'Marbury v. Madison', back: 'The 1803 case that established judicial review.' },
  { id: 'front', front: 'Marbury v. Madison (1803)', back: 'A second card on the same case.' },
];

test('the card the query names comes first, then fronts, then the rest', () => {
  assert.deepEqual(
    filterCards(ranked, 'marbury v. madison').cards.map((card) => card.id),
    ['exact', 'front', 'mentions']
  );
});

test('a card that only mentions the words is still found, just lower down', () => {
  const found = filterCards(ranked, 'judicial review').cards.map((card) => card.id);
  // Both cards carry the words; the one whose front they are leads, and the
  // one that merely mentions them in its back is kept rather than dropped.
  assert.deepEqual(found, ['mentions', 'exact']);
});

test('an exact front match beats a longer front containing it', () => {
  assert.equal(matchRank(ranked[1], tokenize('marbury v. madison'), 'marbury v. madison'), 0);
  assert.equal(matchRank(ranked[2], tokenize('marbury v. madison'), 'marbury v. madison'), 1);
  assert.equal(matchRank(ranked[0], tokenize('marbury v. madison'), 'marbury v. madison'), 2);
});

test('exactness ignores case, accents and surrounding space', () => {
  const cards = [{ id: 'a', front: 'Régime', back: 'A system of government.' }];
  assert.equal(matchRank(cards[0], tokenize('  REGIME '), '  REGIME '), 0);
});

test('cards of equal rank keep the order they arrived in', () => {
  const same = [
    { id: 'first', front: 'Federalism in practice', back: '' },
    { id: 'second', front: 'Fiscal federalism', back: '' },
  ];
  assert.deepEqual(filterCards(same, 'federalism').cards.map((card) => card.id), ['first', 'second']);
});
