import fs from 'node:fs';
import path from 'node:path';

import { listLibrary, getEntry, entryPaths } from './library.js';
import { readSidecar } from './sidecar.js';
import { assertInside } from './paths.js';

/**
 * Folders group readings for a class. A folder is a named set of library ids —
 * it owns no files and moves nothing on disk, so a reading can sit in several
 * folders at once and deleting a folder never touches a reading.
 *
 *   library/
 *     _folders.json                 ← the index (underscore can't collide with
 *                                      a reading id, which is slug + hash)
 *     _folders/<folderId>/deck.json ← the consolidated flashcard deck
 *     _folders/<folderId>/notes.json ← the folder's own notes sheet
 */

export const INDEX_FILE = '_folders.json';
export const FOLDERS_DIR = '_folders';

function indexPath(root) {
  return path.join(root, INDEX_FILE);
}

function folderDir(root, id) {
  return assertInside(path.join(root, FOLDERS_DIR), path.join(root, FOLDERS_DIR, id));
}

/**
 * The deck/quizzes/notes files live under a folder id the renderer supplies.
 * Containment alone isn't enough — a well-formed but unknown id would still
 * create directories and files — so these operations require the folder to
 * exist in the index, like rename/setReadings/aggregate already do.
 */
function requireFolder(root, id) {
  const folder = readIndex(root).folders.find((item) => item.id === id);
  if (!folder) throw new Error('No such folder.');
  return folder;
}

