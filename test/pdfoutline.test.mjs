import test from 'node:test';
import assert from 'node:assert/strict';

import { outlineSections } from '../src/pdfoutline.js';

/** Minimal pdf.js document stub: outline items point at page indexes. */
function fakePdf(outline, numPages) {
  return {
    numPages,
    getOutline: async () => outline,
    getDestination: async (dest) => dest,
    getPageIndex: async (ref) => ref.pageIndex,
  };
}

const item = (title, pageIndex, items) => ({
  title,
  dest: [{ pageIndex }],
  ...(items ? { items } : {}),
});

test('outline bookmarks become sections with page ranges', async () => {
  const pdf = fakePdf(
    [
      item('Intro', 0),
      item('Chapter 1', 4, [item('Chapter 1.1', 6)]),
    ],
    10
  );
  const sections = await outlineSections(pdf);
  assert.deepEqual(
    sections.map((s) => [s.title, s.fromPage, s.toPage]),
    [
      ['Intro', 1, 4],
      ['Chapter 1', 5, 6],
      ['Chapter 1.1', 7, 10],
    ]
  );
  assert.ok(sections.every((s) => typeof s.id === 'string' && s.id.length > 0));
});

test('a missing outline falls back to page chunks', async () => {
  const pdf = fakePdf([], 10);
  const sections = await outlineSections(pdf);
  assert.equal(sections.length, 10);
  assert.deepEqual(
    [sections[0].title, sections[0].fromPage, sections[0].toPage],
    ['Page 1', 1, 1]
  );
  assert.deepEqual(
    [sections[9].title, sections[9].fromPage, sections[9].toPage],
    ['Page 10', 10, 10]
  );
});

test('a null outline falls back to page chunks', async () => {
  const pdf = fakePdf(null, 30);
  const sections = await outlineSections(pdf);
  // 30 pages -> chunks of ceil(30/12) = 3.
  assert.equal(sections.length, 10);
  assert.deepEqual(
    [sections[0].title, sections[0].fromPage, sections[0].toPage],
    ['Pages 1–3', 1, 3]
  );
});

test('outline entries without resolvable destinations are skipped', async () => {
  const pdf = {
    numPages: 5,
    getOutline: async () => [{ title: 'Broken', dest: null }, item('Good', 2)],
    getDestination: async (dest) => dest,
    getPageIndex: async (ref) => ref.pageIndex,
  };
  const sections = await outlineSections(pdf);
  assert.deepEqual(
    sections.map((s) => [s.title, s.fromPage, s.toPage]),
    [['Good', 3, 5]]
  );
});
