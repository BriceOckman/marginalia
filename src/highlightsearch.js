/**
 * Keyword search over folder highlights. Every word you type has to appear
 * somewhere on the highlight — its passage text, its note (if it has one),
 * or the reading's name — in any order, ignoring case and accents.
 * "contract locke" finds a passage about the social contract inside a
 * reading called "Locke, Second Treatise".
 *
 * This uses the same searching as the notecard search: matching is delegated
 * to cardMatches from cardsearch.js (the passage stands in for the card's
 * front, the note for its back), so the two can never drift apart on case
 * handling, tokenization, or every-word semantics.
 *
 * Entries are `{ annotation, reading, passage, note, readingName }`. The
 * annotation and reading ride along so the Highlights tab can keep its
 * per-reading grouping and open-on-click. Pure; unit-tested.
 */

import { tokenize, cardMatches } from './cardsearch.js';

export function highlightMatches(entry, tokens) {
  // The same search the cards use: passage and note stand in for the card's
  // front and back, so folding, tokenization, and every-word-must-appear
  // semantics are shared, not duplicated.
  return cardMatches(
    { front: entry.passage, back: entry.note, readingName: entry.readingName },
    tokens
  );
}

/**
 * Highlights that match, in the order they arrived. Unlike cards they are
 * not re-ranked: the Highlights tab shows them grouped under their reading's
 * name, and shuffling across readings would break that grouping.
 *
 * @returns {{ highlights: Array, tokens: string[], total: number, active: boolean }}
 */
export function filterHighlights(highlights, query) {
  const tokens = tokenize(query);
  const all = highlights ?? [];
  if (tokens.length === 0) return { highlights: all, tokens, total: all.length, active: false };

  const matched = all.filter((entry) => highlightMatches(entry, tokens));
  return { highlights: matched, tokens, total: all.length, active: true };
}