export function deckPath(root, id) {
  return path.join(folderDir(root, id), 'deck.json');
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readIndex(root) {
  try {
    const data = JSON.parse(fs.readFileSync(indexPath(root), 'utf8'));
    return {
      version: 1,
      folders: Array.isArray(data.folders) ? data.folders : [],
    };
  } catch {
    return { version: 1, folders: [] };
  }
}

function writeIndex(root, index) {
  writeJsonAtomic(indexPath(root), { ...index, version: 1 });
  return index;
}

function slugId(name) {
  const slug =
    String(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'folder';
  return `${slug}-${Math.random().toString(36).slice(2, 7)}`;
}

/* ------------------------------------------------------------------ */
/* CRUD                                                                */
/* ------------------------------------------------------------------ */

/** Folders with their reading counts, dropping ids whose reading is gone. */
export function listFolders(root) {
  const index = readIndex(root);
  const alive = new Set(listLibrary(root).map((entry) => entry.id));
  let changed = false;

  const folders = index.folders.map((folder) => {
    const readingIds = (folder.readingIds ?? []).filter((id) => alive.has(id));
    if (readingIds.length !== (folder.readingIds ?? []).length) changed = true;
    return { ...folder, readingIds };
  });

  if (changed) writeIndex(root, { ...index, folders });
  return folders.map((folder) => ({ ...folder, readingCount: folder.readingIds.length }));
}

export function createFolder(root, name) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('A folder needs a name.');

  const index = readIndex(root);
  if (index.folders.some((folder) => folder.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error(`There is already a folder called “${clean}”.`);
  }

  const folder = {
    id: slugId(clean),
    name: clean,
    createdAt: new Date().toISOString(),
    readingIds: [],
  };
  writeIndex(root, { ...index, folders: [...index.folders, folder] });
  return { ...folder, readingCount: 0 };
}

export function renameFolder(root, id, name) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('A folder needs a name.');
  const index = readIndex(root);
  const folder = index.folders.find((item) => item.id === id);
  if (!folder) throw new Error('No such folder.');
  folder.name = clean;
  writeIndex(root, index);
  return folder;
}

/** Deletes the folder and its consolidated deck. Readings are untouched. */
export function deleteFolder(root, id) {
  const index = readIndex(root);
  const folders = index.folders.filter((folder) => folder.id !== id);
  writeIndex(root, { ...index, folders });

  const dir = folderDir(root, id);
  if (path.dirname(dir) === path.resolve(root, FOLDERS_DIR) && fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return true;
}

export function setFolderReadings(root, id, readingIds) {
  const index = readIndex(root);
  const folder = index.folders.find((item) => item.id === id);
  if (!folder) throw new Error('No such folder.');

  const alive = new Set(listLibrary(root).map((entry) => entry.id));
  folder.readingIds = [...new Set(readingIds)].filter((readingId) => alive.has(readingId));
  writeIndex(root, index);
  return { ...folder, readingCount: folder.readingIds.length };
}

/** Which folders a reading belongs to — for the library row. */
export function foldersForReading(root, readingId) {
  return listFolders(root).filter((folder) => folder.readingIds.includes(readingId));
}

/* ------------------------------------------------------------------ */
/* Aggregation                                                         */
/* ------------------------------------------------------------------ */

/**
 * Everything the folder screen needs, in one call: each member reading with
 * its notes, cards and study ledger. Read-only — the folder never writes back
 * into a reading's sidecar.
 */
export function aggregateFolder(root, id) {
  const folder = listFolders(root).find((item) => item.id === id);
  if (!folder) throw new Error('No such folder.');

  const readings = [];
  for (const readingId of folder.readingIds) {
    let entry;
    try {
      entry = getEntry(root, readingId);
    } catch {
      continue; // listFolders already prunes, but a race is possible
    }
    const paths = entryPaths(root, readingId, entry.meta.name);
    const sidecar = readSidecar(paths.doc, paths.annotations);
    readings.push({
      id: readingId,
      name: entry.meta.name,
      docType: entry.meta.docType,
      annotations: sidecar.annotations ?? [],
      flashcards: sidecar.flashcards ?? [],
      noteSheet: sidecar.noteSheet ?? null,
      autoStudy: sidecar.autoStudy ?? {},
      summary: sidecar.summary ?? { overview: null, sections: [] },
    });
  }

  return {
    folder: { id: folder.id, name: folder.name, readingIds: folder.readingIds },
    readings,
    totals: {
      readings: readings.length,
      annotations: readings.reduce((sum, reading) => sum + reading.annotations.length, 0),
      flashcards: readings.reduce((sum, reading) => sum + reading.flashcards.length, 0),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Consolidated deck                                                   */
/* ------------------------------------------------------------------ */

export function quizzesPath(root, id) {
  return path.join(folderDir(root, id), 'quizzes.json');
}

export function readFolderQuizzes(root, id) {
  requireFolder(root, id);
  try {
    const data = JSON.parse(fs.readFileSync(quizzesPath(root, id), 'utf8'));
    return Array.isArray(data.quizzes) ? data.quizzes : [];
  } catch {
    return [];
  }
}

export function writeFolderQuizzes(root, id, quizzes) {
  requireFolder(root, id);
  writeJsonAtomic(quizzesPath(root, id), { version: 1, quizzes });
  return quizzes;
}

/* ------------------------------------------------------------------ */
/* The folder's own notes sheet                                        */
/* ------------------------------------------------------------------ */

/**
 * A folder owns one notes sheet of its own, for the thinking that spans its
 * readings rather than sitting inside any one of them. Same shape as a
 * reading's sheet, minus the page marks — there is no document behind it.
 */
export function notesPath(root, id) {
  return path.join(folderDir(root, id), 'notes.json');
}

export function readFolderNotes(root, id) {
  requireFolder(root, id);
  try {
    const data = JSON.parse(fs.readFileSync(notesPath(root, id), 'utf8'));
    const sheet = data.sheet ?? data;
    return {
      html: typeof sheet.html === 'string' ? sheet.html : '',
      quotes: Array.isArray(sheet.quotes) ? sheet.quotes : [],
      marks: sheet.marks && typeof sheet.marks === 'object' && !Array.isArray(sheet.marks) ? sheet.marks : {},
      updatedAt: typeof sheet.updatedAt === 'string' ? sheet.updatedAt : null,
    };
  } catch {
    return { html: '', quotes: [], marks: {}, updatedAt: null };
  }
}

export function writeFolderNotes(root, id, sheet) {
  requireFolder(root, id);
  const clean = {
    html: typeof sheet?.html === 'string' ? sheet.html : '',
    quotes: Array.isArray(sheet?.quotes) ? sheet.quotes : [],
    marks: sheet?.marks && typeof sheet.marks === 'object' && !Array.isArray(sheet.marks) ? sheet.marks : {},
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(notesPath(root, id), { version: 1, sheet: clean });
  return clean;
}

export function readDeck(root, id) {
  requireFolder(root, id);
  try {
    const deck = JSON.parse(fs.readFileSync(deckPath(root, id), 'utf8'));
    return {
      cards: Array.isArray(deck.cards) ? deck.cards : [],
      builtAt: deck.builtAt ?? null,
      model: deck.model ?? null,
      stats: deck.stats ?? null,
    };
  } catch {
    return { cards: [], builtAt: null, model: null, stats: null };
  }
}

export function writeDeck(root, id, deck) {
  requireFolder(root, id);
  writeJsonAtomic(deckPath(root, id), { ...deck, version: 1 });
  return readDeck(root, id);
}

export function clearDeck(root, id) {
  requireFolder(root, id);
  const file = deckPath(root, id);
  if (fs.existsSync(file)) fs.rmSync(file);
  return readDeck(root, id);
}
