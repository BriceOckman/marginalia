import test from 'node:test';
import assert from 'node:assert/strict';

// store.js persists through window.api; stub it before the store loads.
globalThis.window = { api: { writeSidecar: async () => {} } };

const { state, subscribe, mergeBackgroundResults, isStudied } = await import('../src/store.js');

function freshSidecar() {
  state.doc = { libraryId: 'lib-1' };
  state.sidecar = { annotations: [], flashcards: [], autoStudy: {} };
}

test('mergeBackgroundResults folds a background page into the open document', () => {
  freshSidecar();
  const reasons = [];
  const unsub = subscribe((_state, reason) => reasons.push(reason));
  try {
    const scopes = mergeBackgroundResults({
      annotations: [{ id: 'hl-1', scope: 'page:3', selector: { exact: 'term' }, tags: ['vocab', 'auto'] }],
      flashcards: [{ id: 'fc-1', front: 'term', back: 'def', annotationId: 'hl-1', tags: ['vocab', 'auto'] }],
      studied: { 'page:3': { label: 'p. 3', vocab: 1, at: '2026-09-17T00:00:00.000Z' } },
    });
    assert.deepEqual(scopes, ['page:3']);
    assert.equal(state.sidecar.annotations.length, 1);
    assert.equal(state.sidecar.flashcards.length, 1);
    assert.ok(isStudied('page:3'), 'the ledger marks the page studied');
    assert.ok(reasons.includes('annotations'), 'subscribers are notified');

    // Merging the same delta twice is a no-op.
    const again = mergeBackgroundResults({
      annotations: [{ id: 'hl-1', scope: 'page:3', selector: { exact: 'term' }, tags: ['vocab', 'auto'] }],
      flashcards: [{ id: 'fc-1', front: 'term', back: 'def', annotationId: 'hl-1', tags: ['vocab', 'auto'] }],
      studied: { 'page:3': { label: 'p. 3', vocab: 1, at: '2026-09-17T00:00:00.000Z' } },
    });
    assert.equal(state.sidecar.annotations.length, 1);
    assert.equal(state.sidecar.flashcards.length, 1);
    assert.deepEqual(again, ['page:3']);
  } finally {
    unsub();
  }
});

test('mergeBackgroundResults keeps what the reader already had', () => {
  freshSidecar();
  state.sidecar.annotations.push({ id: 'mine', scope: 'page:3', selector: { exact: 'mine' } });
  mergeBackgroundResults({
    annotations: [{ id: 'hl-9', scope: 'page:3', selector: { exact: 'term' } }],
    flashcards: [],
    studied: {},
  });
  assert.deepEqual(
    state.sidecar.annotations.map((annotation) => annotation.id),
    ['mine', 'hl-9']
  );
});

test('mergeBackgroundResults is a no-op with no open document', () => {
  state.doc = null;
  state.sidecar = null;
  assert.deepEqual(mergeBackgroundResults({ studied: { 'page:1': {} } }), []);
});
