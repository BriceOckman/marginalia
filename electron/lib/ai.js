import { getApiKey, getSettings } from './settings.js';
import { parseStudyJson } from './studyjson.js';
import { studyPrompt, STUDY_SYSTEM } from './prompts/study.js';
import { normalizeVocabKind } from './prompts/vocab.js';
import { filterVocabulary } from './relevance.js';
import { parseQuizJson, shuffleChoices } from './quizjson.js';
import { cleanCardBack, selfReferentialMatch, isSubstantive, isConcise } from './cardtext.js';
import { parseGroupsJson, parseMergedCard } from './groupjson.js';
import {
  CANNOT_ANSWER_INSTRUCTION,
  WEB_FALLBACK_SYSTEM,
  extractCannotAnswer,
  webSearchPlugin,
  webSourceLinks,
  appendSourcesSection,
} from './websources.js';
import {
  chatCompletion,
  streamChatCompletion,
  fetchModels,
  createGate,
  createPool,
  ApiError,
  DEFAULT_TIMEOUT_MS,
} from './openrouter.js';

/**
 * Prompts and settings glue. The transport — timeouts, retries, pacing and
 * the reasoning-budget recoveries — lives in openrouter.js, which is free of
 * Electron imports so it can be unit-tested.
 */

// One gate for the whole process: every model call queues behind it.
const gate = createGate();

// Quiz building gets its own pool: a quiz is user-initiated and latency
// matters, so its units build up to QUIZ_CONCURRENCY at a time instead of
// queueing single-file behind background study traffic. Each lane keeps the
// usual gap between starts, and a 429 still retries as usual.
const QUIZ_CONCURRENCY = 3;
const quizGate = createPool({ concurrency: QUIZ_CONCURRENCY });

/** Keep requests inside a sane budget; summaries do not need the whole book verbatim. */
function clamp(text, limit) {
  const value = String(text ?? '');
  if (value.length <= limit) return value;
  const head = value.slice(0, Math.floor(limit * 0.7));
  const tail = value.slice(-Math.floor(limit * 0.25));
  return `${head}\n\n[… ${value.length - head.length - tail.length} characters omitted …]\n\n${tail}`;
}

async function chat({ system, messages, maxTokens = 1600, label = 'request', reasoningEffort, gate: gateOverride } = {}) {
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
    gate: gateOverride ?? gate,
  });
}

