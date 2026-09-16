import { debounce, uid, toast } from './util.js';

const listeners = new Set();

export const state = {
  doc: null, // descriptor from main process
  sidecar: null, // parsed <file>.annotations.json
  settings: null,
  activeAnnotationId: null,
  tab: 'summary',
  saving: false,
  dirty: false,
  /**
   * Notes-tab toggles for the highlight fills painted on the document.
   * Turning a layer off hides its fills; the known-term underlines always
   * paint regardless. Session-scoped, not stored in the sidecar.
   */
  hlLayers: { vocab: true, fact: true },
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

export function removeQuiz(id) {
  if (!state.sidecar?.quizzes) return;
  state.sidecar.quizzes = state.sidecar.quizzes.filter((quiz) => quiz.id !== id);
  persist();
  emit('quizzes');
}

/* ---------------- auto-study ledger ---------------- */

/** Studied means it completed. A recorded failure stays retryable. */
/* ---------------- per-reading study options ---------------- */

/** The open reading's own card-per-page setting, or null when it follows Settings. */
export function getCardsPerPage() {
  const value = state.sidecar?.studyOptions?.cardsPerPage;
  return value === null || value === undefined ? null : value;
}

/** Set it, or pass null to go back to following the Settings default. */
export function setCardsPerPage(count) {
  if (!state.sidecar) return null;
  state.sidecar.studyOptions = state.sidecar.studyOptions ?? {};
  if (count === null) delete state.sidecar.studyOptions.cardsPerPage;
  else state.sidecar.studyOptions.cardsPerPage = count;
  persist();
  emit('studyOptions');
  return count;
}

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

/* ---------------- note sheets ---------------- */

/**
 * One rich-text notes sheet per reading, split into page-labeled sections.
 * Notes taken while viewing page N land in page N's section; a passage
 * selected in the document can be attached as a linked quote.
 *
 * noteSheet: {
 *   updatedAt: iso,
 *   sections: [
 *     { id, page: number|null, pageLabel, html,
 *       quotes: [ { id, text, scope, selector } ], updatedAt: iso },
 *   ],
 * }
 *
 * Saves deliberately do not emit: the sheet editor autosaves on every
 * keystroke, and an emit would re-render the panel from under the caret.
 * The debounced persist() still emits 'saved' once the write lands, and the
 * sheet render is idempotent so that redraw is a no-op.
 */

/** Bring a stored sheet (possibly from an older sidecar) into shape. Pure. */
export function normalizeNoteSheet(raw) {
  const sections = Array.isArray(raw?.sections) ? raw.sections : [];
  const clean = sections
    .filter((section) => section && typeof section === 'object')
    .map((section) => ({
      id: String(section.id ?? uid('ns')),
      page: typeof section.page === 'number' ? section.page : null,
      pageLabel: String(
        section.pageLabel ?? (typeof section.page === 'number' ? `p. ${section.page}` : 'Notes')
      ),
      html: typeof section.html === 'string' ? section.html : '',
      quotes: Array.isArray(section.quotes)
        ? section.quotes
            .filter((quote) => quote && typeof quote === 'object' && quote.id && quote.scope && quote.selector)
            .map((quote) => ({
              id: String(quote.id),
              text: String(quote.text ?? ''),
              scope: String(quote.scope),
              selector: quote.selector,
            }))
        : [],
      updatedAt: typeof section.updatedAt === 'string' ? section.updatedAt : null,
    }));
  clean.sort((a, b) => (a.page ?? Number.MAX_SAFE_INTEGER) - (b.page ?? Number.MAX_SAFE_INTEGER));
  return {
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
    sections: clean,
  };
}

/** The open reading's sheet, normalizing the container when it is missing. */
export function getNoteSheet() {
  if (!state.sidecar) return null;
  state.sidecar.noteSheet = normalizeNoteSheet(state.sidecar.noteSheet);
  return state.sidecar.noteSheet;
}

/** The section for a page (or the single unpaged section), without creating it. */
export function getNoteSection(page) {
  const sheet = getNoteSheet();
  if (!sheet) return null;
  return sheet.sections.find((section) => section.page === (page ?? null)) ?? null;
}

/** The section for a page, creating it the first time the reader needs a place to write. */
export function ensureNoteSection(page, pageLabel = null) {
  const sheet = getNoteSheet();
  if (!sheet) return null;
  // NB: search sheet.sections directly — getNoteSection() would re-normalize
  // into a fresh object and orphan the push below.
  const key = page ?? null;
  let section = sheet.sections.find((item) => item.page === key);
  if (!section) {
    const now = new Date().toISOString();
    section = {
      id: uid('ns'),
      page: key,
      pageLabel: pageLabel ?? (key != null ? `p. ${key}` : 'Notes'),
      html: '',
      quotes: [],
      createdAt: now,
      updatedAt: now,
    };
    sheet.sections.push(section);
    sheet.sections.sort((a, b) => (a.page ?? Number.MAX_SAFE_INTEGER) - (b.page ?? Number.MAX_SAFE_INTEGER));
  }
  return section;
}

function touchNoteSheet(sheet) {
  sheet.updatedAt = new Date().toISOString();
  persist();
}

/** Drop quote metadata whose figure was deleted from the section HTML. */
function pruneQuotes(section) {
  const ids = new Set([...section.html.matchAll(/data-quote-id="([^"]+)"/g)].map((match) => match[1]));
  section.quotes = section.quotes.filter((quote) => ids.has(quote.id));
}

/** Replace a section's HTML (already sanitized by the caller). */
export function saveNoteSection(id, html) {
  const sheet = getNoteSheet();
  if (!sheet) return null;
  const section = sheet.sections.find((item) => item.id === id);
  if (!section) return null;
  section.html = html;
  pruneQuotes(section);
  section.updatedAt = new Date().toISOString();
  touchNoteSheet(sheet);
  return section;
}

/** Attach a document passage as a linked quote; returns the quote id. */
export function addNoteQuote(sectionId, { text, scope, selector }) {
  const sheet = getNoteSheet();
  if (!sheet) return null;
  const section = sheet.sections.find((item) => item.id === sectionId);
  if (!section) return null;
  const quote = { id: uid('nq'), text: String(text ?? ''), scope: String(scope), selector };
  section.quotes.push(quote);
  section.updatedAt = new Date().toISOString();
  touchNoteSheet(sheet);
  return quote.id;
}

/** Plain-text preview of a sheet for the folder view: [{ pageLabel, snippet }]. Pure. */
export function summarizeNoteSheet(noteSheet, maxChars = 220) {
  const sheet = normalizeNoteSheet(noteSheet);
  const out = [];
  for (const section of sheet.sections) {
    const text = section.html
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    out.push({
      pageLabel: section.pageLabel,
      snippet: text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text,
    });
  }
  return out;
}
