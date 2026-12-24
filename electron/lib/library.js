import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { docTypeFor } from './docs.js';
import { readSidecar, writeSidecar } from './sidecar.js';
import { assertInside } from './paths.js';

/**
 * The library: one folder per document, holding a copy of the original, its
 * annotations, and any derived caches. The user's original file is read once
 * at import and never touched again.
 *
 *   library/
 *     chapter-5-3fa9c1d2/
 *       Chapter 5.pdf          ← copy of the original
 *       annotations.json       ← highlights, cards, summaries, conversations
 *       meta.json              ← id, origin, timestamps
 *       cache/                 ← DOCX→HTML render, OCR results (safe to delete)
 */

export const META_FILE = 'meta.json';
export const ANNOTATIONS_FILE = 'annotations.json';

function hashFile(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/** "Chapter 5 (final).PDF" -> "chapter-5-final" */
export function slugify(name) {
  return (
    String(name)
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'document'
  );
}

export function entryIdFor(fileName, contentHash) {
  return `${slugify(path.parse(fileName).name)}-${contentHash.slice(0, 8)}`;
}

/**
 * Entry ids are generated: slug + '-' + first 8 hex of the content hash.
 * slugify() slices the slug to 48 chars after trimming, so a slug cut at
 * the boundary can end in a hyphen and the id contains '--' before the
 * hash — that shape must stay valid or existing entries vanish.
 */
const ENTRY_ID_RE = /^[a-z0-9][a-z0-9-]*-[0-9a-f]{8}$/;

export function isEntryId(id) {
  return typeof id === 'string' && ENTRY_ID_RE.test(id);
}

/** Every path that belongs to one library entry. */
export function entryPaths(root, id, docName) {
  if (!isEntryId(id)) throw new Error(`Not a library entry id: ${id}`);
  const dir = assertInside(root, path.join(root, id));
  return {
    dir,
    meta: path.join(dir, META_FILE),
    annotations: path.join(dir, ANNOTATIONS_FILE),
    // A name read back from meta.json is data, not a path: basename only,
    // so a tampered meta can't point the doc read/write outside the entry.
    doc: docName ? path.join(dir, path.basename(docName)) : null,
    cache: path.join(dir, 'cache'),
    ocr: path.join(dir, 'cache', 'ocr'),
  };
}

function readMeta(root, id) {
  let meta;
  try {
    ({ meta } = entryPaths(root, id));
  } catch {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(meta, 'utf8'));
  } catch {
    return null;
  }
}

function writeMeta(root, meta) {
  const paths = entryPaths(root, meta.id);
  fs.mkdirSync(paths.dir, { recursive: true });
  const tmp = `${paths.meta}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2));
  fs.renameSync(tmp, paths.meta);
  return meta;
}

/**
 * Copy a document into the library. Importing the same bytes twice returns
 * the existing entry rather than making a second copy. A legacy
 * `<file>.annotations.json` sitting beside the original is carried over.
 */
export function importDocument(root, sourcePath) {
  if (!fs.existsSync(sourcePath)) throw new Error(`File not found: ${sourcePath}`);
  const docType = docTypeFor(sourcePath);
  const name = path.basename(sourcePath);
  const contentHash = hashFile(sourcePath);
  const id = entryIdFor(name, contentHash);
  const paths = entryPaths(root, id, name);

  const existing = readMeta(root, id);
  if (existing && fs.existsSync(path.join(paths.dir, existing.name))) {
    return { ...touch(root, existing), alreadyImported: true };
  }

  fs.mkdirSync(paths.cache, { recursive: true });
  fs.copyFileSync(sourcePath, paths.doc);

  const legacySidecar = `${sourcePath}.annotations.json`;
  let migrated = false;
  if (fs.existsSync(legacySidecar) && !fs.existsSync(paths.annotations)) {
    fs.copyFileSync(legacySidecar, paths.annotations);
    migrated = true;
  }

  const now = new Date().toISOString();
  const meta = writeMeta(root, {
    id,
    name,
    docType,
    contentHash,
    size: fs.statSync(paths.doc).size,
    importedFrom: sourcePath,
    importedAt: now,
    lastOpenedAt: now,
  });
  return { ...meta, alreadyImported: false, migratedAnnotations: migrated };
}

export function getEntry(root, id) {
  const meta = readMeta(root, id);
  if (!meta) throw new Error(`Not in library: ${id}`);
  const paths = entryPaths(root, id, meta.name);
  if (!fs.existsSync(paths.doc)) throw new Error(`Library copy is missing: ${paths.doc}`);
  return { meta, paths };
}

export function touch(root, meta) {
  return writeMeta(root, { ...meta, lastOpenedAt: new Date().toISOString() });
}

/** Entries newest-opened first, with a couple of counts for the library screen. */
export function listLibrary(root) {
  if (!fs.existsSync(root)) return [];
  const entries = [];
  for (const dirent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const meta = readMeta(root, dirent.name);
    if (!meta) continue;
    const paths = entryPaths(root, dirent.name, meta.name);
    if (!fs.existsSync(paths.doc)) continue;
    let counts = { annotations: 0, flashcards: 0, hasSummary: false };
    try {
      const sidecar = JSON.parse(fs.readFileSync(paths.annotations, 'utf8'));
      counts = {
        annotations: sidecar.annotations?.length ?? 0,
        flashcards: sidecar.flashcards?.length ?? 0,
        hasSummary: Boolean(sidecar.summary?.overview),
      };
    } catch {
      /* no annotations yet */
    }
    entries.push({ ...meta, dir: paths.dir, ...counts });
  }
  return entries.sort((a, b) => String(b.lastOpenedAt).localeCompare(String(a.lastOpenedAt)));
}

export function removeEntry(root, id) {
  const { dir } = entryPaths(root, id);
  // Refuse anything that is not a direct child of the library root.
  if (path.dirname(dir) !== path.resolve(root) || !fs.existsSync(dir)) {
    throw new Error(`Not a library entry: ${id}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

export function readEntrySidecar(root, id) {
  const { meta, paths } = getEntry(root, id);
  const sidecar = readSidecar(paths.doc, paths.annotations);
  sidecar.document = { ...sidecar.document, name: meta.name, docType: meta.docType, contentHash: meta.contentHash };
  return sidecar;
}

export function writeEntrySidecar(root, id, data) {
  const { paths } = getEntry(root, id);
  return writeSidecar(paths.doc, data, paths.annotations);
}
