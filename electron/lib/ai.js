import { getApiKey, getSettings } from './settings.js';
import { parseStudyJson, collectFacts } from './studyjson.js';
import { studyPrompt, STUDY_SYSTEM } from './prompts/anki.js';
import { normalizeVocabKind } from './prompts/vocab.js';
import { filterVocabulary, filterFacts } from './relevance.js';
import { parseQuizJson, shuffleChoices } from './quizjson.js';
import { cleanCardBack, selfReferentialMatch, isSubstantive } from './cardtext.js';
import { parseGroupsJson, parseMergedCard } from './groupjson.js';
import {
  chatCompletion,
  fetchModels,
  createGate,
  DEFAULT_TIMEOUT_MS,
} from './openrouter.js';

/**
 * Prompts and settings glue. The transport — timeouts, retries, pacing and
 * the reasoning-budget recoveries — lives in openrouter.js, which is free of
 * Electron imports so it can be unit-tested.
 */

// One gate for the whole process: every model call queues behind it.
const gate = createGate();

/** Keep requests inside a sane budget; summaries do not need the whole book verbatim. */
function clamp(text, limit) {
  const value = String(text ?? '');
  if (value.length <= limit) return value;
  const head = value.slice(0, Math.floor(limit * 0.7));
  const tail = value.slice(-Math.floor(limit * 0.25));
  return `${head}\n\n[… ${value.length - head.length - tail.length} characters omitted …]\n\n${tail}`;
}

async function chat({ system, messages, maxTokens = 1600, label = 'request', reasoningEffort }) {
  const settings = getSettings();
  return chatCompletion({
    apiKey: getApiKey(),
    model: settings.model,
    system,
    messages,
    maxTokens,
    label,
    reasoningEffort: reasoningEffort ?? settings.reasoningEffort ?? 'none',
    timeoutMs: settings.requestTimeoutMs || DEFAULT_TIMEOUT_MS,
    gate,
  });
}

async function complete({ system, user, maxTokens, label, reasoningEffort }) {
  return chat({ system, messages: [{ role: 'user', content: user }], maxTokens, label, reasoningEffort });
}

export async function listModels() {
  return fetchModels({ apiKey: getApiKey() });
}

const READER_SYSTEM =
  'You are a careful reading assistant. You help a student understand a document they are ' +
  'reading. Be accurate and concrete, prefer the document\'s own terminology, and never ' +
  'invent facts that are not in the provided text. If the excerpt is too fragmentary to ' +
  'answer, say so plainly.';

export async function summarizeOverview({ title, text, docType }) {
  const { maxContextChars } = getSettings();
  const user = [
    `Document title: ${title}`,
    `Format: ${docType}`,
    '',
    'Write a compact orientation summary of the document below. Use exactly this structure:',
    '',
    '## In one paragraph',
    'Three to five sentences on what this document is and what it argues or covers.',
    '',
    '## Key points',
    'Four to seven bullets, each one line, covering the substantive claims or findings.',
    '',
    '## Key terms',
    'Three to eight bullets of the form `**term** — short gloss`, for vocabulary a reader ' +
      'would need to follow this text. Only terms that actually appear in it.',
    '',
    '---',
    '',
    clamp(text, maxContextChars),
  ].join('\n');

  return complete({ system: READER_SYSTEM, user, maxTokens: 1600, label: 'overview' });
}

/**
 * Map step of the whole-document summary: condense one chunk into dense notes.
 * Long documents are summarized chunk-by-chunk and then synthesized, because a
 * single prompt containing 20 pages gets skimmed — small models in particular
 * lean hard on whatever came first.
 */
export async function digestChunk({ docTitle, label, text }) {
  const user = [
    `Document: ${docTitle}`,
    `Excerpt: ${label}`,
    '',
    'Condense THIS EXCERPT ONLY into dense notes. Output:',
    '- up to 8 bullets covering its substantive content (claims, findings, definitions, numbers)',
    '- then a line `TERMS:` followed by a comma-separated list of any technical terms it introduces',
    '',
    'Cover the whole excerpt evenly, including its final paragraphs. Be terse; no preamble.',
    '',
    '---',
    '',
    clamp(text, 30000),
  ].join('\n');

  const result = await complete({
    system: READER_SYSTEM,
    user,
    maxTokens: 700,
    label: `digest ${label}`,
  });
  return { label, text: result.text, model: result.model, usage: result.usage };
}

