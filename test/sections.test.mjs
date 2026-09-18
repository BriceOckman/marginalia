import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CUSTOM_ID_PREFIX,
  freshCustomSections,
  applyCustomSections,
  validateCustomSection,
  nextCustomId,
  diffSectionEdits,
  buildSectionEntries,
} from '../src/sections.js';

const pdfDoc = (customSections, contentHash = 'hash1') => ({
  docType: 'pdf',
  contentHash,
  customSections,
  customSectionsHash: 'hash1',
});

const base = [
  { id: 'outline:0:1', title: 'Intro', fromPage: 1, toPage: 3, scope: 'page:1' },
  { id: 'outline:1:4', title: 'Chapter 1', fromPage: 4, toPage: 10, scope: 'page:4' },
];

test('no edits returns the derived sections untouched', () => {
  assert.equal(applyCustomSections(base, pdfDoc(null)), base);
  assert.equal(applyCustomSections(base, pdfDoc([])), base);
  assert.deepEqual(applyCustomSections(base, pdfDoc(null)), base);
});

test('stale edits (content hash changed) are ignored', () => {
  const doc = pdfDoc([{ id: 'outline:0:1', title: 'Renamed' }], 'hash2');
  assert.deepEqual(applyCustomSections(base, doc), base);
});

test('rename override keeps pages and scope', () => {
  const out = applyCustomSections(base, pdfDoc([{ id: 'outline:0:1', title: 'Start here' }]));
  assert.equal(out[0].title, 'Start here');
  assert.equal(out[0].fromPage, 1);
  assert.equal(out[0].toPage, 3);
  assert.equal(out[0].scope, 'page:1');
  assert.equal(out[1].title, 'Chapter 1');
});

test('page range override recomputes the scope', () => {
  const out = applyCustomSections(
    base,
    pdfDoc([{ id: 'outline:1:4', title: 'Chapter 1', fromPage: 4, toPage: 7 }])
  );
  assert.equal(out[1].fromPage, 4);
  assert.equal(out[1].toPage, 7);
  assert.equal(out[1].scope, 'page:4');
});

test('removed sections are dropped', () => {
  const out = applyCustomSections(base, pdfDoc([{ id: 'outline:0:1', removed: true }]));
  assert.deepEqual(
    out.map((s) => s.id),
    ['outline:1:4']
  );
});

test('added custom sections are synthesized and sorted by start page', () => {
  const out = applyCustomSections(
    base,
    pdfDoc([
      { id: 'custom:1', title: 'Appendix', fromPage: 11, toPage: 12 },
      { id: 'custom:2', title: 'Preface', fromPage: 1, toPage: 1 },
    ])
  );
  assert.deepEqual(
    out.map((s) => s.title),
    ['Intro', 'Preface', 'Chapter 1', 'Appendix']
  );
  const preface = out[1];
  assert.equal(preface.scope, 'page:1');
  assert.equal(preface.fromPage, 1);
  assert.equal(preface.toPage, 1);
});

test('html sections support rename and remove, never page ranges', () => {
  const htmlBase = [{ id: 'heading:0:Intro', title: 'Intro', scope: 'body' }];
  const htmlDoc = { docType: 'html', contentHash: 'h', customSectionsHash: 'h', customSections: [
    { id: 'heading:0:Intro', title: 'Beginning', fromPage: 99, toPage: 100 },
  ] };
  const out = applyCustomSections(htmlBase, htmlDoc);
  assert.equal(out[0].title, 'Beginning');
  assert.equal(out[0].fromPage, undefined);
  assert.equal(out[0].scope, 'body');
});

test('validateCustomSection enforces title and page bounds', () => {
  assert.equal(validateCustomSection({ title: '  ', fromPage: 1, toPage: 2 }, { numPages: 10 }), 'Section title cannot be empty.');
  assert.equal(
    validateCustomSection({ title: 'A', fromPage: 1.5, toPage: 2 }, { numPages: 10 }),
    'Page numbers must be whole numbers.'
  );
  assert.equal(
    validateCustomSection({ title: 'A', fromPage: NaN, toPage: 2 }, { numPages: 10 }),
    'Page numbers must be whole numbers.'
  );
  assert.equal(
    validateCustomSection({ title: 'A', fromPage: 0, toPage: 2 }, { numPages: 10 }),
    'Pages must be between 1 and 10.'
  );
  assert.equal(
    validateCustomSection({ title: 'A', fromPage: 1, toPage: 11 }, { numPages: 10 }),
    'Pages must be between 1 and 10.'
  );
  assert.equal(
    validateCustomSection({ title: 'A', fromPage: 5, toPage: 4 }, { numPages: 10 }),
    'The first page cannot be after the last page.'
  );
  assert.equal(validateCustomSection({ title: 'A', fromPage: 1, toPage: 10 }, { numPages: 10 }), null);
});

