import test from 'node:test';
import assert from 'node:assert/strict';

import {
  KNOWN_LABELS,
  MAX_LABEL_LENGTH,
  isKnownLabel,
  normalizeLabel,
  labelOf,
  withLabel,
  highlightLabelOf,
  withHighlightLabel,
  suggestLabels,
} from '../src/cardlabel.js';
import { mergeLocally, assembleDeck, labelForGroup } from '../src/consolidate.js';

/* ---------------- normalizing ---------------- */

test('a typed label is folded into something storable', () => {
  assert.equal(normalizeLabel('  Case   Law! '), 'case law');
  assert.equal(normalizeLabel('Person'), 'person', 'one of ours is one of ours however it is typed');
  assert.equal(normalizeLabel('#statute'), 'statute');
  assert.equal(normalizeLabel('   '), '', 'nothing typed means no label');
  assert.equal(normalizeLabel(null), '');
  assert.equal(normalizeLabel('x'.repeat(60)).length, MAX_LABEL_LENGTH, 'a chip stays a chip');
});

test('the four auto-study uses are recognised, anything else is the reader’s own', () => {
  assert.deepEqual(KNOWN_LABELS, ['person', 'event', 'document', 'term']);
  for (const label of KNOWN_LABELS) assert.ok(isKnownLabel(label));
  assert.ok(isKnownLabel('Event'));
  assert.ok(!isKnownLabel('statute'));
  assert.ok(!isKnownLabel(''));
});

/* ---------------- reading a label off a card ---------------- */

test('an auto-study card is labelled by its kind, not by how it was made', () => {
  assert.equal(labelOf({ tags: ['vocab', 'person', 'auto'] }), 'person');
  assert.equal(labelOf({ tags: ['vocab', 'auto'] }), null, '"vocab" and "auto" say where it came from');
  assert.equal(labelOf({ tags: [] }), null);
  assert.equal(labelOf(null), null);
});

test("a card carries the reader's own word just as well", () => {
  assert.equal(labelOf({ tags: ['case law'] }), 'case law');
  assert.equal(labelOf({ tags: ['auto', 'statute'] }), 'statute');
  // One of the four wins over a free-text tag, whatever the order.
  assert.equal(labelOf({ tags: ['statute', 'document'] }), 'document');
});

test('a consolidated deck card carries its label on the card itself', () => {
  assert.equal(labelOf({ label: 'Statute' }), 'statute');
  assert.equal(labelOf({ label: '  ' , tags: ['person'] }), 'person');
});

/* ---------------- setting one ---------------- */

test('labelling a card leaves everything else it is tagged with alone', () => {
  assert.deepEqual(withLabel(['vocab', 'person', 'auto'], 'event'), ['vocab', 'auto', 'event']);
  assert.deepEqual(withLabel(['vocab', 'auto'], 'statute'), ['vocab', 'auto', 'statute']);
  assert.deepEqual(withLabel([], 'Person'), ['person']);
});

test('clearing a label removes it and nothing else', () => {
  assert.deepEqual(withLabel(['vocab', 'person', 'auto'], ''), ['vocab', 'auto']);
  assert.deepEqual(withLabel(['case law'], ''), []);
  assert.deepEqual(withLabel(undefined, ''), []);
});

test('relabelling twice does not stack labels up', () => {
  let tags = withLabel(['vocab', 'auto'], 'person');
  tags = withLabel(tags, 'event');
  tags = withLabel(tags, 'statute');
  assert.deepEqual(tags, ['vocab', 'auto', 'statute']);
  assert.equal(labelOf({ tags }), 'statute');
});

/* ---------------- through consolidation ---------------- */

test('a merged folder card keeps the label its sources carried', () => {
  const group = {
    cards: [
      { id: '1', front: 'Super PACs', back: 'The longer back.', tags: ['auto', 'vocab'] },
      { id: '2', front: 'Super PAC', back: 'Short.', tags: ['vocab', 'term', 'auto'] },
    ],
  };
  assert.equal(labelForGroup(group.cards), 'term');
  assert.equal(mergeLocally(group).label, 'term');
});

