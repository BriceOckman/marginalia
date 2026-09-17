import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewQueue, liveIndex } from '../src/cardreview.js';

const card = (id, createdAt) => ({ id, front: id, back: '', createdAt });

test('reviewQueue lists every card newest first', () => {
  const cards = [card('a', '2026-01-01T00:00:00Z'), card('b', '2026-01-03T00:00:00Z'), card('c', '2026-01-02T00:00:00Z')];
  assert.deepEqual(reviewQueue(cards), ['b', 'c', 'a']);
});

test('reviewQueue handles empty and missing input', () => {
  assert.deepEqual(reviewQueue([]), []);
  assert.deepEqual(reviewQueue(null), []);
  assert.deepEqual(reviewQueue(undefined), []);
});

test('reviewQueue does not mutate its input', () => {
  const cards = [card('a', '2026-01-01T00:00:00Z'), card('b', '2026-01-02T00:00:00Z')];
  reviewQueue(cards);
  assert.deepEqual(cards.map((c) => c.id), ['a', 'b']);
});

test('liveIndex skips ids that no longer exist', () => {
  const ids = ['a', 'b', 'c'];
  const live = [card('a', ''), card('c', '')];
  assert.equal(liveIndex(ids, 0, live), 0);
  assert.equal(liveIndex(ids, 1, live), 2);
  assert.equal(liveIndex(ids, 2, live), 2);
});

test('liveIndex runs past the end when nothing is live', () => {
  assert.equal(liveIndex(['a', 'b'], 0, []), 2);
  assert.equal(liveIndex([], 0, []), 0);
});
