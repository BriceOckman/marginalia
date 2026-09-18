import { debounce, uid, toast } from './util.js';

const listeners = new Set();

export const state = {
  doc: null, // descriptor from main process
  sidecar: null, // parsed <file>.annotations.json
  settings: null,
  activeAnnotationId: null,
  tab: 'summary',
  /** Whether the notes sheet has the right side of the reader. Session-scoped. */
  notesOpen: false,
  saving: false,
  dirty: false,
};

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emit(reason = 'change') {
  for (const fn of listeners) fn(state, reason);
}

/* ---------------- persistence ---------------- */

const flush = debounce(async () => {
  if (!state.doc || !state.sidecar) return;
  state.saving = true;
  try {
    await window.api.writeSidecar(state.doc.libraryId, state.sidecar);
    state.dirty = false;
  } catch (err) {
    toast(`Could not save annotations: ${err.message}`, 'error', 7000);
  } finally {
    state.saving = false;
    emit('saved');
  }
}, 400);

/** Mark the sidecar dirty and schedule a write. */
export function persist() {
  state.dirty = true;
  flush();
}

export async function persistNow() {
  flush.flush();
}

/* ---------------- document lifecycle ---------------- */

export async function openDocument(libraryId) {
  const doc = await window.api.loadDocument(libraryId);
  const sidecar = await window.api.readSidecar(libraryId);

  // If the file's bytes changed since we last annotated it, anchors may drift.
  const previousHash = sidecar.document?.contentHash;
  sidecar.document = {
    ...sidecar.document,
    name: doc.name,
    docType: doc.docType,
    contentHash: doc.contentHash,
  };
  const changed = Boolean(previousHash && previousHash !== doc.contentHash);

  state.doc = doc;
  state.sidecar = sidecar;
  state.activeAnnotationId = null;
  state.tab = 'summary';

  emit('document');
  return { doc, sidecar, contentChanged: changed };
}

export function closeDocument() {
  state.doc = null;
  state.sidecar = null;
  state.activeAnnotationId = null;
  emit('document');
}

/* ---------------- annotations ---------------- */

/**
 * The annotation shape, without touching state. Background-study builds the
 * same objects for a document that isn't open; `addAnnotation` is the
 * open-document path that also persists and notifies.
 */
export function buildAnnotation({ scope, selector, color, note = '', pageLabel = null, tags = [] }) {
  const now = new Date().toISOString();
  return {
    id: uid('hl'),
    scope,
    selector,
    color,
    note,
    pageLabel,
    tags,
    createdAt: now,
    updatedAt: now,
  };
}

export function addAnnotation(fields) {
  const annotation = buildAnnotation(fields);
  state.sidecar.annotations.push(annotation);
  persist();
  emit('annotations');
  return annotation;
}

export function getAnnotation(id) {
  return state.sidecar?.annotations.find((item) => item.id === id) ?? null;
}

export function updateAnnotation(id, patch) {
  const annotation = getAnnotation(id);
  if (!annotation) return null;
  Object.assign(annotation, patch, { updatedAt: new Date().toISOString() });
  persist();
  emit('annotations');
  return annotation;
}

export function removeAnnotation(id) {
  const { sidecar } = state;
  sidecar.annotations = sidecar.annotations.filter((item) => item.id !== id);
  // Cards keep their text but lose the link back to a highlight that no longer exists.
  for (const card of sidecar.flashcards) {
    if (card.annotationId === id) card.annotationId = null;
  }
  sidecar.conversations = sidecar.conversations.filter((item) => item.annotationId !== id);
  if (state.activeAnnotationId === id) state.activeAnnotationId = null;
  persist();
  emit('annotations');
}

/* ---------------- flashcards ---------------- */

/** Same split as annotations: the shape builder, then the open-document path. */
export function buildFlashcard({ front, back = '', annotationId = null, source = '', tags = [] }) {
  const now = new Date().toISOString();
  return {
    id: uid('fc'),
    front,
    back,
    annotationId,
    source,
    tags,
    createdAt: now,
    updatedAt: now,
  };
}

export function addFlashcard(fields) {
  const card = buildFlashcard(fields);
  state.sidecar.flashcards.push(card);
  persist();
  emit('flashcards');
  return card;
}