/** Reduce step: build the overview from per-chunk digests covering every page. */
export async function overviewFromDigests({ title, docType, digests }) {
  const body = digests.map((digest) => `### ${digest.label}\n${digest.text}`).join('\n\n');
  const user = [
    `Document title: ${title}`,
    `Format: ${docType}`,
    '',
    `Below are notes covering the ENTIRE document, in order (${digests.length} excerpts: ` +
      `${digests[0]?.label} through ${digests[digests.length - 1]?.label}).`,
    'Write one orientation summary of the whole document from them. Use exactly this structure:',
    '',
    '## In one paragraph',
    'Three to five sentences on what this document is and what it argues or covers, end to end.',
    '',
    '## Key points',
    'Five to nine bullets, each one line. Draw from across ALL the excerpts, not just the early ones.',
    '',
    '## Key terms',
    'Four to ten bullets of the form `**term** — short gloss`, taken from the TERMS lines.',
    '',
    'Do not mention the excerpts, notes, or this instruction.',
    '',
    '---',
    '',
    clamp(body, Math.max(20000, getSettings().maxContextChars)),
  ].join('\n');

  return complete({ system: READER_SYSTEM, user, maxTokens: 1800, label: 'overview synthesis' });
}

export async function summarizeSection({ title, sectionTitle, text }) {
  const { maxContextChars } = getSettings();
  const user = [
    `Document: ${title}`,
    `Section: ${sectionTitle}`,
    '',
    'Summarize just this section in 3-6 sentences, then list up to four bullets of the ' +
      'specific points it makes. Stay within what the section actually says.',
    '',
    '---',
    '',
    clamp(text, Math.min(maxContextChars, 60000)),
  ].join('\n');

  return complete({ system: READER_SYSTEM, user, maxTokens: 900, label: 'section summary' });
}

/**
 * Passage-scoped Q&A. `history` is prior turns for this passage so follow-up
 * questions keep their thread.
 */
export async function explain({ docTitle, passage, question, history = [] }) {
  const settings = getSettings();
  const messages = [];

  messages.push({
    role: 'user',
    content: [
      `I am reading "${docTitle}". Here is the passage I need help with:`,
      '',
      '"""',
      clamp(passage, Math.min(settings.maxContextChars, 40000)),
      '"""',
      '',
      question ||
        'Explain this passage. What is it actually saying, what background do I need, and ' +
          'where do people usually get confused?',
    ].join('\n'),
  });

  for (const turn of history) {
    messages.push({ role: turn.role, content: turn.content });
  }

  if (history.length > 0 && question) {
    messages.push({ role: 'user', content: question });
  }

  return chat({
    system:
      READER_SYSTEM +
      ' Explain at the level of a smart reader new to this subject. Lead with the direct ' +
      'answer, then unpack it. Keep it under roughly 300 words unless the question needs more.',
    messages,
    maxTokens: 1400,
    label: 'explanation',
  });
}

/**
 * Auto-study one unit of text (a PDF page or an HTML section): vocabulary
 * worth a term card, and the facts worth a highlight — each fact carrying the
 * Q/A flashcards it supports, written to the Anki prompt in prompts/anki.js.
 * Spans must be verbatim so the renderer can anchor them and link each card
 * to its sentence. With more cards proposed than the cap allows, the first
 * facts win: the model was asked to put the most important first.
 */
/** A sanity ceiling only: vocabulary is otherwise uncapped, but a runaway reply is not a page. */
const VOCAB_CEILING = 60;

