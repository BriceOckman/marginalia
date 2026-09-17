import test from 'node:test';
import assert from 'node:assert/strict';

import {
  KNOWN_LABELS,
  MAX_LABEL_LENGTH,
  isKnownLabel,
  normalizeLabel,
  labelOf,
  withLabel,
  highlightLabels,
  withHighlightLabels,
  replaceHighlightLabel,
  addHighlightLabel,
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
/* The same idea on a highlight, where there can be several            */
/* ------------------------------------------------------------------ */

test('every word on a highlight is a label, except how it was made', () => {
  assert.deepEqual(highlightLabels({ tags: ['vocab', 'person', 'auto'] }), ['vocab', 'person']);
  assert.deepEqual(highlightLabels({ tags: ['vocab', 'person', 'auto', 'exam'] }), ['vocab', 'person', 'exam']);
  assert.deepEqual(highlightLabels({ tags: ['ask in class'] }), ['ask in class']);
  assert.deepEqual(highlightLabels({ tags: ['auto'] }), [], '"auto" says where it came from, not what it is');
  assert.deepEqual(highlightLabels({ tags: [] }), []);
  assert.deepEqual(highlightLabels(null), []);
});

test('auto-study’s own words can be changed like any other', () => {
  const tags = ['vocab', 'person', 'auto'];
  assert.deepEqual(replaceHighlightLabel(tags, 'person', 'event'), ['auto', 'vocab', 'event']);
  assert.deepEqual(replaceHighlightLabel(tags, 'vocab', 'exam'), ['auto', 'exam', 'person']);
});

test('and taken off, which is what an empty replacement means', () => {
  const tags = ['vocab', 'person', 'auto'];
  assert.deepEqual(replaceHighlightLabel(tags, 'vocab', ''), ['auto', 'person']);
  assert.deepEqual(replaceHighlightLabel(replaceHighlightLabel(tags, 'vocab', ''), 'person', ''), ['auto']);
  assert.deepEqual(highlightLabels({ tags: ['auto'] }), [], 'a highlight can end up with no labels at all');
});

test('a label keeps its place in the row when it is changed', () => {
  const tags = ['vocab', 'person', 'auto', 'exam'];
  assert.deepEqual(replaceHighlightLabel(tags, 'person', 'document'), ['auto', 'vocab', 'document', 'exam']);
});

test('replacing a label the highlight does not carry adds it', () => {
  assert.deepEqual(replaceHighlightLabel(['auto', 'vocab'], 'nonsense', 'exam'), ['auto', 'vocab', 'exam']);
});

test('a highlight can carry several labels, and never the same one twice', () => {
  let tags = ['vocab', 'person', 'auto'];
  tags = addHighlightLabel(tags, 'Exam');
  tags = addHighlightLabel(tags, 'ask in class');
  assert.deepEqual(highlightLabels({ tags }), ['vocab', 'person', 'exam', 'ask in class']);
  assert.deepEqual(addHighlightLabel(tags, 'exam'), tags, 'adding one it already has changes nothing');
  assert.deepEqual(addHighlightLabel(tags, '   '), tags, 'and neither does adding nothing');
});

test('withHighlightLabels keeps how the highlight was made and nothing else', () => {
  assert.deepEqual(withHighlightLabels(['vocab', 'person', 'auto'], ['exam']), ['auto', 'exam']);
  assert.deepEqual(withHighlightLabels(['auto'], []), ['auto']);
  assert.deepEqual(withHighlightLabels(undefined, ['Exam', 'exam']), ['exam'], 'duplicates fold together');
});

test('removing the vocab chip really does leave the term uncovered', () => {
  // Auto-study reads the "vocab" tag to know a term is already covered, so a
  // highlight stripped of it is one auto-study may find again — which is what
  // removing it is for.
  const stripped = replaceHighlightLabel(['vocab', 'term', 'auto'], 'vocab', '');
  assert.ok(!stripped.includes('vocab'));
});

test('a highlight and the card it made are labelled independently', () => {
  const annotationTags = addHighlightLabel(['vocab', 'person', 'auto'], 'exam');
  const cardTags = withLabel(['vocab', 'person', 'auto'], 'event');
  assert.deepEqual(highlightLabels({ tags: annotationTags }), ['vocab', 'person', 'exam']);
  assert.equal(labelOf({ tags: cardTags }), 'event', 'the card is untouched by the highlight');
});

test('the words the reader has used are offered back, most used first', () => {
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

test('the suggestions leave out what is always offered, and cap the list', () => {
  const many = Array.from({ length: 9 }, (_, n) => ({ tags: [`label ${n}`] }));
  assert.equal(suggestLabels(many).length, 6);
  assert.deepEqual(
    suggestLabels([{ tags: ['person'] }, { tags: ['term'] }, { tags: ['vocab'] }]),
    [],
    'auto-study’s vocabulary is offered on its own'
  );
  assert.deepEqual(suggestLabels([]), []);
});
