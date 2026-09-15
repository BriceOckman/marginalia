/**
 * Turning a model's reply into study items.
 *
 * Small and reasoning-tuned models make this messy in specific ways: they wrap
 * the JSON in prose or code fences, emit `<think>` blocks before it, or run out
 * of output tokens mid-object. Each of those is recoverable, and recovering is
 * much better than losing a page of highlights, so this is deliberately
 * forgiving — but never invents content that wasn't in the reply.
 *
 * Pure, so it can be unit-tested without Electron.
 */

/** Reasoning models emit their scratchpad in tags before the answer. */
export function stripReasoning(text) {
  return String(text ?? '')
    .replace(/<(think|thinking|reasoning|thought|scratchpad)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    // An unclosed opening tag means the reply was cut off inside the scratchpad.
    .replace(/<(think|thinking|reasoning|thought|scratchpad)\b[^>]*>[\s\S]*$/i, '')
    .trim();
}

/**
 * Close a JSON object that was truncated by an output-token limit, keeping
 * whatever complete entries it already contains.
 */
export function repairTruncatedJson(source) {
  let text = String(source ?? '').trim();
  if (!text.startsWith('{')) return null;

  // Drop a trailing partial token: an unterminated string, or a dangling comma.
  let quotes = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '"' && text[i - 1] !== '\\') quotes += 1;
  }
  if (quotes % 2 === 1) {
    text = text.slice(0, text.lastIndexOf('"'));
  }

  // Walk back to the last structurally complete element.
  const lastComplete = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (lastComplete === -1) return null;
  text = text.slice(0, lastComplete + 1);

  // Re-balance whatever is still open.
  const stack = [];
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' && text[i - 1] !== '\\') inString = !inString;
    if (inString) continue;
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  const closers = stack
    .reverse()
    .map((open) => (open === '{' ? '}' : ']'))
    .join('');

  return `${text.replace(/,\s*$/, '')}${closers}`;
}

function shape(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    subject: typeof parsed.subject === 'string' ? parsed.subject.trim() : '',
    vocabulary: Array.isArray(parsed.vocabulary) ? parsed.vocabulary : [],
    facts: Array.isArray(parsed.facts) ? parsed.facts : [],
  };
}

/* ------------------------------------------------------------------ */
/* Flashcards attached to facts                                        */
/* ------------------------------------------------------------------ */

/**
 * An answer is a compact explanation — one to three sentences — never a
 * paragraph, and never a bare "yes"/"no"/date/name (vocabulary covers those).
 */
export const MAX_ANSWER_WORDS = 70;
export const MAX_ANSWER_CHARS = 480;
export const MIN_ANSWER_WORDS = 3;
export const MAX_CARDS_PER_FACT = 4;

/** "Does history repeat itself?" — a question shaped for yes/no. */
const YES_NO_OPENER = /^(do|does|did|is|are|was|were|can|could|will|would|has|have|had|should|shall|may|might)\b/i;
/** "In what year…", "How many…", "What is the name…" — bare recall the vocabulary already covers. ("Who benefited, and why?" is still fine.) */
const BARE_RECALL = /^(in what year\b|what year\b|when did\b|when was\b|how many\b|how much\b|what is the (date|year|name)\b)/i;

/** "Why does it float?" — a question whose subject is a pronoun names nothing. */
const PRONOUN_SUBJECT = /^(why|how|what|where|when|who)\s+(does|do|did|is|are|was|were|can|could|would|will|has|have|had)\s+(it|they|he|she|this|that|these|those|one)\b/i;

const wordCount = (text) => text.split(/\s+/).filter(Boolean).length;
const flat = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Normalize one model-written card, enforcing the card principles
 * mechanically: a real, specific question that asks for understanding (not
 * yes/no, not bare recall), a compact explanation as the answer, and neither
 * one restating the other.
 *
 * @returns {{front:string, back:string}|null} null when the card is unusable
 */
