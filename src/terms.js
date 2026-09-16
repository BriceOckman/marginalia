/**
 * Known terms: words that already have a flashcard, marked wherever they
 * turn up again in the text so their definition is one hover away.
 *
 * These markers are a live overlay, never stored. They are recomputed from
 * the flashcards each time a page is painted, so deleting a card removes
 * its markers, they never appear in Notes, and they never feed a quiz.
 *
 * A term counts as known if it has a card in the open reading, or in any
 * reading that shares a folder with it — the point is that a word met in
 * week two is still explained in week nine.
 *
 * Pure; unit-tested.
 */
import { findAllPhrases } from './anchor/text.js';

/** Fronts longer than this are passages, not terms, and are not searched for. */
export const MAX_TERM_LENGTH = 60;
export const MAX_TERM_WORDS = 6;
export const MIN_TERM_LENGTH = 3;

/** Cheap words that would light up every line if a card were ever made of them. */
const STOP = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were', 'not', 'but',
  'have', 'has', 'had', 'you', 'your', 'they', 'their', 'its', 'one', 'two', 'all', 'any',
  'can', 'may', 'will', 'into', 'than', 'then', 'when', 'what', 'which', 'who', 'how',
]);

export function normalizeTerm(front) {
  return String(front ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.:;,!?]+$/g, '')
    .trim();
}

export function termKey(front) {
  return normalizeTerm(front)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
}

/** Is this card front a term worth marking, rather than a highlighted passage? */
export function isMarkableTerm(front) {
  // A question is a fact card's front, not a term to look for in the text.
  if (/\?\s*$/.test(String(front ?? ''))) return false;
  const term = normalizeTerm(front);
  if (term.length < MIN_TERM_LENGTH || term.length > MAX_TERM_LENGTH) return false;
  if (term.split(' ').length > MAX_TERM_WORDS) return false;
  if (!/[\p{L}\p{N}]/u.test(term)) return false;
  if (STOP.has(termKey(term))) return false;
  return true;
}

/**
 * Build the term list from the open reading's cards plus the cards of every
 * reading that shares a folder with it. The open reading's own card wins a
 * tie, then the first folder reading that defines the term.
 *
 * @param local           the open reading's flashcards
 * @param localReading    { id, name }
 * @param folderReadings  [{ id, name, flashcards }] from every folder the
 *                        reading belongs to (the reading itself may be
 *                        among them; it is skipped)
 * @returns {Array<{key, front, back, cardId, readingId, readingName, local}>}
 */
export function buildTermIndex({ local = [], localReading = null, folderReadings = [] } = {}) {
  const byKey = new Map();

  const add = (card, reading, isLocal) => {
    if (!isMarkableTerm(card.front)) return;
    const key = termKey(card.front);
    const existing = byKey.get(key);
    if (existing && (existing.local || !isLocal)) {
      // Keep the first definition seen, but a local card outranks a folder one.
      return;
    }
    byKey.set(key, {
      key,
      front: normalizeTerm(card.front),
      back: String(card.back ?? '').trim(),
      cardId: card.id,
      readingId: reading?.id ?? null,
      readingName: reading?.name ?? '',
      local: isLocal,
    });
  };

  for (const card of local) add(card, localReading, true);
  for (const reading of folderReadings) {
    if (localReading && reading.id === localReading.id) continue;
    for (const card of reading.flashcards ?? []) add(card, reading, false);
  }

  // Longest first, so "social contract theory" claims its span before
  // "social contract" can.
  return [...byKey.values()].sort((a, b) => b.front.length - a.front.length || a.front.localeCompare(b.front));
}

const overlaps = (a, b) => a.start < b.end && b.start < a.end;

/**
 * Hover priority when several highlights cover the same word: a highlight
 * linked to a vocabulary card outranks the reader's own highlights, which
 * outrank auto/background-study highlights — so a vocab definition is never
 * buried under other marks on the same word. Returns the winning annotation,
 * or null when there is nothing to choose from.
 */
export function pickHoverWinner(annotations, cards = [], terms = []) {
  let winner = null;
  let best = Infinity;
  for (const annotation of annotations) {
    if (!annotation) continue;
    const card = cards.find((item) => item.annotationId === annotation.id);
    const rank =
      card && terms.some((term) => term.cardId === card.id)
        ? 0 // blue: a newly defined vocab word
        : (annotation.tags ?? []).includes('auto')
          ? 2 // auto/background study
          : 1; // the reader's own highlight
    if (rank < best) {
      best = rank;
      winner = annotation;
    }
  }
  return winner;
}

/**
 * Which definition a blue (stored) highlight should show on hover, if any.
 *
 * The card created from the highlight wins — it is the word's own
 * definition. Otherwise the highlight's text may itself match a known term
 * (e.g. a word highlighted by hand that already has a card from elsewhere).
 * Fact cards and passages never enter the term index, so hovering those
 * highlights shows nothing.
 *
 * @param annotation  the stored highlight, or null/undefined
 * @param cards       the reading's flashcards
 * @param terms       from buildTermIndex
 * @returns the term for showTermTip, or null
 */
export function highlightTerm(annotation, cards = [], terms = []) {
  if (!annotation) return null;
  const linked = cards.find((card) => card.annotationId === annotation.id);
  if (linked) return terms.find((term) => term.cardId === linked.id) ?? null;
  const key = termKey(annotation.selector?.exact ?? '');
  if (!key) return null;
  return terms.find((term) => term.key === key) ?? null;
}

/**
 * Where the known terms appear in a scope's text, skipping anything already
 * covered by a highlight (the blue first-occurrence highlight stays blue) and
 * never letting two markers overlap.
 *
 * @param text      the scope's text
 * @param terms     from buildTermIndex
 * @param occupied  [{start,end}] ranges of the highlights on this scope
 * @returns {Array<{start,end,term}>} in text order
 */
export function termOccurrences(text, terms, occupied = [], { maxPerTerm = 20 } = {}) {
  const claimed = [...occupied];
  const out = [];

  for (const term of terms) {
    let placed = 0;
    for (const hit of findAllPhrases(text, term.front)) {
      if (placed >= maxPerTerm) break;
      if (claimed.some((range) => overlaps(range, hit))) continue;
      claimed.push(hit);
      out.push({ ...hit, term });
      placed += 1;
    }
  }

  return out.sort((a, b) => a.start - b.start);
}
