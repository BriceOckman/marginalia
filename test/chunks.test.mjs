import test from 'node:test';
import assert from 'node:assert/strict';

import { planPageChunks, planSectionChunks, describeCoverage } from '../src/chunks.js';

function assertCoversExactly(chunks, pageCount) {
  const seen = [];
  for (const chunk of chunks) {
    assert.ok(chunk.from <= chunk.to, `${chunk.label} is inverted`);
    for (let n = chunk.from; n <= chunk.to; n += 1) seen.push(n);
  }
  assert.deepEqual(
    seen,
    Array.from({ length: pageCount }, (_, i) => i + 1),
    'every page exactly once, in order'
  );
}

test('page chunks cover every page exactly once, with no gaps or overlaps', () => {
  for (const pages of [1, 2, 3, 7, 20, 21, 47, 100, 300]) {
    const chunks = planPageChunks(pages);
    assertCoversExactly(chunks, pages);
  }
});

test('the 20-page case is split into readable groups, not one giant prompt', () => {
  const chunks = planPageChunks(20);
  assert.equal(chunks.length, 5);
  assert.equal(chunks[0].label, 'pp. 1–4');
  assert.equal(chunks[4].to, 20, 'the last page is included');
});

test('long documents stay within the request budget', () => {
  const chunks = planPageChunks(300, { maxChunks: 12 });
  assert.ok(chunks.length <= 12, `got ${chunks.length}`);
  assertCoversExactly(chunks, 300);
});

test('a single page yields one chunk labelled as a page', () => {
  const chunks = planPageChunks(1);
  assert.deepEqual(chunks, [{ from: 1, to: 1, label: 'p. 1' }]);
  assert.deepEqual(planPageChunks(0), []);
});

test('section chunks are contiguous runs spanning the first to the last offset', () => {
  const sections = Array.from({ length: 9 }, (_, i) => ({
    title: `S${i + 1}`,
    start: i * 100,
    end: (i + 1) * 100,
  }));
  const chunks = planSectionChunks(sections, { maxChunks: 3 });
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].start, 0);
  assert.equal(chunks[2].end, 900, 'the tail of the document is covered');
  for (let i = 1; i < chunks.length; i += 1) {
    assert.equal(chunks[i].start, chunks[i - 1].end, 'runs are contiguous');
  }
  assert.deepEqual(planSectionChunks([]), []);
});

test('coverage describes what was actually summarized', () => {
  assert.deepEqual(describeCoverage(planPageChunks(20)), { chunks: 5, range: 'pages 1–20' });
  assert.equal(describeCoverage([]), null);
});