export function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let front = String(raw.q ?? raw.question ?? raw.front ?? '')
    .replace(/^\s*(q|question)\s*[:.)-]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  let back = String(raw.a ?? raw.answer ?? raw.back ?? '')
    .replace(/^\s*(a|answer)\s*[:.)-]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,]+$/g, '')
    .trim();

  if (!front || !back) return null;
  if (!front.endsWith('?')) front = `${front.replace(/[.:]+$/g, '')}?`;
  if (wordCount(front) < 4) return null; // "Why?" is not a specific question
  if (YES_NO_OPENER.test(front)) return null; // shaped for yes/no
  if (PRONOUN_SUBJECT.test(front)) return null; // "it" names no subject
  if (BARE_RECALL.test(front)) return null; // a name, date or count: vocabulary's job
  if (/^(yes|no)\b/i.test(back)) return null;
  if (wordCount(back) < MIN_ANSWER_WORDS) return null; // "1884" is not an explanation
  if (wordCount(back) > MAX_ANSWER_WORDS || back.length > MAX_ANSWER_CHARS) return null;
  if (flat(front) === flat(back)) return null;
  // The answer is already inside the question.
  if (flat(back).length >= 4 && flat(front).includes(flat(back))) return null;

  return { front, back };
}

/**
 * Cards for one fact: normalized, deduplicated by question, capped.
 *
 * @param seen  a Set of flattened questions already used elsewhere in the unit
 */
export function cardsFromFact(fact, seen = new Set(), { max = MAX_CARDS_PER_FACT } = {}) {
  const out = [];
  let dropped = 0;
  for (const raw of Array.isArray(fact?.cards) ? fact.cards : []) {
    const card = normalizeCard(raw);
    if (!card) {
      dropped += 1;
      continue;
    }
    const key = flat(card.front);
    if (seen.has(key)) {
      dropped += 1;
      continue;
    }
    if (out.length >= max) {
      dropped += 1;
      continue;
    }
    seen.add(key);
    out.push(card);
  }
  return { cards: out, dropped };
}

/**
 * Facts with their cards: quotes normalized, cards validated against the
 * minimum information principle, deduplicated across the unit, and capped.
 */
export function collectFacts(rawFacts, { maxFacts = 6, maxCards = 3 } = {}) {
  const seen = new Set();
  let dropped = 0;
  let total = 0;
  const facts = [];
  for (const item of rawFacts ?? []) {
    const quote = String(item?.quote ?? item ?? '').trim();
    if (quote.length < 8) continue;
    const { cards, dropped: lost } = cardsFromFact(item, seen);
    dropped += lost;
    const room = Math.max(0, maxCards - total);
    const kept = cards.slice(0, room);
    dropped += cards.length - kept.length;
    total += kept.length;
    facts.push({ quote, cards: kept });
    if (facts.length >= maxFacts) break;
  }
  return { facts, droppedCards: dropped };
}

/**
 * Pull the study object out of a model reply.
 *
 * @param {string} text        the raw reply
 * @param {object} [options]
 * @param {boolean} [options.allowRepair]  attempt to salvage a truncated object
 * @returns {{vocabulary: Array, facts: Array, repaired?: boolean}}
 */
export function parseStudyJson(text, { allowRepair = true } = {}) {
  const raw = stripReasoning(text);
  if (!raw) throw new Error('The model returned an empty reply for the study pass.');

  const candidates = [];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1]);
  candidates.push(raw);

  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(raw.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const result = shape(JSON.parse(candidate.trim()));
      if (result) return result;
    } catch {
      /* try the next shape */
    }
  }

  // Nothing parsed cleanly. If it looks like a JSON object that got cut off
  // mid-flight, salvage the complete entries rather than losing the page.
  if (allowRepair && first !== -1) {
    const repaired = repairTruncatedJson(raw.slice(first));
    if (repaired) {
      try {
        const result = shape(JSON.parse(repaired));
        if (result && (result.vocabulary.length || result.facts.length)) {
          return { ...result, repaired: true };
        }
      } catch {
        /* fall through to the error below */
      }
    }
  }

  const preview = raw.replace(/\s+/g, ' ').slice(0, 140);
  throw new Error(`The model did not return valid JSON for the study pass. It replied: "${preview}…"`);
}
