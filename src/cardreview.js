/**
 * Card triage ("tinder" review): the queue a review session walks through.
 *
 * The deck is every card in the open reading, newest first — the same order
 * the Cards tab lists them, so a card just made is reviewed first. Decisions
 * are applied by the caller (keep = nothing, discard = removeFlashcard plus
 * the card's linked highlight); this module only builds the queue and helps
 * the UI skip over cards that disappeared mid-review.
 */
import { newestFirst } from './cardsearch.js';

/** Ids of every card in the reading, newest first. Never mutates its input. */
export function reviewQueue(cards) {
  return newestFirst(cards).map((card) => card.id);
}

/**
 * The cursor for the next card to show: `index` advanced past any ids that no
 * longer exist (a card deleted from the list mid-review, or its highlight's
 * removal unlinking it — the queue holds ids, so a missing id is just
 * skipped, never an error).
 */
export function liveIndex(ids, index, liveCards) {
  const live = new Set((liveCards ?? []).map((card) => card.id));
  let i = Math.max(0, index);
  while (i < ids.length && !live.has(ids[i])) i += 1;
  return i;
}