export async function extractStudyItems({
  docTitle,
  unitLabel,
  text,
  maxVocab = null,
  maxFacts = 6,
  maxCards,
  covered = [],
}) {
  const settings = getSettings();
  const cardCap = Math.max(0, Number(maxCards ?? settings.autoStudyMaxCards ?? 3));
  const user = studyPrompt({
    docTitle,
    unitLabel,
    text: clamp(text, 24000),
    maxVocab,
    maxFacts,
    maxCards: cardCap,
    covered,
  });
  const system = STUDY_SYSTEM;

  // Extraction, not deliberation: reasoning here only competes for the budget.
  const result = await complete({
    system,
    user,
    maxTokens: 6000,
    label: `study ${unitLabel}`,
    reasoningEffort: 'none',
  });

  let items;
  let repaired = false;
  let retried = false;
  try {
    const parsed = parseStudyJson(result.text);
    items = parsed;
    repaired = Boolean(parsed.repaired);
  } catch (err) {
    // Small models often need one firm nudge to drop the prose and the fences.
    retried = true;
    const second = await complete({
      system,
      user: `${user}\n\nIMPORTANT: your previous reply was not valid JSON. Reply with the JSON object ONLY — it must start with { and end with }.`,
      maxTokens: 6000,
      label: `study ${unitLabel} (retry)`,
      reasoningEffort: 'none',
    });
    try {
      const parsed = parseStudyJson(second.text);
      items = parsed;
      repaired = Boolean(parsed.repaired);
    } catch (retryErr) {
      throw new Error(
        `${result.model} could not produce valid study JSON for ${unitLabel}. ` +
          `${retryErr.message} Very small models often fail this step — try a larger one in Settings.`
      );
    }
  }
  const subject = items.subject ?? '';

  // The reading's own subject decides what belongs: a publisher's imprint and
  // a film named in passing are not vocabulary in a politics chapter.
  const proposed = items.vocabulary
    .map((item) => ({
      term: String(item?.term ?? '').trim(),
      kind: normalizeVocabKind(item?.kind),
      definition: String(item?.definition ?? '').trim(),
    }))
    .filter((item) => item.term && item.definition);
  const vocabulary = filterVocabulary(proposed, { subject });

  const collected = collectFacts(items.facts, { maxFacts, maxCards: cardCap });
  const facts = filterFacts(collected.facts);

  return {
    model: result.model,
    usage: result.usage,
    truncated: result.finishReason === 'length' || repaired,
    repaired,
    retried,
    subject,
    vocabulary: vocabulary.kept.slice(0, maxVocab ?? VOCAB_CEILING),
    facts: facts.kept,
    droppedCards: collected.droppedCards,
    offSubject: [...vocabulary.dropped, ...facts.dropped],
  };
}


/**
 * Write multiple-choice questions for ONE unit of the reading, grounded in the
 * notes taken there. One request per unit is what guarantees the quiz touches
 * every part of the document: asking a single prompt to cover twelve pages
 * reliably skews towards the first two.
 *
 * @param notes [{ text, note, kind }] the highlights/notes from this unit
 */
export async function generateQuizQuestions({ docTitle, unitKey, unitLabel, notes, count }) {
  const wanted = Math.max(1, Math.floor(count));
  const material = notes
    .map((item, index) => {
      const lines = [`${index + 1}. [${item.kind ?? 'note'}] "${clamp(item.text, 600)}"`];
      if (item.note) lines.push(`   note: ${clamp(item.note, 600)}`);
      return lines.join('\n');
    })
    .join('\n');

  const user = [
    `Document: ${docTitle}`,
    `Part of the reading: ${unitLabel}`,
    '',
    `Write exactly ${wanted} multiple-choice question${wanted === 1 ? '' : 's'} testing the material below.`,
    'Return ONLY a JSON object with this exact shape:',
    '',
    '{',
    '  "questions": [',
    '    {',
    '      "question": "...",',
    '      "choices": ["...", "...", "...", "..."],',
    '      "answer": "the full text of the correct choice, copied exactly from choices",',
    '      "explanation": "one or two sentences on why it is right",',
    '      "basedOn": "the number of the note this came from"',
    '    }',
    '  ]',
    '}',
    '',
    'Rules:',
    `- Exactly ${wanted} question${wanted === 1 ? '' : 's'}, each from a DIFFERENT numbered note where possible.`,
    '- Exactly four choices each. Exactly one is correct.',
    '- "answer" must be the correct choice\'s full text, character-for-character as it appears in "choices".',
    '- The three wrong choices must be plausible and about the same length as the right one — no joke options, nothing obviously absurd, and never "all of the above" or "none of the above".',
    '- Test understanding of what the note says, not trivia about wording or page numbers.',
    '- Every question must be answerable from the material below alone. Do not use outside knowledge.',
    '- Do not mention "the note", "the text", "the passage" or this instruction in the question.',
    '- No markdown, no commentary, no code fences: the JSON object only.',
    '',
    '--- material ---',
    '',
    material,
  ].join('\n');

  const system =
    READER_SYSTEM +
    ' You write fair, unambiguous exam questions and you output strictly valid JSON when asked to. ' +
    'Do not think out loud, do not explain outside the JSON, do not use code fences.';

  const budget = Math.min(6000, 700 + wanted * 320);
  const result = await complete({
    system,
    user,
    maxTokens: budget,
    label: `quiz ${unitLabel}`,
    reasoningEffort: 'none',
  });

  let parsed;
  try {
    parsed = parseQuizJson(result.text, { unitKey, unitLabel });
  } catch (err) {
    // One firm nudge, as with the study pass.
    const second = await complete({
      system,
      user: `${user}\n\nIMPORTANT: your previous reply was not valid JSON. Reply with the JSON object ONLY — it must start with { and end with }.`,
      maxTokens: budget,
      label: `quiz ${unitLabel} (retry)`,
      reasoningEffort: 'none',
    });
    parsed = parseQuizJson(second.text, { unitKey, unitLabel });
    if (parsed.questions.length === 0) throw err;
  }

  return {
    model: result.model,
    usage: result.usage,
    dropped: parsed.dropped,
    // Models put the right answer first far too often to leave the order alone.
    questions: parsed.questions.slice(0, wanted).map((question) => shuffleChoices(question)),
  };
}

