import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HIGHLIGHT_TYPES,
  CUSTOM_COLOR,
  DEFAULT_TYPE,
  isBuiltInType,
  colorForType,
  typeOf,
  withType,
  typePatch,
  customTypesUsed,
} from '../src/hltypes.js';

/* ---------------- the types themselves ---------------- */

test('the app knows three types, each with a color of its own', () => {
  assert.deepEqual(
    HIGHLIGHT_TYPES.map((type) => [type.label, type.color]),
    [
      ['vocab', 'green'],
      ['key point', 'yellow'],
      ['quote', 'purple'],
    ]
  );
  const colors = HIGHLIGHT_TYPES.map((type) => type.color);
  assert.equal(new Set(colors).size, colors.length, 'no two types share a color');
  assert.ok(!colors.includes(CUSTOM_COLOR), 'your own types have a color of their own');
  assert.ok(HIGHLIGHT_TYPES.some((type) => type.label === DEFAULT_TYPE), 'the default is one of them');
});

test('a type you name yourself paints in one color, whatever it is called', () => {
  assert.equal(colorForType('vocab'), 'green');
  assert.equal(colorForType('key point'), 'yellow');
  assert.equal(colorForType('quote'), 'purple');
  assert.equal(colorForType('ask in class'), CUSTOM_COLOR);
  assert.equal(colorForType('Exam'), CUSTOM_COLOR);
  assert.equal(colorForType(''), null, 'no type, no color');
  assert.equal(colorForType(null), null);
});

test('the three are recognised however they are typed', () => {
  assert.ok(isBuiltInType('VOCAB'));
  assert.ok(isBuiltInType('  Key   Point '), 'spacing and case are folded');
  assert.ok(!isBuiltInType('exam'));
  assert.ok(!isBuiltInType(''));
});

/* ---------------- reading a type off a highlight ---------------- */

test("a highlight's type is its one tag", () => {
  assert.equal(typeOf({ tags: ['vocab'] }), 'vocab');
  assert.equal(typeOf({ tags: ['ask in class'] }), 'ask in class');
  assert.equal(typeOf({ tags: [] }), null);
  assert.equal(typeOf(null), null);
});

test('how auto-study found a passage is not a type', () => {
  // The kind it noted for the card, and the fact it was auto-studied at all,
  // are its own record — neither is shown on the highlight.
  assert.equal(typeOf({ tags: ['vocab', 'person', 'auto'] }), 'vocab');
  assert.equal(typeOf({ tags: ['person', 'auto'] }), null);
  assert.equal(typeOf({ tags: ['auto'] }), null);
});

/* ---------------- setting one ---------------- */

test('a highlight has one type: setting another replaces it', () => {
  assert.deepEqual(withType(['vocab', 'person', 'auto'], 'key point'), ['person', 'auto', 'key point']);
  assert.deepEqual(withType(['key point'], 'quote'), ['quote']);
  assert.deepEqual(withType(['quote'], 'Exam'), ['exam']);
  assert.equal(typeOf({ tags: withType(['vocab'], 'quote') }), 'quote');
});

test('removing the type leaves the highlight, and what auto-study knew', () => {
  assert.deepEqual(withType(['vocab', 'person', 'auto'], ''), ['person', 'auto']);
  assert.deepEqual(withType(['exam'], ''), []);
  assert.equal(typeOf({ tags: withType(['vocab', 'auto'], '') }), null);
});

test('the type and the color are written together, so they cannot drift', () => {
  assert.deepEqual(typePatch(['vocab', 'auto'], 'quote'), { tags: ['auto', 'quote'], color: 'purple' });
  assert.deepEqual(typePatch([], 'ask in class'), { tags: ['ask in class'], color: CUSTOM_COLOR });
  // Removing the type leaves the color alone: an untyped highlight keeps
  // whatever it was painted, rather than going colorless mid-page.
  assert.deepEqual(typePatch(['vocab', 'auto'], ''), { tags: ['auto'] });
});

test('removing the vocab type really does leave the term uncovered', () => {
  // Auto-study reads the "vocab" tag to know a term is already covered, so a
  // highlight retyped as something else is one it may proposeagain.
  assert.ok(!withType(['vocab', 'term', 'auto'], 'key point').includes('vocab'));
});

/* ---------------- your own types ---------------- */

test('types you have named are offered back, most used first', () => {
  const used = customTypesUsed([
    { tags: ['vocab'] },
    { tags: ['exam'] },
    { tags: ['exam'] },
    { tags: ['ask in class'] },
    { tags: ['exam'] },
    { tags: ['ask in class'] },
    { tags: ['auto'] },
  ]);
  assert.deepEqual(used, ['exam', 'ask in class']);
});

test('the three the app knows are always offered, so they are left out', () => {
  assert.deepEqual(customTypesUsed([{ tags: ['vocab'] }, { tags: ['quote'] }, { tags: ['key point'] }]), []);
  assert.equal(customTypesUsed(Array.from({ length: 9 }, (_, n) => ({ tags: [`type ${n}`] }))).length, 6);
  assert.deepEqual(customTypesUsed([]), []);
});