export function updateFlashcard(id, patch) {
  const card = state.sidecar.flashcards.find((item) => item.id === id);
  if (!card) return null;
  Object.assign(card, patch, { updatedAt: new Date().toISOString() });
  persist();
  emit('flashcards');
  return card;
}

export function removeFlashcard(id) {
  state.sidecar.flashcards = state.sidecar.flashcards.filter((item) => item.id !== id);
  persist();
  emit('flashcards');
}

/* ---------------- summaries ---------------- */

export function setOverview(overview) {
  state.sidecar.summary.overview = overview;
  persist();
  emit('summary');
}

export function setSectionSummary(sectionId, payload) {
  const sections = state.sidecar.summary.sections;
  const existing = sections.find((item) => item.id === sectionId);
  if (existing) Object.assign(existing, payload, { updatedAt: new Date().toISOString() });
  else sections.push({ id: sectionId, ...payload, updatedAt: new Date().toISOString() });
  persist();
  emit('summary');
}

export function getSectionSummary(sectionId) {
  return state.sidecar?.summary.sections.find((item) => item.id === sectionId) ?? null;
}

/** Drop a stored section summary (its pages were redefined or it was removed). */
export function removeSectionSummary(sectionId) {
  const sections = state.sidecar?.summary?.sections;
  if (!Array.isArray(sections)) return;
  const index = sections.findIndex((item) => item.id === sectionId);
  if (index < 0) return;
  sections.splice(index, 1);
  persist();
  emit('summary');
}

/* ---------------- quizzes ---------------- */

export function saveQuiz(quiz) {
  if (!state.sidecar) return null;
  state.sidecar.quizzes ??= [];
  state.sidecar.quizzes.push(quiz);
  persist();
  emit('quizzes');
  return quiz;
}

export function listQuizzes() {
  return [...(state.sidecar?.quizzes ?? [])].reverse();
}

export function getQuiz(id) {
  return state.sidecar?.quizzes?.find((quiz) => quiz.id === id) ?? null;
}

export function recordAttempt(quizId, attempt) {
  const quiz = getQuiz(quizId);
  if (!quiz) return null;
  quiz.attempts ??= [];
  quiz.attempts.push(attempt);
  persist();
  emit('quizzes');
  return attempt;
}

/**
 * An unfinished attempt, so leaving mid-quiz can resume later. Lives on the
 * quiz in the sidecar, so it survives restarts; cleared when the quiz is
 * finished or retaken from scratch.
 */
export function saveQuizProgress(quizId, { index, answers }) {
  const quiz = getQuiz(quizId);
  if (!quiz) return null;
  quiz.inProgress = { index, answers: { ...answers }, updatedAt: new Date().toISOString() };
  persist();
  emit('quizzes');
  return quiz.inProgress;
}

export function clearQuizProgress(quizId) {
  const quiz = getQuiz(quizId);
  if (!quiz || !quiz.inProgress) return;
  delete quiz.inProgress;
  persist();
  emit('quizzes');
}

export function removeQuiz(id) {
  if (!state.sidecar?.quizzes) return;
  state.sidecar.quizzes = state.sidecar.quizzes.filter((quiz) => quiz.id !== id);
  persist();
  emit('quizzes');
}

/**
 * Swap a quiz for its remake in place, so the new card lands where the old
 * one was. Returns the quiz, or null when the old id is gone.
 */
export function replaceQuiz(id, quiz) {
  if (!state.sidecar?.quizzes) return null;
  const index = state.sidecar.quizzes.findIndex((candidate) => candidate.id === id);
  if (index === -1) return null;
  state.sidecar.quizzes[index] = quiz;
  persist();
  emit('quizzes');
  return quiz;
}

/* ---------------- auto-study ledger ---------------- */

/** Studied means it completed. A recorded failure stays retryable. */

export function isStudied(key) {
  const entry = state.sidecar?.autoStudy?.[key];
  return Boolean(entry) && !entry.error;
}

export function markStudied(key, info = {}) {
  if (!state.sidecar) return;
  state.sidecar.autoStudy ??= {};
  state.sidecar.autoStudy[key] = { ...info, at: new Date().toISOString() };
  persist();
  emit('autostudy');
}

/**
 * Remember that a unit failed, and why. Kept in the same ledger so the failure
 * survives a restart and can be shown in the sidebar instead of only reaching
 * the developer console.
 */
