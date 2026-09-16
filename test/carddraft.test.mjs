import test from 'node:test';
import assert from 'node:assert/strict';

// store.js persists through window.api; stub it before the store loads.
globalThis.window = { api: { writeSidecar: async () => {} } };

const { state, subscribe, addFlashcard, updateFlashcard } = await import('../src/store.js');
const { applyDraftedBack } = await import('../src/carddraft.js');
const { buildTermIndex } = await import('../src/terms.js');

function freshDeck() {
  state.sidecar = { flashcards: [] };
}

/** What the hover tooltip would show for a word, via the term index. */
function termBackFor(front) {
  const terms = buildTermIndex({
    local: state.sidecar.flashcards,
    localReading: { id: 'r1', name: 'Paper' },
  });
  return terms.find((term) => term.front === front)?.back;
}

test('a drafted back reaches the term index, so hover shows the definition', () => {
  freshDeck();
  const reasons = [];
  const unsub = subscribe((_state, reason) => reasons.push(reason));

  const card = addFlashcard({ front: 'serendipity', back: '', annotationId: null, source: '', tags: [] });
  assert.equal(termBackFor('serendipity'), '', 'index starts with the empty back');

  assert.equal(applyDraftedBack(card.id, 'happy, beneficial discoveries'), true);
  assert.equal(card.back, 'happy, beneficial discoveries');
  assert.ok(
    reasons.includes('flashcards'),
    'applying the draft re-emits, which is what rebuilds the term index'
  );
  assert.equal(
    termBackFor('serendipity'),
    'happy, beneficial discoveries',
    'the hover tooltip now shows the definition'
  );
  unsub();
});

test('a back the user typed while the draft was in flight is never clobbered', () => {
  freshDeck();
  const card = addFlashcard({ front: 'petrichor', back: '', annotationId: null, source: '', tags: [] });
  updateFlashcard(card.id, { back: 'the smell of rain on dry earth' });

  assert.equal(applyDraftedBack(card.id, 'AI draft that arrived too late'), false);
  assert.equal(card.back, 'the smell of rain on dry earth');
  assert.equal(termBackFor('petrichor'), 'the smell of rain on dry earth');
});

test('applyDraftedBack ignores unknown cards and empty drafts', () => {
  freshDeck();
  const card = addFlashcard({ front: 'liminal', back: '', annotationId: null, source: '', tags: [] });

  assert.equal(applyDraftedBack('no-such-id', 'a definition'), false);
  assert.equal(applyDraftedBack(card.id, ''), false);
  assert.equal(applyDraftedBack(card.id, '   '), false);
  assert.equal(card.back, '');
  assert.equal(termBackFor('liminal'), '');
});
