import fs from 'node:fs';
import path from 'node:path';

export const SIDECAR_VERSION = 1;

/** mypaper.pdf -> mypaper.pdf.annotations.json, right beside the original. */
export function sidecarPathFor(filePath) {
  return `${filePath}.annotations.json`;
}

export function emptySidecar(filePath = '') {
  const now = new Date().toISOString();
  return {
    version: SIDECAR_VERSION,
    document: {
      name: filePath ? path.basename(filePath) : '',
      contentHash: null,
      docType: null,
      // User-edited Summary tab section headers (rename / re-range / split /
      // merge / add / remove). Trusted only while the content hash matches.
      customSections: null,
      customSectionsHash: null,
    },
    createdAt: now,
    updatedAt: now,
    summary: { overview: null, sections: [] },
    annotations: [],
    flashcards: [],
    conversations: [],
    quizzes: [],
    autoStudy: {},
    // One rich-text notes sheet per reading; null until the reader opens the Notes tab.
    noteSheet: null,
    // Per-reading study preferences; unset fields fall back to Settings.
    studyOptions: {},
  };
}

/**
 * Auto-study used to highlight the page's key claims in yellow and write
 * question cards about them. That half of it is gone, so a reading studied
 * under the old behaviour is swept clean the first time it is opened: the
 * fact highlights go, and the cards that hung off them go with them — a card
 * whose sentence is no longer marked in the text has lost the thing that
 * explained where it came from.
 *
 * Vocabulary is untouched, and so is anything the reader made themselves:
 * only annotations and cards tagged by auto-study as facts are swept.
 */
function dropFacts(sidecar) {
  const isFact = (tags) => Array.isArray(tags) && tags.includes('fact') && tags.includes('auto');

  const doomed = new Set();
  sidecar.annotations = sidecar.annotations.filter((annotation) => {
    if (!isFact(annotation?.tags)) return true;
    doomed.add(annotation.id);
    return false;
  });

  sidecar.flashcards = sidecar.flashcards.filter(
    (card) => !isFact(card?.tags) && !(card?.annotationId && doomed.has(card.annotationId))
  );

  // The per-reading card cap went with them.
  if (sidecar.studyOptions && typeof sidecar.studyOptions === 'object') {
    delete sidecar.studyOptions.cardsPerPage;
  }

  return sidecar;
}

/**
 * Auto-study's vocabulary is green, and was blue for a while before that. A
 * reading studied in between carries blue highlights that no new run would
 * make, so the colour is brought forward with the reading: every highlight
 * auto-study made for a vocabulary term is green, whenever it was made.
 *
 * Only auto-study's own marks are touched. A colour the reader chose is
 * theirs, including on a word that happens to be vocabulary.
 */
function greenVocabulary(sidecar) {
  for (const annotation of sidecar.annotations) {
    const tags = annotation?.tags;
    if (!Array.isArray(tags) || !tags.includes('vocab') || !tags.includes('auto')) continue;
    if (annotation.color !== 'green') annotation.color = 'green';
  }
  return sidecar;
}

/** Bring older sidecars forward and guarantee every collection exists. */
function migrate(data, filePath) {
  const base = emptySidecar(filePath);
  if (!data || typeof data !== 'object') return base;

  const merged = {
    ...base,
    ...data,
    document: { ...base.document, ...(data.document ?? {}) },
    summary: { ...base.summary, ...(data.summary ?? {}) },
  };

  merged.version = SIDECAR_VERSION;
  merged.annotations = Array.isArray(merged.annotations) ? merged.annotations : [];
  merged.flashcards = Array.isArray(merged.flashcards) ? merged.flashcards : [];
  merged.conversations = Array.isArray(merged.conversations) ? merged.conversations : [];
  merged.summary.sections = Array.isArray(merged.summary.sections) ? merged.summary.sections : [];
  merged.autoStudy = merged.autoStudy && typeof merged.autoStudy === 'object' ? merged.autoStudy : {};
  merged.quizzes = Array.isArray(merged.quizzes) ? merged.quizzes : [];
  merged.studyOptions =
    merged.studyOptions && typeof merged.studyOptions === 'object' && !Array.isArray(merged.studyOptions)
      ? merged.studyOptions
      : {};
  // The renderer normalizes the sheet shape; here we just guarantee the key
  // exists so older sidecars don't read as missing.
  if (merged.noteSheet !== null && typeof merged.noteSheet !== 'object') merged.noteSheet = null;

  dropFacts(merged);
  greenVocabulary(merged);

  return merged;
}

export function readSidecar(filePath, sidecar = sidecarPathFor(filePath)) {
  if (!fs.existsSync(sidecar)) return emptySidecar(filePath);
  try {
    return migrate(JSON.parse(fs.readFileSync(sidecar, 'utf8')), filePath);
  } catch (err) {
    // Never lose a user's work to a parse error: park the bad file and start clean.
    const backup = `${sidecar}.corrupt-${Date.now()}`;
    try {
      fs.copyFileSync(sidecar, backup);
    } catch {
      /* best effort */
    }
    const fresh = emptySidecar(filePath);
    fresh.recoveredFrom = path.basename(backup);
    fresh.recoveryError = err.message;
    return fresh;
  }
}

/**
 * Atomic write: a crash mid-save leaves either the old file or the new one,
 * never a truncated one.
 *
 * Asynchronous, because this runs in the main process on a file that grows
 * with every card: a synchronous write of a megabyte of JSON blocks the whole
 * window, and auto-study saves every few hundred milliseconds. Writes to one
 * file are queued so two saves can never interleave into the same temp file.
 */
const writeQueues = new Map();

export async function writeSidecar(filePath, data, sidecar = sidecarPathFor(filePath)) {
  const payload = migrate(data, filePath);
  payload.updatedAt = new Date().toISOString();
  const json = JSON.stringify(payload, null, 2);

  const previous = writeQueues.get(sidecar) ?? Promise.resolve();
  const write = previous
    .catch(() => {})
    .then(async () => {
      const tmp = `${sidecar}.tmp`;
      await fs.promises.writeFile(tmp, json, 'utf8');
      await fs.promises.rename(tmp, sidecar);
    });

  writeQueues.set(sidecar, write);
  try {
    await write;
  } finally {
    if (writeQueues.get(sidecar) === write) writeQueues.delete(sidecar);
  }
  return { path: sidecar, updatedAt: payload.updatedAt };
}
