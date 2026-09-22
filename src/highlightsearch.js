/**
 * Keyword search over folder highlights. Every word you type has to appear
 * somewhere on the highlight — its passage text, its note (if it has one),
 * or the reading's name — in any order, ignoring case and accents.
 * "contract locke" finds a passage about the social contract inside a
 * reading called "Locke, Second Treatise".
 *
 * Entries are `{ annotation, reading, passage, note, readingName }`. The
 * annotation and reading ride along so the Highlights tab can keep its
 * per-reading grouping and open-on-click. Pure; unit-tested.
 */

import { fold, tokenize } from './cardsearch.js';

function haystack(entry) {
  return fold([entry.passage, entry.note, entry.readingName].filter(Boolean).join(' \n '));
}

export function highlightMatches(entry, tokens) {
  if (tokens.length === 0) return true;
  const text = haystack(entry);
  return tokens.every((token) => text.includes(token));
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
