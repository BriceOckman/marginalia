/**
 * Turning a model's reply into usable multiple-choice questions.
 *
 * Same forgiveness as the study pass (fences, prose, `<think>` blocks,
 * truncation), plus validation that actually matters for a quiz: there must be
 * one and only one correct choice, the choices must be distinct, and the
 * correct answer must be identifiable. A question that fails any of that is
 * dropped rather than shown — a quiz with two right answers is worse than a
 * shorter quiz.
 *
 * Pure, so all of it is unit-tested.
 */
import { stripReasoning, repairTruncatedJson } from './studyjson.js';

export const MIN_CHOICES = 3;
export const MAX_CHOICES = 6;

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

const flatten = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Normalize one raw question. Returns null when it cannot be trusted.
 *
 * The correct answer is matched by its *text* rather than an index, because
 * models miscount indices far more often than they mistype a choice. An
 * explicit index is accepted as a fallback.
 */
export function normalizeQuestion(raw, { unitKey = null, unitLabel = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;

  const prompt = firstString(raw.question, raw.prompt, raw.stem);
  if (prompt.length < 8) return null;

  const rawChoices = Array.isArray(raw.choices)
    ? raw.choices
    : Array.isArray(raw.options)
      ? raw.options
      : Array.isArray(raw.answers)
        ? raw.answers
        : null;
  if (!rawChoices) return null;

  const choices = rawChoices
    .map((choice) =>
      typeof choice === 'string' ? choice.trim() : firstString(choice?.text, choice?.label, choice?.choice)
    )
    // Models like to prefix "A) " / "1. "; strip it so choices compare cleanly.
    .map((choice) => choice.replace(/^\s*(?:[A-Ha-h][).:]|\(?[1-9][).:])\s+/, '').trim())
    .filter(Boolean);

  if (choices.length < MIN_CHOICES || choices.length > MAX_CHOICES) return null;

  const seen = new Set();
  for (const choice of choices) {
    const key = flatten(choice);
    if (seen.has(key)) return null; // duplicate choices make the answer ambiguous
    seen.add(key);
  }

  let answerIndex = -1;

  const answerText = firstString(raw.answer, raw.correct, raw.correctAnswer, raw.correct_answer);
  if (answerText) {
    const cleaned = answerText.replace(/^\s*(?:[A-Ha-h][).:]|\(?[1-9][).:])\s+/, '').trim();
    answerIndex = choices.findIndex((choice) => flatten(choice) === flatten(cleaned));

    // A bare letter or number ("B", "2") refers to a position.
    if (answerIndex === -1 && /^[A-Ha-h]$/.test(cleaned)) {
      answerIndex = cleaned.toUpperCase().charCodeAt(0) - 65;
    }
    if (answerIndex === -1 && /^[1-9]$/.test(cleaned)) {
      answerIndex = Number(cleaned) - 1;
    }
  }

  if (answerIndex === -1) {
    const explicit = raw.answerIndex ?? raw.answer_index ?? raw.correctIndex;
    if (Number.isInteger(explicit)) answerIndex = explicit;
  }

  if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= choices.length) return null;

  return {
    prompt,
    choices,
    answerIndex,
    explanation: firstString(raw.explanation, raw.rationale, raw.why) || null,
    basedOn: firstString(raw.basedOn, raw.based_on, raw.source, raw.note) || null,
    unitKey,
    unitLabel,
  };
}

/** Deterministic Fisher–Yates, so shuffling is testable. */
export function shuffle(items, random = Math.random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Shuffle a question's choices, keeping `answerIndex` pointing at the same
 * text. Models overwhelmingly put the correct answer first, which would make
 * the quiz trivially guessable.
 */
export function shuffleChoices(question, random = Math.random) {
  const correct = question.choices[question.answerIndex];
  const choices = shuffle(question.choices, random);
  return { ...question, choices, answerIndex: choices.indexOf(correct) };
}

/**
 * Parse a quiz reply into validated questions.
 *
 * @returns {{questions: Array, dropped: number, repaired: boolean}}
 */
export function parseQuizJson(text, { unitKey = null, unitLabel = null } = {}) {
  const raw = stripReasoning(text);
  if (!raw) throw new Error('The model returned an empty reply for the quiz.');

  const candidates = [];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1]);
  candidates.push(raw);
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(raw.slice(first, last + 1));

  let parsed = null;
  let repaired = false;

  for (const candidate of candidates) {
    try {
      parsed = JSON.parse(candidate.trim());
      break;
    } catch {
      /* next shape */
    }
  }

  if (!parsed && first !== -1) {
    const patched = repairTruncatedJson(raw.slice(first));
    if (patched) {
      try {
        parsed = JSON.parse(patched);
        repaired = true;
      } catch {
        /* fall through */
      }
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    const preview = raw.replace(/\s+/g, ' ').slice(0, 140);
    throw new Error(`The model did not return valid JSON for the quiz. It replied: "${preview}…"`);
  }

  const list = Array.isArray(parsed.questions)
    ? parsed.questions
    : Array.isArray(parsed)
      ? parsed
      : [];

  const questions = [];
  let dropped = 0;
  const promptsSeen = new Set();

  for (const item of list) {
    const question = normalizeQuestion(item, { unitKey, unitLabel });
    if (!question) {
      dropped += 1;
      continue;
    }
    const key = flatten(question.prompt);
    if (promptsSeen.has(key)) {
      dropped += 1;
      continue;
    }
    promptsSeen.add(key);
    questions.push(question);
  }

  return { questions, dropped, repaired };
}
