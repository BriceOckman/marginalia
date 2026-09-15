/**
 * Normalising study text into comparable keys and token sets.
 *
 * Shared by flashcard consolidation (a folder-level, model-assisted pass) and
 * by the cheap duplicate check that runs while auto-study is writing cards.
 * Everything here is pure string work — no model calls, no embeddings.
 */

/** Irregular plurals that actually turn up in academic reading. */
const IRREGULAR = new Map([
  ['criteria', 'criterion'],
  ['phenomena', 'phenomenon'],
  ['indices', 'index'],
  ['matrices', 'matrix'],
  ['appendices', 'appendix'],
  ['axes', 'axis'],
]);

/** Cheap singularisation: enough for study terms, no linguistics. */
export function singularize(word) {
  if (word.length <= 3) return word;
  if (IRREGULAR.has(word)) return IRREGULAR.get(word);
  if (/(ss|us|is)$/.test(word)) return word;
  if (/ies$/.test(word)) return `${word.slice(0, -3)}y`;
  // "classes", "processes" -> "class", "process"
  if (/sses$/.test(word)) return word.slice(0, -2);
  // Greek/Latin -sis plurals: "analyses" -> "analysis", "theses" -> "thesis"
  if (/[aeiouy]ses$/.test(word)) return `${word.slice(0, -3)}sis`;
  if (/(ches|shes|xes|zes)$/.test(word)) return word.slice(0, -2);
  if (/s$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Lowercase, de-accent, drop parenthetical glosses and punctuation. */
export function flatten(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    // Drop a parenthetical gloss or acronym: "gross domestic product (GDP)".
    .replace(/\s*[([{][^)\]}]*[)\]}]\s*/g, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The key two card fronts must share to count as certainly the same card.
 * "The Social Contracts," and "social contract" both become "social contract";
 * so do "Super PAC" and "Super PACs".
 */
export function normalizeFront(front) {
  const words = flatten(front)
    .split(' ')
    .filter((word) => word && !['the', 'a', 'an'].includes(word))
    .map(singularize);

  return words.join(' ');
}

/**
 * Words too common to say anything about what a card is about. Kept short on
 * purpose: this is a stop list for *topic* comparison, not for search.
 */
export const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'than', 'that', 'this', 'these', 'those',
  'of', 'in', 'on', 'at', 'to', 'for', 'from', 'by', 'with', 'without', 'into', 'over', 'under',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'do', 'does', 'did', 'done',
  'has', 'have', 'had', 'having', 'can', 'could', 'will', 'would', 'shall', 'should', 'may',
  'might', 'must', 'it', 'its', 'they', 'them', 'their', 'he', 'she', 'his', 'her', 'we', 'our',
  'you', 'your', 'i', 'as', 'so', 'not', 'no', 'what', 'which', 'who', 'whom', 'whose', 'when',
  'where', 'why', 'how', 'because', 'about', 'more', 'most', 'less', 'least', 'much', 'many',
  'some', 'any', 'all', 'each', 'both', 'other', 'another', 'such', 'only', 'also', 'very',
  'there', 'here', 'one', 'two', 'up', 'out', 'off', 'still', 'even', 'make', 'makes', 'made',
  'use', 'used', 'using', 'call', 'called', 'say', 'says', 'said', 'according', 'text', 'passage',
  'reading', 'author', 'page', 'chapter', 'section', 'example', 'first', 'second', 'third',
]);

/**
 * The content words of a phrase: stop words removed, everything singularised,
 * one-character tokens dropped. Numbers are kept verbatim — a year is often
 * the most identifying thing a card has.
 */
export function contentTokens(text) {
  const out = new Set();
  for (const raw of flatten(text).split(/[\s-]+/)) {
    if (!raw) continue;
    if (/^\d+$/.test(raw)) {
      out.add(raw);
      continue;
    }
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    out.add(singularize(raw));
  }
  return out;
}

/**
 * The tokens that pin a claim to its subject: numbers (years, percentages,
 * counts) and the longer content words. Two cards that share no anchor are
 * about different things however many small words they have in common.
 */
export function anchorTokens(text) {
  const out = new Set();
  for (const token of contentTokens(text)) {
    if (/\d/.test(token) || token.length >= 6) out.add(token);
  }
  return out;
}