export function markFailed(key, { error, label } = {}) {
  if (!state.sidecar) return;
  state.sidecar.autoStudy ??= {};
  const previous = state.sidecar.autoStudy[key] ?? {};
  state.sidecar.autoStudy[key] = {
    label: label ?? previous.label,
    error: String(error ?? 'Unknown error'),
    attempts: (previous.attempts ?? 0) + 1,
    at: new Date().toISOString(),
  };
  persist();
  emit('autostudy');
}

/** Units that failed, newest attempt first, for the sidebar's retry list. */
export function studyFailures() {
  const ledger = state.sidecar?.autoStudy ?? {};
  return Object.entries(ledger)
    .filter(([, entry]) => entry?.error)
    .map(([key, entry]) => ({ key, ...entry }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/**
 * Fold one background-study page's results into the open document: the
 * highlights and cards it made, plus its ledger entries. Everything is
 * matched by id/key, so merging the same delta twice is a no-op. Returns the
 * page scopes that gained ledger entries, so the caller can repaint them.
 */
export function mergeBackgroundResults({ annotations = [], flashcards = [], studied = {} } = {}) {
  if (!state.sidecar) return [];
  const scopes = [];

  const haveAnnotations = new Set(state.sidecar.annotations.map((annotation) => annotation.id));
  for (const annotation of annotations) {
    if (!annotation?.id || haveAnnotations.has(annotation.id)) continue;
    state.sidecar.annotations.push(annotation);
    haveAnnotations.add(annotation.id);
  }

  const haveFlashcards = new Set(state.sidecar.flashcards.map((card) => card.id));
  for (const card of flashcards) {
    if (!card?.id || haveFlashcards.has(card.id)) continue;
    state.sidecar.flashcards.push(card);
    haveFlashcards.add(card.id);
  }

  state.sidecar.autoStudy ??= {};
  for (const [key, info] of Object.entries(studied ?? {})) {
    state.sidecar.autoStudy[key] = info;
    const scope = String(key).split(':')[0] === 'page' ? key : null;
    if (scope && !scopes.includes(scope)) scopes.push(scope);
  }

  if (annotations.length || flashcards.length || Object.keys(studied ?? {}).length) {
    persist();
    emit('annotations');
  }
  return scopes;
}

/**
 * Remove everything auto-study produced for one unit, so it can be studied
 * again from scratch. Only items tagged `auto` are touched: highlights, notes
 * and cards you made yourself on the same page are left alone.
 *
 * @param scope   the annotation scope ('page:3', or 'body')
 * @param range   optional {start,end} offsets, for HTML sections that share
 *                the single 'body' scope
 */
export function clearAutoStudyForScope(scope, range = null) {
  if (!state.sidecar) return { annotations: 0, flashcards: 0 };

  const inRange = (annotation) => {
    if (!range) return true;
    const at = annotation.selector?.start ?? 0;
    return at >= range.start && at < range.end;
  };

  const doomed = state.sidecar.annotations.filter(
    (annotation) => annotation.scope === scope && annotation.tags?.includes('auto') && inRange(annotation)
  );
  const doomedIds = new Set(doomed.map((annotation) => annotation.id));

  state.sidecar.annotations = state.sidecar.annotations.filter(
    (annotation) => !doomedIds.has(annotation.id)
  );

  const cardsBefore = state.sidecar.flashcards.length;
  state.sidecar.flashcards = state.sidecar.flashcards.filter(
    (card) => !(card.annotationId && doomedIds.has(card.annotationId) && card.tags?.includes('auto'))
  );
  state.sidecar.conversations = state.sidecar.conversations.filter(
    (conversation) => !doomedIds.has(conversation.annotationId)
  );

  if (doomedIds.has(state.activeAnnotationId)) state.activeAnnotationId = null;

  persist();
  emit('annotations');
  return {
    annotations: doomed.length,
    flashcards: cardsBefore - state.sidecar.flashcards.length,
  };
}

/** Forget that a unit was studied, so the queue will pick it up again. */
export function forgetStudied(key) {
  if (!state.sidecar?.autoStudy) return;
  delete state.sidecar.autoStudy[key];
  persist();
  emit('autostudy');
}

export function getStudyEntry(key) {
  return state.sidecar?.autoStudy?.[key] ?? null;
}

export function clearStudyFailures() {
  const ledger = state.sidecar?.autoStudy ?? {};
  for (const [key, entry] of Object.entries(ledger)) {
    if (entry?.error) delete ledger[key];
  }
  persist();
  emit('autostudy');
}

export function clearStudied() {
  if (!state.sidecar) return;
  state.sidecar.autoStudy = {};
  persist();
  emit('autostudy');
}

/* ---------------- conversations ---------------- */

export function getConversation(key) {
  return state.sidecar?.conversations.find((item) => item.key === key) ?? null;
}

export function upsertConversation(key, { annotationId = null, passage = '', messages }) {
  let conversation = getConversation(key);
  if (!conversation) {
    const now = new Date().toISOString();
    conversation = {
      id: uid('cv'),
      key,
      annotationId,
      passage,
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    state.sidecar.conversations.push(conversation);
  }
  if (messages) conversation.messages = messages;
  conversation.updatedAt = new Date().toISOString();
  persist();
  emit('conversations');
  return conversation;
}

export function removeConversation(key) {
  const { sidecar } = state;
  if (!sidecar?.conversations) return;
  sidecar.conversations = sidecar.conversations.filter((item) => item.key !== key);
  persist();
  emit('conversations');
}

/* ---------------- note sheets ---------------- */

/**
 * One notes sheet per reading: a single continuous rich-text document, the way
 * a page in a word processor is. An earlier shape cut the sheet into one
 * editor per page; this keeps one flow and instead attributes each block to
 * the place in the reading it was written at — page 4 of a PDF, or the heading
 * in view in an HTML/DOCX reading, which has no pages.
 *
 * A block carries that place as data-mark, and the first block of a run
 * carries the label to print in the margin as data-gutter. The gutter is drawn
 * from that attribute in CSS, so there is nothing to measure and nothing to
 * keep in sync with the text.
 *
 * noteSheet: {
 *   updatedAt: iso,
 *   html: '<p data-mark="page:4" data-gutter="p. 4">…</p><p data-mark="page:4">…</p>',
 *   quotes: [ { id, text, scope, selector } ],
 *   marks: { 'page:4': 'p. 4' },  // label per mark, so a block keeps its label
 *                                 // even after the reading is reflowed
 * }
 *
 * Saves deliberately do not emit: the editor autosaves on every keystroke, and
 * an emit would re-render the sheet from under the caret. The debounced
 * persist() still emits 'saved' once the write lands, and the sheet render is
 * idempotent so that redraw is a no-op.
 */

const BLOCK_TAGS = 'p|h1|h2|h3|ul|ol|li|blockquote|figure|div';

function escapeAttr(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** Put a mark and its margin label on the first block of a run of HTML. */
function stampFirstBlock(html, mark, label) {
  const trimmed = String(html ?? '').trim();
  if (!trimmed) return '';
  const attrs = ` data-mark="${escapeAttr(mark)}" data-gutter="${escapeAttr(label)}"`;
  const open = new RegExp(`^<(${BLOCK_TAGS})(\\s|>)`, 'i').exec(trimmed);
  if (!open) return `<p${attrs}>${trimmed}</p>`;
  const cut = 1 + open[1].length;
  return `${trimmed.slice(0, cut)}${attrs}${trimmed.slice(cut)}`;
}

/**
 * Fold the older page-sectioned shape into one document. Each section becomes
 * a run of blocks whose first block carries the section's page label, so a
 * sheet written before this change keeps every note under the page it was
 * taken on.
 */
function fromSections(sections) {
  const ordered = [...sections]
    .filter((section) => section && typeof section === 'object')
    .sort((a, b) => (a.page ?? Number.MAX_SAFE_INTEGER) - (b.page ?? Number.MAX_SAFE_INTEGER));

  const parts = [];
  const quotes = [];
  const marks = {};

  for (const section of ordered) {
    const page = typeof section.page === 'number' ? section.page : null;
    const mark = page != null ? `page:${page}` : 'sheet';
    const label = String(section.pageLabel ?? (page != null ? `p. ${page}` : 'Notes'));
    marks[mark] = label;
    const stamped = stampFirstBlock(section.html, mark, label);
    if (stamped) parts.push(stamped);
    if (Array.isArray(section.quotes)) quotes.push(...section.quotes);
  }

  return { html: parts.join(''), quotes, marks };
}

function cleanQuotes(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((quote) => quote && typeof quote === 'object' && quote.id && quote.scope && quote.selector)
    .map((quote) => ({
      id: String(quote.id),
      text: String(quote.text ?? ''),
      scope: String(quote.scope),
      selector: quote.selector,
    }));
}

function cleanMarks(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [mark, label] of Object.entries(raw)) {
    if (typeof label === 'string' && label) out[String(mark)] = label;
  }
  return out;
}

/** Bring a stored sheet (any older shape included) into the current one. Pure. */
export function normalizeNoteSheet(raw) {
  const legacy = typeof raw?.html !== 'string' && Array.isArray(raw?.sections);
  const base = legacy ? fromSections(raw.sections) : null;

  return {
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
    html: base ? base.html : typeof raw?.html === 'string' ? raw.html : '',
    quotes: cleanQuotes(base ? base.quotes : raw?.quotes),
    marks: cleanMarks(base ? base.marks : raw?.marks),
  };
}

/** The open reading's sheet, normalizing the container when it is missing. */
export function getNoteSheet() {
  if (!state.sidecar) return null;
  state.sidecar.noteSheet = normalizeNoteSheet(state.sidecar.noteSheet);
  return state.sidecar.noteSheet;
}

/** Drop quote metadata whose figure was deleted from the text. */
function pruneQuotes(sheet) {
  const ids = new Set([...sheet.html.matchAll(/data-quote-id="([^"]+)"/g)].map((match) => match[1]));
  sheet.quotes = sheet.quotes.filter((quote) => ids.has(quote.id));
}

/** Replace the sheet's text (already sanitized by the caller). */
export function saveNoteSheet(html) {
  const sheet = getNoteSheet();
  if (!sheet) return null;
  sheet.html = String(html ?? '');
  pruneQuotes(sheet);
  sheet.updatedAt = new Date().toISOString();
  persist();
  return sheet;
}

/** Remember what a mark is called, so its blocks keep their margin label. */
export function rememberNoteMark(mark, label) {
  const sheet = getNoteSheet();
  if (!sheet || !mark || !label) return null;
  if (sheet.marks[mark] === label) return sheet.marks[mark];
  sheet.marks[mark] = String(label);
  persist();
  return sheet.marks[mark];
}

/** Attach a document passage as a linked quote; returns the quote id. */
export function addNoteQuote({ text, scope, selector }) {
  const sheet = getNoteSheet();
  if (!sheet || !scope || !selector) return null;
  const quote = { id: uid('nq'), text: String(text ?? ''), scope: String(scope), selector };
  sheet.quotes.push(quote);
  sheet.updatedAt = new Date().toISOString();
  persist();
  return quote.id;
}

export function getNoteQuote(id) {
  return getNoteSheet()?.quotes.find((quote) => quote.id === id) ?? null;
}

/**
 * Split a sheet's text at its margin labels: [{ label, html }], one entry per
 * run of blocks that share a label. Pure — the folder view and the sheet's own
 * outline both read it.
 */
export function noteSheetRuns(html) {
  const text = String(html ?? '');
  const open = new RegExp(`<(?:${BLOCK_TAGS})\\b[^>]*\\bdata-gutter="([^"]*)"[^>]*>`, 'gi');
  const runs = [];
  let label = null;
  let start = 0;
  let match;

  while ((match = open.exec(text))) {
    if (match.index > start) runs.push({ label, html: text.slice(start, match.index) });
    label = match[1] ? match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&') : null;
    start = match.index;
  }
  runs.push({ label, html: text.slice(start) });
  return runs.filter((run) => stripTags(run.html));
}

function stripTags(html) {
  return String(html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Plain-text preview of a sheet for the folder view: [{ pageLabel, snippet }]. Pure. */
export function summarizeNoteSheet(noteSheet, maxChars = 220) {
  const sheet = normalizeNoteSheet(noteSheet);
  const out = [];
  for (const run of noteSheetRuns(sheet.html)) {
    const text = stripTags(run.html);
    if (!text) continue;
    out.push({
      pageLabel: run.label ?? 'Notes',
      snippet: text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text,
    });
  }
  return out;
}
