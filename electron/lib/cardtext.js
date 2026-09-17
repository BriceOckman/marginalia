/**
 * Quality checks for the back of a flashcard.
 *
 * A card back has to stand on its own weeks later, in Anki, away from the
 * document. "In this reading, the social contract is discussed as…" fails that
 * test: it points at a source instead of saying what the thing is. So backs
 * that talk *about* the reading rather than about the subject are rejected and
 * asked for again.
 *
 * Pure, so it is unit-tested directly.
 */

/** Phrases that mean the model described the source instead of the subject. */
const SELF_REFERENTIAL = [
  /\b(?:this|the|that|our|the current)\s+(?:reading|text|passage|document|chapter|excerpt|article|selection|paper|page|book|author|writer|source)\b/i,
  /\b(?:according to|as stated in|as described in|as mentioned in|as discussed in|as noted in|as used in|referred to in)\b/i,
  /\bthe (?:author|writer|text|passage)\s+(?:says|states|argues|notes|describes|mentions|explains|defines)\b/i,
  /^\s*(?:in|per)\s+(?:this|the)\b/i,
  /\b(?:here|in context),?\s+(?:it|this|the term)\s+(?:means|refers to)\b/i,
];

export function isSelfReferential(text) {
  const value = String(text ?? '');
  return SELF_REFERENTIAL.some((pattern) => pattern.test(value));
}

/** Which phrase tripped it, for a clearer retry instruction. */
export function selfReferentialMatch(text) {
  const value = String(text ?? '');
  for (const pattern of SELF_REFERENTIAL) {
    const match = pattern.exec(value);
    if (match) return match[0].trim();
  }
  return null;
}

/** Tidy scaffolding models like to add around an answer. */
export function cleanCardBack(text) {
  return String(text ?? '')
    .trim()
    .replace(/^(?:answer|back|definition|a)\s*[:\-—]\s*/i, '')
    .replace(/^["“](.*)["”]$/s, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A back is read in a few seconds: one sentence of definition, at most one
 * more carrying a fact. This is the backstop on that, not the rule itself —
 * the prompt asks for the shape, and a reply that overruns it this badly was
 * rambling rather than being thorough, so it is worth one retry.
 *
 * Deliberately loose: three sentences pass, four do not. An abbreviation
 * ("r. 1199–1216", "adenine vs. thymine") must not read as a sentence end, so
 * a full stop only counts when what follows looks like a new sentence.
 */
export const MAX_BACK_WORDS = 55;
export const MAX_BACK_SENTENCES = 3;

export function countSentences(back) {
  const value = cleanCardBack(back);
  if (!value) return 0;
  const withoutAbbreviations = value.replace(/\b(?:[A-Za-z]|r|c|ca|cf|e\.g|i\.e|vs|approx|no|fig|ed|pp?)\.\s*/g, ' ');
  const enders = withoutAbbreviations.match(/[.!?](?=\s+[A-Z(“"']|\s*$)/g);
  return Math.max(1, enders?.length ?? 1);
}

export function isConcise(back) {
  const value = cleanCardBack(back);
  if (!value) return true;
  const words = value.split(/\s+/).filter(Boolean).length;
  return words <= MAX_BACK_WORDS && countSentences(value) <= MAX_BACK_SENTENCES;
}

/**
 * Is this back substantive enough to be worth keeping? Guards against
 * "A type of government." and against merely echoing the front.
 */
export function isSubstantive(back, front) {
  const value = cleanCardBack(back);
  if (value.length < 25) return false;

  const flat = (text) =>
    String(text ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  const flatBack = flat(value);
  const flatFront = flat(front);
  if (!flatFront) return true;
  if (flatBack === flatFront) return false;
  // A back that is just the front plus a couple of words says nothing.
  return flatBack.replace(flatFront, '').trim().split(/\s+/).filter(Boolean).length >= 4;
}
