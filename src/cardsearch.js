/**
 * Keyword search over flashcards. Every word you type has to appear somewhere
 * on the card — front, back, source or tags — in any order, ignoring case
 * and accents. "contract locke" finds a card whose front is "Social contract"
 * and whose back mentions Locke.
 *
 * Pure; unit-tested.
 */

export function fold(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
}

export function tokenize(query) {
  return fold(query)
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

function haystack(card) {
  return fold(
    [card.front, card.back, card.source, ...(card.tags ?? []), card.readingName].filter(Boolean).join(' \n ')
  );
}

export function cardMatches(card, tokens) {
  if (tokens.length === 0) return true;
  const text = haystack(card);
  return tokens.every((token) => text.includes(token));
}

/**
 * How well a card answers the query, smaller being better:
 *
 *   0  its front IS the query — you typed the name of the card you wanted
 *   1  the front contains every word you typed
 *   2  the match is somewhere else: the back, the source, a tag
 *
 * Ranking rather than filtering: the same cards are found either way, so a
 * card that only mentions the word in its back is still there, below the card
 * the word names. Pure.
 */
export function matchRank(card, tokens, query = '') {
  if (tokens.length === 0) return 2;
  const front = fold(card?.front);
  const wanted = fold(query).trim();
  if (wanted && front === wanted) return 0;
  return tokens.every((token) => front.includes(token)) ? 1 : 2;
}

/**
 * Cards that match, best answer first: the card the query names, then cards
 * whose front carries it, then cards that mention it elsewhere. Cards of equal
 * rank keep the order they came in, which is the list's own (newest first).
 *
 * @returns {{ cards: Array, tokens: string[], total: number, active: boolean }}
 */
export function filterCards(cards, query) {
  const tokens = tokenize(query);
  const all = cards ?? [];
  if (tokens.length === 0) return { cards: all, tokens, total: all.length, active: false };

  const matched = all
    .filter((card) => cardMatches(card, tokens))
    .map((card, index) => ({ card, index, rank: matchRank(card, tokens, query) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.card);

  return { cards: matched, tokens, total: all.length, active: true };
}

/**
 * Split text into segments so the UI can wrap the matching parts in <mark>.
 * Works on the folded text so accents don't shift the offsets: the segments
 * are cut from the original string using the same indices, which holds
 * because folding never changes string length for the characters it touches
 * except by removing combining marks — so a fallback to the original is used
 * whenever lengths disagree.
 *
 * @returns {Array<{text:string, hit:boolean}>}
 */
export function markSegments(text, tokens) {
  const source = String(text ?? '');
  if (!source || tokens.length === 0) return [{ text: source, hit: false }];

  const folded = fold(source);
  if (folded.length !== source.length) return [{ text: source, hit: false }];

  const flags = new Array(source.length).fill(false);
  for (const token of tokens) {
    let from = 0;
    while (from <= folded.length - token.length) {
      const at = folded.indexOf(token, from);
      if (at === -1) break;
      for (let i = at; i < at + token.length; i += 1) flags[i] = true;
      from = at + Math.max(1, token.length);
    }
  }

  const segments = [];
  let start = 0;
  for (let i = 1; i <= source.length; i += 1) {
    if (i === source.length || flags[i] !== flags[start]) {
      segments.push({ text: source.slice(start, i), hit: flags[start] });
      start = i;
    }
  }
  return segments;
}

/**
 * Newest first, which is the order the Flashcards tab shows: a card you just
 * made is at the top, where you are already looking, rather than at the end of
 * a deck of ninety.
 *
 * Stored order is chronological and stays that way — this is a view, so the
 * .apkg export and everything that reads the sidecar are untouched. Cards are
 * ordered by when they were created; ties (a study pass writing a page's
 * terms in one go, or a card saved before createdAt was recorded) keep their
 * stored order, reversed, so a page's terms stay together and in step with the
 * rest of the list.
 *
 * Pure; unit-tested.
 */
export function newestFirst(cards) {
  return (cards ?? [])
    .map((card, index) => ({ card, index }))
    .sort((a, b) => {
      const at = Date.parse(a.card?.createdAt ?? '');
      const bt = Date.parse(b.card?.createdAt ?? '');
      if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at;
      return b.index - a.index;
    })
    .map((entry) => entry.card);
}
