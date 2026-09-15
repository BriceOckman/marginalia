/**
 * Not saying the same thing twice.
 *
 * Auto-study runs page by page, and each page is studied without any memory of
 * the last one, so the same subject comes back: "Super PAC" on page 4 and
 * "Super PACs" on page 9; four different questions all resting on "Asian
 * Americans are projected to be the largest immigrant group by 2055". Every
 * one is defensible on its own page and useless in the deck.
 *
 * The check has to be cheap — it runs before every card, on every page, with
 * no API budget of its own — so there are no embeddings and no model calls
 * here. Three stages, each cheaper than the one that follows:
 *
 *   1. an exact key on the normalised front, which catches singular/plural,
 *      case, articles and parenthetical glosses ("Super PACs" → "super pac");
 *   2. an inverted index from token to card, so a candidate is only ever
 *      scored against the handful of cards that share an uncommon word with
 *      it, never against the whole deck;
 *   3. token-set containment plus a shared *anchor* (a number or a long word),
 *      which is what catches four differently-worded cards about the same
 *      projection.
 *
 * Pure and unit-tested. The index is built once per page and thrown away.
 */
import { normalizeFront, contentTokens, anchorTokens } from './textkey.js';

/**
 * How much of the smaller card must appear in the larger one before they count
 * as the same topic. Tuned against the real failures: the 2055 cards land
 * around 0.7-0.9, while two genuinely different cards about one event
 * ("why did Cleveland lose 1888" vs "what does the parallel suggest") land
 * well below.
 */
export const TOPIC_THRESHOLD = 0.62;

/**
 * What an entry is, because unlike things must not be compared. A question
 * card is nearly always *contained* in the sentence it was written from, so
 * comparing a card against its own source quote would call every card a
 * duplicate of its own highlight.
 *
 *   term  — a vocabulary item: the name on the front, the definition behind it
 *   card  — a question card
 *   quote — a highlighted claim, which has no front at all
 */
export const KINDS = ['term', 'card', 'quote'];

/** A card's comparable shape: its key, its content tokens, its anchors. */
export function cardSignature({ front = '', back = '' } = {}) {
  const tokens = contentTokens(`${front} ${back}`);
  return {
    key: normalizeFront(front),
    tokens,
    anchors: anchorTokens(`${front} ${back}`),
  };
}

/** |A ∩ B| / |smaller|. Containment, not Jaccard: a short card can be wholly inside a long one. */
export function containment(a, b) {
  const small = a.size <= b.size ? a : b;
  const large = small === a ? b : a;
  if (small.size === 0) return 0;
  let shared = 0;
  for (const token of small) if (large.has(token)) shared += 1;
  return shared / small.size;
}

function sharedAnchors(a, b) {
  const out = [];
  for (const token of a) if (b.has(token)) out.push(token);
  return out;
}

/**
 * An index over the cards that already exist, built once per page.
 *
 * @param cards [{ id, front, back, kind }] — kind defaults to 'card'
 */
export function createDuplicateIndex(cards = [], { threshold = TOPIC_THRESHOLD } = {}) {
  /** normalised front -> entry */
  const byKey = new Map();
  /** token -> entries that contain it */
  const byToken = new Map();
  const entries = [];

  function add({ id = null, front = '', back = '', kind = 'card' } = {}) {
    const signature = cardSignature({ front, back });
    if (!signature.key && signature.tokens.size === 0) return null;

    const entry = { id, front, back, kind, ...signature };
    entries.push(entry);
    if (entry.key && !byKey.has(entry.key)) byKey.set(entry.key, entry);
    // Only anchors go in the inverted index: indexing every small word would
    // make "the page" a posting list with everything in it.
    for (const token of entry.anchors) {
      if (!byToken.has(token)) byToken.set(token, []);
      byToken.get(token).push(entry);
    }
    return entry;
  }

  for (const card of cards) add(card);

  /**
   * The existing card this one would repeat, or null.
   *
   * @returns {{reason:'same-term'|'same-topic', card, score?:number, shared?:string[]}|null}
   */
  function find({ front = '', back = '' } = {}, { kinds = KINDS } = {}) {
    const signature = cardSignature({ front, back });
    const wanted = new Set(kinds);

    const sameTerm = signature.key && byKey.get(signature.key);
    if (sameTerm && wanted.has(sameTerm.kind)) return { reason: 'same-term', card: sameTerm, score: 1 };

    // Gather only the cards that share an anchor — usually none, sometimes two
    // or three, never the whole deck.
    const seen = new Set();
    let best = null;
    for (const token of signature.anchors) {
      for (const candidate of byToken.get(token) ?? []) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        if (!wanted.has(candidate.kind)) continue;

        const shared = sharedAnchors(signature.anchors, candidate.anchors);
        if (shared.length === 0) continue;
        const score = containment(signature.tokens, candidate.tokens);
        if (score >= threshold && (!best || score > best.score)) {
          best = { reason: 'same-topic', card: candidate, score, shared };
        }
      }
    }
    return best;
  }

  return {
    add,
    find,
    /** True when this card would repeat something already here. */
    has: (card, options) => find(card, options) !== null,
    get size() {
      return entries.length;
    },
    /** The fronts already covered, newest last — for telling the model what to skip. */
    fronts: () => entries.map((entry) => entry.front).filter(Boolean),
  };
}

/**
 * The list of already-covered subjects to send with the next page's request,
 * so the model spends its few cards on something new rather than proposing
 * repeats for us to throw away. Shortest fronts first are the most reusable
 * (they are the terms); capped so the prompt stays small.
 */
export function coveredSubjects(cards = [], { limit = 60, maxLength = 60 } = {}) {
  const seen = new Set();
  const out = [];
  // Later pages matter more than the first ones, so walk backwards.
  for (let i = cards.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const front = String(cards[i]?.front ?? '').replace(/\s+/g, ' ').trim();
    if (!front || front.length > maxLength) continue;
    const key = normalizeFront(front);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(front);
  }
  return out.reverse();
}
