/**
 * Applying an AI-drafted definition to a freshly created card.
 *
 * The draft arrives asynchronously, after the card is already in the deck
 * and its (still empty) back is already in the term index. Writing it through
 * updateFlashcard — rather than assigning card.back directly — persists the
 * sidecar and re-emits, so the term index rebuilds and the word's hover
 * tooltip shows the definition instead of "no back yet".
 *
 * Depends on the store's state; unit-tested.
 */
import { state, updateFlashcard } from './store.js';

/**
 * @returns true when the draft was applied; false when there was nothing to
 * apply (unknown card, empty draft) or the user already wrote their own back
 * while the draft was in flight — their words win.
 */
export function applyDraftedBack(cardId, text) {
  const draft = String(text ?? '').trim();
  if (!draft) return false;
  const card = state.sidecar?.flashcards.find((item) => item.id === cardId);
  if (!card) return false;
  if (String(card.back ?? '').trim()) return false;
  updateFlashcard(cardId, { back: draft });
  return true;
}