test('a card that merges with nothing keeps its own label in the deck', () => {
  const deck = assembleDeck({
    merged: [],
    singles: [
      { id: '1', front: 'Magna Carta', back: '1215.', tags: ['document', 'auto', 'vocab'] },
      { id: '2', front: 'Marbury v. Madison', back: 'Judicial review.', tags: ['case law'] },
      { id: '3', front: 'Written by hand', back: 'No label at all.', tags: [] },
    ],
  });
  const byFront = Object.fromEntries(deck.map((card) => [card.front, card]));
  assert.equal(byFront['Magna Carta'].label, 'document');
  assert.equal(byFront['Marbury v. Madison'].label, 'case law');
  assert.equal(byFront['Written by hand'].label, null);
});

test('a group whose cards are all unlabelled merges without inventing one', () => {
  assert.equal(labelForGroup([{ tags: ['auto'] }, { tags: [] }]), null);
  assert.equal(labelForGroup([]), null);
});

/* ------------------------------------------------------------------ */
/* The same idea on a highlight                                        */
/* ------------------------------------------------------------------ */

test("a highlight's label is only ever the reader's own word", () => {
  // Auto-study's "vocab" and the kind it found are not labels: the highlight
  // keeps showing them, and neither is offered as one.
  assert.equal(highlightLabelOf({ tags: ['vocab', 'person', 'auto'] }), null);
  assert.equal(highlightLabelOf({ tags: ['vocab', 'person', 'auto', 'exam'] }), 'exam');
  assert.equal(highlightLabelOf({ tags: ['ask in class'] }), 'ask in class');
  assert.equal(highlightLabelOf({ tags: [] }), null);
  assert.equal(highlightLabelOf(null), null);
});

test('labelling a highlight leaves everything auto-study wrote intact', () => {
  assert.deepEqual(withHighlightLabel(['vocab', 'person', 'auto'], 'Exam'), [
    'vocab',
    'person',
    'auto',
    'exam',
  ]);
  // Relabelling swaps the reader's word and nothing else.
  assert.deepEqual(withHighlightLabel(['vocab', 'person', 'auto', 'exam'], 'quote note'), [
    'vocab',
    'person',
    'auto',
    'quote note',
  ]);
  assert.deepEqual(withHighlightLabel(['vocab', 'person', 'auto', 'exam'], ''), ['vocab', 'person', 'auto']);
  assert.deepEqual(withHighlightLabel(undefined, 'exam'), ['exam']);
});

test('a highlight and the card it made are labelled independently', () => {
  const annotationTags = withHighlightLabel(['vocab', 'person', 'auto'], 'exam');
  const cardTags = withLabel(['vocab', 'person', 'auto'], 'event');
  assert.equal(highlightLabelOf({ tags: annotationTags }), 'exam');
  assert.equal(labelOf({ tags: cardTags }), 'event', 'the card is untouched by the highlight');
  assert.ok(annotationTags.includes('person'), 'the highlight keeps the kind auto-study found');
});

test('the words already used in a reading are offered back, most used first', () => {
  const used = suggestLabels([
    { tags: ['vocab', 'person', 'auto'] },
    { tags: ['exam'] },
    { tags: ['exam'] },
    { tags: ['ask in class'] },
    { tags: ['exam'] },
    { tags: ['ask in class'] },
    { tags: [] },
  ]);
  assert.deepEqual(used, ['exam', 'ask in class']);
});

test('the suggestions leave out auto-study’s four and cap the list', () => {
  const many = Array.from({ length: 9 }, (_, n) => ({ tags: [`label ${n}`] }));
  assert.equal(suggestLabels(many).length, 6);
  assert.deepEqual(suggestLabels([{ tags: ['person'] }, { tags: ['term'] }]), [], 'kinds are not suggestions');
  assert.deepEqual(suggestLabels([]), []);
});