/**
 * The back of a flashcard whose front is the highlighted term.
 *
 * This deliberately steps outside READER_SYSTEM's "only what is in the text"
 * rule: a card has to teach the concept weeks later, in Anki, with no document
 * in front of you. So the back states what the thing actually *is* — the
 * established definition and the facts anyone in the field would take as
 * given — using the document's usage to fix which sense is meant. What it must
 * never do is describe the source: "in this reading, X is discussed as…" is a
 * useless card.
 */
const CARD_SYSTEM =
  'You write flashcard backs for a student. A back must teach the concept on its own, months ' +
  'later, with no document at hand. State what the term actually means in its field: the ' +
  'established definition, and the concrete facts, figures, mechanisms or named examples that ' +
  'anyone working in that area would treat as common knowledge. Use the surrounding context ' +
  'only to decide which sense of the term is meant and which details matter. ' +
  'Never describe the source. Never write "this reading", "the text", "the passage", ' +
  '"the document", "the author", "according to", or "as used here". Write the subject matter ' +
  'itself, as a reference book would.';

export async function suggestDefinition({ term, context, docTitle }) {
  const ask = (extra = '') =>
    [
      `Term on the front of the card: "${clamp(term, 300)}"`,
      '',
      'Context it appeared in, to disambiguate the sense (do not describe this context):',
      '"""',
      clamp(context, 8000),
      '"""',
      docTitle ? `Subject area, for tone: ${docTitle}` : '',
      '',
      'Write the BACK of the card:',
      '- Start by saying what it IS — a direct definition, not a preamble.',
      '- Then add the substance a student is expected to know: how it works, what it contrasts ' +
        'with, who is associated with it, a number or date if one is standard.',
      '- Two to four sentences. Plain prose. No headers, no bullets, no markdown, no quotation marks.',
      '- Do not restate the term as the whole first clause, and do not mention any document, ' +
        'reading, passage, text, page or author.',
      extra,
    ]
      .filter(Boolean)
      .join('\n');

  let result = await complete({
    system: CARD_SYSTEM,
    user: ask(),
    maxTokens: 600,
    label: 'card back',
  });
  let text = cleanCardBack(result.text);

  // A back that talks about the source is the exact failure this call had
  // before; one firm retry naming the offending phrase fixes it nearly always.
  const offender = selfReferentialMatch(text);
  if (offender || !isSubstantive(text, term)) {
    const complaint = offender
      ? `Your previous answer referred to the source ("${offender}"). Never do that.`
      : 'Your previous answer was too thin to learn from.';
    result = await complete({
      system: CARD_SYSTEM,
      user: ask(
        `\nIMPORTANT: ${complaint} Write only about the subject itself — what it is, how it ` +
          'works, what facts are standard knowledge about it. Be concrete and specific.'
      ),
      maxTokens: 600,
      label: 'card back (retry)',
    });
    const retried = cleanCardBack(result.text);
    // Keep the retry only if it is actually better.
    if (!selfReferentialMatch(retried) && isSubstantive(retried, term)) text = retried;
  }

  return { ...result, text };
}

