import test from 'node:test';
import assert from 'node:assert/strict';

import { layerVisible } from '../src/highlights.js';
import { state } from '../src/store.js';

const vocab = { id: 'hl1', tags: ['vocab', 'term', 'auto'] };
const fact = { id: 'hl2', tags: ['fact', 'auto'] };
const mine = { id: 'hl3', tags: [] };
const untagged = { id: 'hl4' };

test('layerVisible shows everything when both layers are on', () => {
  const layers = { vocab: true, fact: true };
  assert.equal(layerVisible(vocab, layers), true);
  assert.equal(layerVisible(fact, layers), true);
  assert.equal(layerVisible(mine, layers), true);
  assert.equal(layerVisible(untagged, layers), true);
});

test('layerVisible hides only the vocab fill when the vocab layer is off', () => {
  const layers = { vocab: false, fact: true };
  assert.equal(layerVisible(vocab, layers), false);
  assert.equal(layerVisible(fact, layers), true);
  assert.equal(layerVisible(mine, layers), true);
});

test('layerVisible hides only the fact fill when the fact layer is off', () => {
  const layers = { vocab: true, fact: false };
  assert.equal(layerVisible(vocab, layers), true);
  assert.equal(layerVisible(fact, layers), false);
  assert.equal(layerVisible(mine, layers), true);
});

test('layerVisible hides both fills when both layers are off, but never the reader’s own marks', () => {
  const layers = { vocab: false, fact: false };
  assert.equal(layerVisible(vocab, layers), false);
  assert.equal(layerVisible(fact, layers), false);
  assert.equal(layerVisible(mine, layers), true);
  assert.equal(layerVisible(untagged, layers), true);
});

test('layerVisible defaults to the session toggle state', () => {
  const before = { ...state.hlLayers };
  try {
    state.hlLayers = { vocab: false, fact: true };
    assert.equal(layerVisible(vocab), false);
    assert.equal(layerVisible(fact), true);
  } finally {
    state.hlLayers = before;
  }
});