test('validateCustomSection is title-only for html/docx', () => {
  assert.equal(validateCustomSection({ title: 'A' }, { numPages: null }), null);
  assert.equal(validateCustomSection({ title: '' }, { numPages: null }), 'Section title cannot be empty.');
});

test('nextCustomId continues the highest existing custom number', () => {
  assert.equal(nextCustomId([]), `${CUSTOM_ID_PREFIX}1`);
  assert.equal(nextCustomId([{ id: 'custom:2' }, { id: 'outline:0:1' }]), `${CUSTOM_ID_PREFIX}3`);
  assert.equal(nextCustomId(null), `${CUSTOM_ID_PREFIX}1`);
});

test('diffSectionEdits classifies range, title, and removal edits', () => {
  const entries = [
    { id: 'outline:0:1', title: 'Intro', fromPage: 1, toPage: 5 },
    { id: 'outline:1:4', title: 'Ch 1', fromPage: 4, toPage: 10 },
    { id: 'custom:1', title: 'New', fromPage: 11, toPage: 12 },
    { id: 'outline:9:9', removed: true },
  ];
  const diff = diffSectionEdits(
    [...base, { id: 'outline:9:9', title: 'Gone', fromPage: 11, toPage: 12, scope: 'page:11' }],
    entries
  );
  assert.deepEqual(diff.rangeChanged, ['outline:0:1']);
  assert.deepEqual(diff.titleChanged, ['outline:1:4']);
  assert.deepEqual(diff.removed, ['outline:9:9']);
});

test('freshCustomSections respects presence and hash', () => {
  assert.deepEqual(freshCustomSections(null), []);
  assert.deepEqual(freshCustomSections({}), []);
  assert.deepEqual(freshCustomSections(pdfDoc([])), []);
  const edits = [{ id: 'outline:0:1', title: 'X' }];
  assert.deepEqual(freshCustomSections(pdfDoc(edits)), edits);
  assert.deepEqual(freshCustomSections(pdfDoc(edits, 'other')), []);
});

test('buildSectionEntries keeps title-only, range, and added rows; drops unchanged', () => {
  const rows = [
    { id: 'outline:0:1', title: 'Intro', fromPage: 1, toPage: 3, isCustom: false }, // unchanged
    { id: 'outline:1:4', title: 'First chapter', fromPage: 4, toPage: 10, isCustom: false }, // renamed
    { id: 'custom:1', title: 'New', fromPage: 11, toPage: 12, isCustom: true }, // added
  ];
  assert.deepEqual(
    buildSectionEntries({ rows, baseSections: base, isPdf: true }),
    [
      { id: 'outline:1:4', title: 'First chapter', fromPage: 4, toPage: 10 },
      { id: 'custom:1', title: 'New', fromPage: 11, toPage: 12 },
    ]
  );
});

test('buildSectionEntries preserves prior-session removals when the session shows no rows', () => {
  // The reported bug: delete every section, Done, then Edit + Done again
  // resurrected everything because the second commit wrote [].
  const entries = buildSectionEntries({
    removedIds: ['outline:0:1', 'outline:1:4'],
    rows: [],
    baseSections: base,
    isPdf: true,
  });
  assert.deepEqual(entries, [
    { id: 'outline:0:1', removed: true },
    { id: 'outline:1:4', removed: true },
  ]);
  // And the preserved removals still resolve to no sections.
  assert.deepEqual(applyCustomSections(base, pdfDoc(entries)), []);
});

test('buildSectionEntries drops a removal for an id that is also a visible row', () => {
  const entries = buildSectionEntries({
    removedIds: ['outline:0:1'],
    rows: [{ id: 'outline:0:1', title: 'Intro', fromPage: 1, toPage: 3, isCustom: false }],
    baseSections: base,
    isPdf: true,
  });
  assert.deepEqual(entries, []);
});

test('buildSectionEntries omits page ranges for html/docx', () => {
  const entries = buildSectionEntries({
    rows: [{ id: 'outline:1:4', title: 'Renamed', fromPage: 4, toPage: 10, isCustom: false }],
    baseSections: base,
    isPdf: false,
  });
  assert.deepEqual(entries, [{ id: 'outline:1:4', title: 'Renamed' }]);
});
