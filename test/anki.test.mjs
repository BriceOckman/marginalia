import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import AdmZip from 'adm-zip';
import initSqlJs from 'sql.js';

import {
  buildApkg,
  sanitizeDeckName,
  normalizeTag,
  toField,
  fieldChecksum,
} from '../electron/lib/anki.js';

const require = createRequire(import.meta.url);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-'));

test('deck names cannot smuggle in Anki subdeck separators', () => {
  assert.equal(sanitizeDeckName('Chapter::One'), 'Chapter-One');
  assert.equal(sanitizeDeckName('   '), 'Marginalia');
  assert.equal(sanitizeDeckName(undefined), 'Marginalia');
});

test('tags never contain whitespace or quotes', () => {
  assert.equal(normalizeTag('key concept'), 'key_concept');
  assert.equal(normalizeTag('  "quoted thing" '), 'quoted_thing');
});

test('field conversion escapes HTML but keeps line breaks', () => {
  assert.equal(toField('a < b\nc & d'), 'a &lt; b<br>c &amp; d');
});

test('field checksum matches Anki (sha1 first 8 hex digits)', () => {
  // sha1("Front") = 9f4ee8d8bbf0d3e4e0c9f0eb2b2b1c3a...  verified against the algorithm itself
  const expected = parseInt(
    require('node:crypto').createHash('sha1').update('Front', 'utf8').digest('hex').slice(0, 8),
    16
  );
  assert.equal(fieldChecksum('Front'), expected);
});

test('builds a real .apkg whose collection opens as SQLite', async () => {
  const out = path.join(tmp, 'deck.apkg');
  const result = await buildApkg({
    outPath: out,
    deckName: 'Kant: Prolegomena',
    extraTags: ['marginalia', 'from document'],
    cards: [
      { front: 'synthetic a priori', back: 'Judgments that add to a concept yet hold necessarily.', source: 'p. 14' },
      { front: 'analytic judgment', back: 'The predicate is contained in the subject.', tags: ['logic'] },
      { front: '', back: 'orphan back', tags: [] },
    ],
  });

  assert.equal(result.exported, 2);
  assert.equal(result.skipped.length, 1);
  assert.ok(fs.existsSync(out));

  const zip = new AdmZip(out);
  const names = zip.getEntries().map((e) => e.entryName).sort();
  assert.deepEqual(names, ['collection.anki2', 'media']);
  assert.equal(zip.getEntry('media').getData().toString(), '{}');

  const SQL = await initSqlJs({ wasmBinary: fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm')) });
  const db = new SQL.Database(zip.getEntry('collection.anki2').getData());

  const tables = db.exec("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")[0]
    .values.flat();
  assert.deepEqual(tables, ['cards', 'col', 'graves', 'notes', 'revlog']);

  const [colRow] = db.exec('SELECT ver, models, decks FROM col')[0].values;
  assert.equal(colRow[0], 11);

  const models = JSON.parse(colRow[1]);
  const model = Object.values(models)[0];
  assert.deepEqual(model.flds.map((f) => f.name), ['Front', 'Back', 'Source']);

  const decks = Object.values(JSON.parse(colRow[2])).map((d) => d.name).sort();
  assert.deepEqual(decks, ['Default', 'Kant: Prolegomena']);

  const notes = db.exec('SELECT flds, sfld, tags FROM notes ORDER BY id')[0].values;
  assert.equal(notes.length, 2);
  assert.equal(notes[0][0].split('').length, 3);
  assert.equal(notes[0][1], 'synthetic a priori');
  assert.match(notes[0][2], /marginalia/);
  assert.match(notes[0][2], /from_document/);
  assert.match(notes[1][2], /logic/);

  // Every note must have exactly one card, queued as new, with unique due positions.
  const cards = db.exec('SELECT nid, did, ord, type, queue, due FROM cards ORDER BY due')[0].values;
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((c) => c[5]), [0, 1]);
  assert.ok(cards.every((c) => c[3] === 0 && c[4] === 0 && c[2] === 0));

  const orphans = db.exec(
    'SELECT count(*) FROM cards WHERE nid NOT IN (SELECT id FROM notes)'
  )[0].values[0][0];
  assert.equal(orphans, 0);

  db.close();
});

test('refuses to export an empty deck', async () => {
  await assert.rejects(
    () => buildApkg({ outPath: path.join(tmp, 'empty.apkg'), deckName: 'x', cards: [] }),
    /no flashcards/i
  );
});
