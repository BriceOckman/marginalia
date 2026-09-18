import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRows, COMPOSER_MIN_ROWS, COMPOSER_MAX_ROWS } from '../src/util.js';

test('composer bounds are 2 min / 8 max rows', () => {
  assert.equal(COMPOSER_MIN_ROWS, 2);
  assert.equal(COMPOSER_MAX_ROWS, 8);
});

test('computeRows rests at 2 rows for short or empty content', () => {
  assert.equal(computeRows(0, 18), 2);
  assert.equal(computeRows(-5, 18), 2);
  assert.equal(computeRows(18, 18), 2);
  assert.equal(computeRows(36, 18), 2);
});

test('computeRows grows one row per line of content', () => {
  assert.equal(computeRows(37, 18), 3);
  assert.equal(computeRows(54, 18), 3);
  assert.equal(computeRows(90, 18), 5);
});

test('computeRows caps at 8 rows for long content', () => {
  assert.equal(computeRows(144, 18), 8);
  assert.equal(computeRows(1000, 18), 8);
  assert.equal(computeRows(1000, 10), 8);
});

test('computeRows handles degenerate line heights safely', () => {
  assert.equal(computeRows(90, 0), 2);
  assert.equal(computeRows(90, -3), 2);
  assert.equal(computeRows(90, NaN), 2);
});
