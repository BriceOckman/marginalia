import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { assertInside } from '../electron/lib/paths.js';
import { entryPaths, getEntry } from '../electron/lib/library.js';
import { writeDeck, readDeck, writeFolderNotes } from '../electron/lib/folders.js';
import { readCachedPage } from '../electron/lib/ocr.js';

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-paths-'));
}

test('assertInside accepts children and rejects escapes and siblings', () => {
  const root = tmpRoot();
  try {
    assert.equal(assertInside(root, path.join(root, 'a', 'b.json')), path.join(root, 'a', 'b.json'));
    assert.throws(() => assertInside(root, path.join(root, '..', 'evil.json')), /escapes/);
    assert.throws(() => assertInside(root, `${root}-evil/x.json`), /escapes/);
    assert.throws(() => assertInside(root, '/etc/passwd'), /escapes/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('library entry paths reject traversal and malformed ids', () => {
  const root = tmpRoot();
  try {
    assert.throws(() => entryPaths(root, '../../settings'), /Not a library entry id/);
    assert.throws(() => entryPaths(root, 'chapter-5'), /Not a library entry id/);
    assert.throws(() => getEntry(root, '../_folders'), /Not in library|Not a library entry id/);
    const ok = entryPaths(root, 'chapter-5-3fa9c1d2', '../../settings.json');
    assert.equal(ok.doc, path.join(root, 'chapter-5-3fa9c1d2', 'settings.json'));
    // slugify() can leave a trailing hyphen when it slices a slug at 48
    // chars, producing a double hyphen before the hash; that generated
    // shape must stay valid (Codex review, PR #33).
    const boundary = entryPaths(root, `${'a'.repeat(47)}--abcdef01`, 'x.pdf');
    assert.equal(boundary.dir, path.join(root, `${'a'.repeat(47)}--abcdef01`));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('folder deck/notes writes reject unknown and traversing folder ids', () => {
  const root = tmpRoot();
  try {
    assert.throws(() => writeDeck(root, 'no-such-folder', { cards: [] }), /No such folder/);
    assert.throws(() => readDeck(root, '../../somewhere'), /No such folder|escapes/);
    assert.throws(() => writeFolderNotes(root, '../../somewhere', { html: 'x' }), /No such folder|escapes/);
    assert.equal(fs.existsSync(path.join(root, '..', 'somewhere')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('OCR cache rejects non-hash keys and traversing pages', async () => {
  const root = tmpRoot();
  try {
    await assert.rejects(() => readCachedPage({ contentHash: '../../settings', page: 1 }, { cacheDir: root }), /Invalid content hash/);
    await assert.rejects(
      () => readCachedPage({ contentHash: 'a'.repeat(64), page: '../../settings' }, { cacheDir: root }),
      /Invalid page/
    );
    // A valid key with nothing cached reads as null, not a throw.
    assert.equal(await readCachedPage({ contentHash: 'a'.repeat(64), page: 3 }, { cacheDir: root }), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
