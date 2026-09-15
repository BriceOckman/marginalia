import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  importDocument,
  listLibrary,
  removeEntry,
  getEntry,
  readEntrySidecar,
  writeEntrySidecar,
  entryIdFor,
  slugify,
} from '../electron/lib/library.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-lib-'));
const root = path.join(tmp, 'library');
const originals = path.join(tmp, 'originals');
fs.mkdirSync(originals, { recursive: true });

function original(name, content) {
  const file = path.join(originals, name);
  fs.writeFileSync(file, content);
  return file;
}

test('entry ids are readable and content-addressed', () => {
  assert.equal(slugify('Chapter 5 (final)'), 'chapter-5-final');
  assert.equal(slugify('Zürich Ökonomie'), 'zurich-okonomie');
  assert.equal(entryIdFor('Chapter 5.pdf', 'abcdef0123456789'), 'chapter-5-abcdef01');
});

test('importing copies the file and leaves the original untouched', () => {
  const src = original('Chapter 5.pdf', '%PDF-1.4 fake');
  const before = fs.statSync(src).mtimeMs;

  const entry = importDocument(root, src);
  assert.equal(entry.alreadyImported, false);
  assert.equal(entry.name, 'Chapter 5.pdf');
  assert.equal(entry.docType, 'pdf');

  const { paths } = getEntry(root, entry.id);
  assert.ok(fs.existsSync(paths.doc), 'copy exists inside library');
  assert.equal(fs.readFileSync(paths.doc, 'utf8'), '%PDF-1.4 fake');
  assert.ok(fs.existsSync(paths.meta));
  assert.equal(path.dirname(paths.doc), path.join(root, entry.id));

  assert.equal(fs.statSync(src).mtimeMs, before, 'original not modified');
  assert.ok(!fs.existsSync(`${src}.annotations.json`), 'no sidecar beside the original');
});

test('annotations live beside the copy, not the original', async () => {
  const src = original('paper.pdf', 'paper bytes');
  const entry = importDocument(root, src);

  const sidecar = readEntrySidecar(root, entry.id);
  assert.deepEqual(sidecar.annotations, []);
  assert.equal(sidecar.document.name, 'paper.pdf');
  assert.equal(sidecar.document.contentHash, entry.contentHash);

  sidecar.annotations.push({ id: 'hl_1', scope: 'page:1', selector: { exact: 'x' }, color: 'yellow' });
  await writeEntrySidecar(root, entry.id, sidecar);

  const { paths } = getEntry(root, entry.id);
  assert.ok(fs.existsSync(paths.annotations));
  assert.equal(readEntrySidecar(root, entry.id).annotations.length, 1);
  assert.ok(!fs.existsSync(`${src}.annotations.json`));
});

test('importing the same bytes twice reuses the entry', () => {
  const src = original('dup.pdf', 'same bytes');
  const first = importDocument(root, src);
  const again = importDocument(root, src);
  assert.equal(again.id, first.id);
  assert.equal(again.alreadyImported, true);

  // Same bytes under a different name still dedupes on content.
  const renamed = original('dup-renamed.pdf', 'same bytes');
  const third = importDocument(root, renamed);
  assert.notEqual(third.id, first.id, 'different name gives a different id');
  assert.equal(third.contentHash, first.contentHash);
});

test('a legacy sidecar beside the original is carried into the library', () => {
  const src = original('legacy.pdf', 'legacy bytes');
  fs.writeFileSync(
    `${src}.annotations.json`,
    JSON.stringify({ version: 1, annotations: [{ id: 'hl_old', scope: 'page:2', selector: { exact: 'old' } }], flashcards: [] })
  );

  const entry = importDocument(root, src);
  assert.equal(entry.migratedAnnotations, true);
  const sidecar = readEntrySidecar(root, entry.id);
  assert.equal(sidecar.annotations[0].id, 'hl_old');
});

test('the library lists entries with counts, newest-opened first', () => {
  const entries = listLibrary(root);
  assert.ok(entries.length >= 4);
  const paper = entries.find((entry) => entry.name === 'paper.pdf');
  assert.equal(paper.annotations, 1);
  assert.equal(paper.flashcards, 0);
  assert.ok(paper.dir.startsWith(root));
  for (let i = 1; i < entries.length; i += 1) {
    assert.ok(entries[i - 1].lastOpenedAt >= entries[i].lastOpenedAt);
  }
});

test('removing an entry deletes only that folder', () => {
  const entries = listLibrary(root);
  const target = entries.find((entry) => entry.name === 'dup.pdf');
  removeEntry(root, target.id);
  assert.ok(!fs.existsSync(path.join(root, target.id)));
  assert.equal(listLibrary(root).length, entries.length - 1);
  assert.ok(fs.existsSync(path.join(originals, 'dup.pdf')), 'original survives');
});

test('remove refuses paths that are not library entries', () => {
  assert.throws(() => removeEntry(root, '../originals'), /Not a library entry/);
  assert.throws(() => removeEntry(root, 'does-not-exist'), /Not a library entry/);
});

test('unsupported files are rejected before anything is copied', () => {
  const src = original('notes.txt', 'plain');
  assert.throws(() => importDocument(root, src), /Unsupported file type/);
  assert.ok(!fs.existsSync(path.join(root, 'notes-')), 'nothing created');
});
