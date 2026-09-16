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
    conversation = {
      id: uid('cv'),
      key,
      annotationId,
      passage,
      messages: [],
      createdAt: new Date().toISOString(),
    };
    state.sidecar.conversations.push(conversation);
  }
  if (messages) conversation.messages = messages;
  conversation.updatedAt = new Date().toISOString();
  persist();
  emit('conversations');
  return conversation;
}