async function complete({ system, user, maxTokens, label, reasoningEffort, gate: gateOverride } = {}) {
  return chat({ system, messages: [{ role: 'user', content: user }], maxTokens, label, reasoningEffort, gate: gateOverride });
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
 * Citation rules appended to the Ask system prompt. Citations stay sparse by
 * design: only direct quotes and specific facts taken from the document get
 * one, never the model's own explanations or reasoning. The renderer turns
 * [p. N] and [§ "Title"] into links that jump to the source, and blockquotes
 * into clickable quote blocks.
 */
const CITATION_RULES =
  ' When you quote the document or state a specific fact from it, cite where it came from. ' +
  'For a PDF the text includes [page N] markers: write the citation as [p. N] right after the claim, e.g. [p. 3]. ' +
  'For an HTML or Word document the text marks sections as [§ "Section Title"]: cite the section instead, e.g. [§ "Methods"]. ' +
  'Put any direct quotation in a Markdown blockquote (each line starting with >) and place its citation right after the quote. ' +
  'Only cite quotes and specific facts taken from the document — never cite your own explanations or reasoning.';

/**
 * Passage-scoped Q&A. `history` is prior turns for this passage so follow-up
 * questions keep their thread. `sourceLabel` (e.g. "p. 4" or '§ "Methods"')
 * tells the model where the passage comes from so its citations are exact.
 *
 * The prompt construction lives in buildExplainMessages so the streaming twin
 * below asks with byte-identical messages.
 *
 * Automatic web fallback: the document-grounded answer is tried first, as
 * today. If the model reports the text does not contain the answer (via the
 * [[NOT_IN_TEXT]] marker) — or there was no context at all — a second call
 * answers from the model's knowledge plus live web search, automatically and
 * without a permission prompt. The result carries `via: 'web'` so the
 * renderer can mark it as web-sourced.
 */
function buildExplainMessages({ docTitle, passage, question, history = [], sourceLabel, settings }) {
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
      sourceLabel
        ? `This passage comes from ${sourceLabel} of the document — use that in your citations.`
        : 'This passage comes from the document as a whole.',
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

  return {
    system:
      READER_SYSTEM +
      CITATION_RULES +
      CANNOT_ANSWER_INSTRUCTION +
      ' Explain at the level of a smart reader new to this subject. Lead with the direct ' +
      'answer, then unpack it. Keep it under roughly 300 words unless the question needs more.',
    messages,
  };
}

export async function explain({ docTitle, passage, question, history = [], sourceLabel }) {
  const settings = getSettings();
  const { system, messages } = buildExplainMessages({
    docTitle,
    passage,
    question,
    history,
    sourceLabel,
    settings,
  });

  const hasContext = String(passage ?? '').trim().length > 0;

  if (hasContext) {
    const grounded = await chat({
      system,
      messages,
      maxTokens: 1400,
      label: 'explanation',
    });
    const missingNote = extractCannotAnswer(grounded.text);
    if (missingNote === null) {
      return { ...grounded, via: 'document' };
    }
    // The marker line never reaches the reader: the fallback below replaces
    // the refusal. Keep its one-sentence note for the error path.
    return explainFromWeb({ docTitle, messages, missingNote, settings });
  }

  // No retrievable context (e.g. an empty or unscanned page): skip the
  // grounded call and go straight to the web-backed answer.
  return explainFromWeb({ docTitle, messages, missingNote: null, settings });
}

/**
 * Web-backed answer for a question the document could not answer. Uses the
 * user's own model and OpenRouter API key with the web-search plugin — no new
 * credentials — and appends a Sources list from the search annotations the
 * model did not already link inline.
 */
async function explainFromWeb({ docTitle, messages, missingNote, settings }) {
  let result;
  try {
    result = await chatCompletion({
      apiKey: getApiKey(),
      model: settings.model,
      system: WEB_FALLBACK_SYSTEM,
      messages,
      maxTokens: 1400,
      label: 'explanation (web fallback)',
      reasoningEffort: settings.reasoningEffort ?? 'none',
      timeoutMs: settings.requestTimeoutMs || DEFAULT_TIMEOUT_MS,
      gate,
      plugins: webSearchPlugin(5),
    });
  } catch (err) {
    throw new ApiError(
      `I couldn't find this in "${docTitle}"${missingNote ? ` — ${missingNote}` : ''}, ` +
        `and the web lookup failed: ${err.message}`
    );
  }
  const links = webSourceLinks(result.annotations, result.text);
  return { ...result, text: appendSourcesSection(result.text, links), via: 'web' };
}

/**
 * Streaming twin of the web-backed fallback: the same WEB_FALLBACK_SYSTEM
 * prompt, asked over SSE with the web-search plugin. Yields `{ type: 'token',
 * text }` per content delta and finally `{ type: 'done', text, model, usage,
 * finishReason, reasoningTokens, via: 'web', annotations }` with the assembled
 * answer plus its appended Sources section. The url_citation annotations are
 * collected from the stream's deltas (and the terminal message) so the
 * Sources list can be built without a second call.
 */
async function* explainWebStream({ docTitle, messages, missingNote, settings, signal = null, fetchImpl = fetch, sleepImpl }) {
  const label = 'explanation (web fallback)';
  let annotations = null;
  let text = '';
  try {
    for await (const event of streamChatCompletion({
      apiKey: getApiKey(),
      model: settings.model,
      system: WEB_FALLBACK_SYSTEM,
      messages,
      maxTokens: 1400,
      label,
      reasoningEffort: settings.reasoningEffort ?? 'none',
      timeoutMs: settings.requestTimeoutMs || DEFAULT_TIMEOUT_MS,
      gate,
      plugins: webSearchPlugin(5),
      fetchImpl,
      ...(sleepImpl ? { sleepImpl } : {}),
      signal,
    })) {
      if (event.type === 'token') {
        text += event.text;
        yield event;
      } else if (event.type === 'done') {
        if (event.annotations?.length) annotations = event.annotations;
        const links = webSourceLinks(annotations, text);
        yield {
          ...event,
          text: appendSourcesSection(text, links),
          via: 'web',
          annotations,
        };
      } else {
        yield event;
      }
    }
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    throw new ApiError(
      `I couldn't find this in "${docTitle}"${missingNote ? ` — ${missingNote}` : ''}, ` +
        `and the web lookup failed: ${err.message}`
    );
  }
}

// The cannot-answer marker is emitted at the very start of the reply, so it
// can be detected from the first bytes of the stream: once the buffered head
// can no longer become the marker, the answer is genuinely grounded and the
// buffer is flushed live. Buffering only the head keeps streaming immediate.
const MARKER_HEAD_LEN = 64;

function markerHeadStatus(head) {
  const marker = '[[NOT_IN_TEXT]]';
  const trimmed = head.replace(/^\s+/, '');
  if (trimmed.length === 0) return 'undecided';
  if (marker.startsWith(trimmed)) return 'undecided';
  if (trimmed.startsWith(marker)) return 'marker';
  return 'grounded';
}

/**
 * Streaming twin of explain: the same prompt, asked over SSE. An async
 * generator yielding `{ type: 'token', text }` per content delta and finally
 * `{ type: 'done', text, model, usage, finishReason, reasoningTokens, via }`.
 * `signal` (an AbortController's signal) cancels mid-stream. Electron-free
 * apart from settings/fetch; pass `fetchImpl` in tests.
 *
 * Web fallback: the grounded stream carries CANNOT_ANSWER_INSTRUCTION, so a
 * reply that starts with the [[NOT_IN_TEXT]] marker means the document did
 * not contain the answer. The marker is detected from the buffered head of
 * the stream — before any of it is yielded — so the refusal never reaches
 * the reader: the stream transparently switches to the web-backed answer
 * (with its appended Sources section), exactly as the non-streaming explain
 * does. With no context at all, the web-backed stream runs directly.
 * The terminal `done` event carries `via: 'document'` or `via: 'web'` so
 * the renderer can mark web-sourced answers.
 */
export async function* explainStream({
  docTitle,
  passage,
  question,
  history = [],
  sourceLabel,
  signal = null,
  fetchImpl = fetch,
  sleepImpl,
}) {
  const settings = getSettings();
  const { system, messages } = buildExplainMessages({
    docTitle,
    passage,
    question,
    history,
    sourceLabel,
    settings,
  });

  const hasContext = String(passage ?? '').trim().length > 0;
  if (!hasContext) {
    // No retrievable context (e.g. an empty or unscanned page): skip the
    // grounded call and stream the web-backed answer directly.
    yield* explainWebStream({ docTitle, messages, missingNote: null, settings, signal, fetchImpl, sleepImpl });
    return;
  }

  const streamArgs = {
    apiKey: getApiKey(),
    model: settings.model,
    system,
    messages,
    maxTokens: 1400,
    label: 'explanation',
    reasoningEffort: settings.reasoningEffort ?? 'none',
    timeoutMs: settings.requestTimeoutMs || DEFAULT_TIMEOUT_MS,
    gate,
    fetchImpl,
    ...(sleepImpl ? { sleepImpl } : {}),
    signal,
  };

  // Buffer the head of the grounded stream until the cannot-answer marker
  // can be confirmed or ruled out. The marker is emitted first, so the
  // decision lands within the first bytes and genuine answers still stream
  // live; only the tiny head is ever delayed.
  let head = '';
  let decided = false;
  let doneEvent = null;

  for await (const event of streamChatCompletion(streamArgs)) {
    if (event.type === 'token' && !decided) {
      head += event.text;
      const status = markerHeadStatus(head.slice(0, MARKER_HEAD_LEN));
      if (status === 'marker') {
        // The document did not contain the answer: drop the buffered head
        // (the marker line never reaches the reader) and stream the
        // web-backed answer instead. The via event lets the renderer mark
        // the answer as web-sourced even if the stream is cancelled.
        const missingNote = extractCannotAnswer(head) ?? '';
        yield { type: 'via', via: 'web' };
        yield* explainWebStream({ docTitle, messages, missingNote, settings, signal, fetchImpl, sleepImpl });
        return;
      }
      if (status === 'grounded' || head.length >= MARKER_HEAD_LEN) {
        decided = true;
        yield { type: 'token', text: head };
        head = '';
      }
      continue;
    }
    if (event.type === 'token') {
      yield event;
      continue;
    }
    if (event.type === 'done') {
      doneEvent = event;
      continue;
    }
    yield event;
  }

  // The stream ended while still undecided (a very short reply): decide on
  // the full head.
  if (!decided) {
    if (markerHeadStatus(head.slice(0, MARKER_HEAD_LEN)) === 'marker') {
      const missingNote = extractCannotAnswer(head) ?? '';
      yield { type: 'via', via: 'web' };
      yield* explainWebStream({ docTitle, messages, missingNote, settings, signal, fetchImpl, sleepImpl });
      return;
    }
    if (head) yield { type: 'token', text: head };
  }
  if (doneEvent) yield { ...doneEvent, via: 'document' };
}

/**
 * Auto-study one unit of text (a PDF page or an HTML section): the vocabulary
 * of the page — people, events, documents and terms — each worth a green
 * highlight where it appears and a flashcard, written to the prompt in
 * prompts/study.js. Terms must be verbatim so the renderer can anchor them.
 */
/** A sanity ceiling only: vocabulary is otherwise uncapped, but a runaway reply is not a page. */
const VOCAB_CEILING = 60;

export async function extractStudyItems({ docTitle, unitLabel, text, maxVocab = null, covered = [] }) {
  const user = studyPrompt({
    docTitle,
    unitLabel,
    text: clamp(text, 24000),
    maxVocab,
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

  return {
    model: result.model,
    usage: result.usage,
    truncated: result.finishReason === 'length' || repaired,
    repaired,
    retried,
    subject,
    vocabulary: vocabulary.kept.slice(0, maxVocab ?? VOCAB_CEILING),
    offSubject: vocabulary.dropped,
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
export async function generateQuizQuestions({ docTitle, unitKey, unitLabel, notes, count, avoid = [] }) {
  const wanted = Math.max(1, Math.floor(count));
  const material = notes
    .map((item, index) => {
      const lines = [`${index + 1}. [${item.kind ?? 'note'}] "${clamp(item.text, 600)}"`];
      if (item.note) lines.push(`   note: ${clamp(item.note, 600)}`);
      return lines.join('\n');
    })
    .join('\n');

  // A remake passes the previous quiz's questions so the model steers clear
  // of them; bounded so a long quiz history cannot blow the prompt budget.
  const alreadyAsked = (Array.isArray(avoid) ? avoid : [])
    .map((question) => String(question ?? '').trim())
    .filter(Boolean)
    .slice(0, 40);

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
    ...(alreadyAsked.length > 0
      ? [
          '',
          'Already asked in an earlier quiz — do NOT repeat these questions. Write DIFFERENT questions: cover different notes, or ask about the same notes from a different angle.',
          ...alreadyAsked.map((question) => `  (asked before) ${clamp(question, 200)}`),
        ]
      : []),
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
    gate: quizGate,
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
      gate: quizGate,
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
  'later, with no document at hand — and it is read in a few seconds, at midnight, so it is ' +
  'SHORT. Say the everyday gist first, in words someone outside the field would follow, then ' +
  'the precise statement of it in the same breath. Keep the rigour and the vocabulary an exam ' +
  'would use; spend no words on preamble, hedging, or a second way of saying the same thing. ' +
  'Use the surrounding context only to decide which sense of the term is meant and which ' +
  'details matter. Never describe the source. Never write "this reading", "the text", "the ' +
  'passage", "the document", "the author", "according to", or "as used here". Write the ' +
  'subject matter itself.';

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
      '- ONE sentence saying what it is: the plain-language gist first, then the precise ' +
        'statement of it in the same sentence. No preamble, no "this refers to".',
      '- Then AT MOST one more sentence, and only if there is a fact worth carrying: a date, the ' +
        'mechanism, what it contrasts with, who is associated with it. If the first sentence ' +
        'already says everything, stop there.',
      '- Never a third sentence. Forty-five words is the ceiling, and most terms need half that.',
      '- Plain prose. No headers, no bullets, no markdown, no quotation marks.',
      '- Do not restate the term as the whole first clause, and do not mention any document, ' +
        'reading, passage, text, page or author.',
      extra,
    ]
      .filter(Boolean)
      .join('\n');

  // The ceiling is deliberately tight: a back that cannot fit in it is a back
  // that was going to ramble.
  let result = await complete({
    system: CARD_SYSTEM,
    user: ask(),
    maxTokens: 260,
    label: 'card back',
  });
  let text = cleanCardBack(result.text);

  // Three ways a back comes back wrong, each worth one firm retry that names
  // what was wrong: it talked about the source (the failure this call had
  // before anything else), it said too little to learn from, or it ran on.
  const offender = selfReferentialMatch(text);
  const thin = !isSubstantive(text, term);
  const wordy = !isConcise(text);
  if (offender || thin || wordy) {
    let complaint;
    if (offender) complaint = `Your previous answer referred to the source ("${offender}"). Never do that.`;
    else if (thin) complaint = 'Your previous answer was too thin to learn from.';
    else complaint = 'Your previous answer rambled. One sentence of definition, at most one more of fact, then stop.';

    result = await complete({
      system: CARD_SYSTEM,
      user: ask(
        `\nIMPORTANT: ${complaint} Write only about the subject itself — the plain gist, then ` +
          'the precise statement, then at most one fact worth carrying. Concrete, specific, and short.'
      ),
      maxTokens: 260,
      label: 'card back (retry)',
    });
    const retried = cleanCardBack(result.text);
    // Keep the retry only if it is actually better on every count.
    const better =
      !selfReferentialMatch(retried) &&
      isSubstantive(retried, term) &&
      (isConcise(retried) || !wordy);
    if (better) text = retried;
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
