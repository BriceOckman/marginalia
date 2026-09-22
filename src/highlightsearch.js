/**
 * Keyword search over folder highlights. Every word you type has to appear
 * somewhere on the highlight — its passage text, its note (if it has one),
 * or the reading's name — in any order, ignoring case and accents.
 * "contract locke" finds a passage about the social contract inside a
 * reading called "Locke, Second Treatise".
 *
 * This is the exact same searching as the notecard search: matching is
 * delegated to cardMatches from cardsearch.js, ranking to matchRank, and
 * match highlighting to markSegments (via markedText in the UI) — the
 * passage stands in for the card's front, the note for its back — so the
 * two can never drift apart on case handling, tokenization, every-word
 * semantics, ordering, or highlighting.
 *
 * Entries are `{ annotation, reading, passage, note, readingName }`. The
 * annotation and reading ride along so the Highlights tab can keep its
 * per-reading grouping and open-on-click. Pure; unit-tested.
 */

import { tokenize, cardMatches, matchRank } from './cardsearch.js';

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
 * How well a highlight answers the query — the exact ranking the notecard
 * search uses: 0 when the passage IS the query, 1 when the passage contains
 * every word, 2 when the match is only in the note or the reading's name.
 */
export function rankHighlight(entry, tokens, query = '') {
  return matchRank(
    { front: entry.passage, back: entry.note, readingName: entry.readingName },
    tokens,
    query
  );
}

/**
 * Highlights that match, best answer first — the same ordering the cards
 * use: the highlight the query names, then highlights whose passage carries
 * it, then highlights that mention it only in the note or reading name.
 * Highlights of equal rank keep the order they arrived in. The Highlights
 * tab groups by reading, so ranking reorders within each reading's group
 * without breaking the grouping.
 *
 * @returns {{ highlights: Array, tokens: string[], total: number, active: boolean }}
 */
export function filterHighlights(highlights, query) {
  const tokens = tokenize(query);
  const all = highlights ?? [];
  if (tokens.length === 0) return { highlights: all, tokens, total: all.length, active: false };

  const matched = all
    .filter((entry) => highlightMatches(entry, tokens))
    .map((entry, index) => ({ entry, index, rank: rankHighlight(entry, tokens, query) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((row) => row.entry);

  return { highlights: matched, tokens, total: all.length, active: true };
}
