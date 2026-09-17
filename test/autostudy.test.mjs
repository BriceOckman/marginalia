import test from 'node:test';
import assert from 'node:assert/strict';

// autostudy.js pulls in store.js; keep a window around defensively.
globalThis.window = { api: {} };

const { createAutoStudy } = await import('../src/autostudy.js');

function stubTarget(overrides = {}) {
  const studied = new Map();
  return {
    enabled: () => false, // the auto-study-while-reading toggle is OFF
    docTitle: () => 'doc',
    coverage: () => [],
    isStudied: (key) => studied.has(key),
    markStudied: (key, info) => studied.set(key, info),
    markFailed: (key, info) => studied.set(key, { ...info }),
    annotations: () => [],
    flashcards: () => [],
    addAnnotation: (fields) => ({ id: 'a1', ...fields }),
    addFlashcard: (fields) => ({ id: 'c1', ...fields }),
    flush: async () => {},
    ...overrides,
  };
}

const unit = (key) => ({ key, scope: key, label: key, getText: async () => 'too short' });

test('an explicit "study the rest" bypasses the auto-study toggle gate', () => {
  const study = createAutoStudy({ target: stubTarget() });
  study.enqueue(unit('page:1'));
  assert.equal(study.pending(), 0, 'automatic enqueue stays gated by the toggle');
  study.enqueue(unit('page:2'), { manual: true });
  assert.ok(study.pending() > 0, 'the explicit action is accepted with the toggle off');
});

test('the toggle gate still applies to ordinary enqueues', () => {
  const study = createAutoStudy({ target: stubTarget({ enabled: () => true }) });
  study.enqueue(unit('page:1'));
  assert.ok(study.pending() > 0, 'automatic enqueue works when the toggle is on');
});