/**
 * Group flashcard fronts that mean the same thing. Only the terms that local
 * matching could not decide are sent here, batched, so a big folder costs a
 * handful of requests rather than one per card.
 *
 * @param terms [{ id, front, hint }]
 * @returns {{groups: string[][]}} ids that belong together (groups of 2+)
 */
export async function groupSimilarTerms({ terms, subject }) {
  const list = terms
    .map((term, index) => `${index + 1}. [${term.id}] ${clamp(term.front, 160)}${term.hint ? ` — ${clamp(term.hint, 160)}` : ''}`)
    .join('\n');

  const user = [
    subject ? `Subject area: ${subject}` : '',
    'Below are flashcard fronts, each with an id in brackets.',
    'Find the ones that test THE SAME concept and would be redundant to study separately.',
    '',
    'Return ONLY JSON:',
    '{ "groups": [ ["id1", "id2"], ["id5", "id7", "id9"] ] }',
    '',
    'Rules:',
    '- Group only genuine duplicates: the same concept under different wording, an acronym and ' +
      'its expansion, a singular and a plural, a term and the same term with a qualifier.',
    '- Do NOT group things merely related, contrasted, or from the same topic. Two different ' +
      'concepts that often appear together are NOT duplicates.',
    '- Every id appears in at most one group. Omit ids that have no duplicate.',
    '- If nothing is duplicated, return {"groups": []}.',
    '- No commentary, no code fences.',
    '',
    '---',
    '',
    list,
  ]
    .filter(Boolean)
    .join('\n');

  const result = await complete({
    system:
      'You de-duplicate study material. You are conservative: you only group items that a ' +
      'student would consider the same card. You output strictly valid JSON.',
    user,
    maxTokens: Math.min(3000, 400 + terms.length * 24),
    label: `group ${terms.length} terms`,
    reasoningEffort: 'none',
  });

  const parsed = parseGroupsJson(result.text);
  const known = new Set(terms.map((term) => term.id));
  const used = new Set();
  const groups = [];

  for (const group of parsed) {
    const ids = [...new Set(group.filter((id) => known.has(id) && !used.has(id)))];
    if (ids.length < 2) continue;
    for (const id of ids) used.add(id);
    groups.push(ids);
  }

  return { groups, model: result.model, usage: result.usage };
}

/**
 * Merge several overlapping cards into one: the clearest front, and a back
 * that covers what all of them were teaching without the repetition.
 */
export async function mergeCards({ cards, subject }) {
  const list = cards
    .map((card, index) => `${index + 1}. FRONT: ${clamp(card.front, 200)}\n   BACK: ${clamp(card.back, 700)}`)
    .join('\n\n');

  const user = [
    subject ? `Subject area: ${subject}` : '',
    'These flashcards cover the same concept. Combine them into ONE card.',
    '',
    'Return ONLY JSON: { "front": "...", "back": "..." }',
    '',
    'Rules:',
    '- "front" is the clearest, most standard name for the concept — usually the shortest of ' +
      'the fronts below, not a merged phrase.',
    '- "back" keeps every distinct piece of substance from the backs below, says it once, and ' +
      'reads as a single explanation. Two to five sentences.',
    '- Write about the subject itself. Never mention a reading, text, passage, document or author.',
    '- No commentary, no code fences.',
    '',
    '---',
    '',
    list,
  ]
    .filter(Boolean)
    .join('\n');

  const result = await complete({
    system: CARD_SYSTEM + ' You output strictly valid JSON when asked to.',
    user,
    maxTokens: 900,
    label: 'merge cards',
    reasoningEffort: 'none',
  });

  const merged = parseMergedCard(result.text);
  const front = merged.front || cards.map((card) => card.front).sort((a, b) => a.length - b.length)[0];
  let back = cleanCardBack(merged.back);
  if (selfReferentialMatch(back) || !isSubstantive(back, front)) {
    // Fall back to the longest original rather than shipping a worse card.
    back = cards.map((card) => card.back).sort((a, b) => b.length - a.length)[0] ?? back;
  }

  return { front, back, model: result.model, usage: result.usage };
}
