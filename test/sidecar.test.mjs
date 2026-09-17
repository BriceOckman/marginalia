import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  readSidecar,
  writeSidecar,
  sidecarPathFor,
  emptySidecar,
  SIDECAR_VERSION,
} from '../electron/lib/sidecar.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-sidecar-'));
const docPath = path.join(tmp, 'paper.pdf');
fs.writeFileSync(docPath, 'pretend pdf');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('the sidecar sits beside the document', () => {
  assert.equal(sidecarPathFor('/a/b/paper.pdf'), '/a/b/paper.pdf.annotations.json');
});

test('a document with no sidecar reads as an empty one', () => {
  const data = readSidecar(path.join(tmp, 'never-annotated.pdf'));
  assert.equal(data.version, SIDECAR_VERSION);
  assert.deepEqual(data.annotations, []);
  assert.deepEqual(data.flashcards, []);
  assert.equal(data.summary.overview, null);
});

test('annotations, cards and summaries round-trip unchanged', async () => {
  const data = emptySidecar(docPath);
  data.document.contentHash = 'abc123';
  data.annotations.push({
    id: 'hl_1',
    scope: 'page:3',
    selector: { start: 10, end: 24, exact: 'synthetic a priori', prefix: 'the ', suffix: ' is' },
    color: 'yellow',
    note: 'compare with Hume',
  });
  data.flashcards.push({ id: 'fc_1', front: 'synthetic a priori', back: 'judgments that…', annotationId: 'hl_1' });
  data.summary.overview = { text: '## In one paragraph\nKant argues…', model: 'test-model' };
  data.summary.sections.push({ id: 'outline:0:1', title: 'Preface', text: 'A short preface.' });

  await writeSidecar(docPath, data);
  assert.ok(fs.existsSync(sidecarPathFor(docPath)));

  const back = readSidecar(docPath);
  assert.equal(back.annotations[0].selector.exact, 'synthetic a priori');
  assert.equal(back.annotations[0].note, 'compare with Hume');
  assert.equal(back.flashcards[0].annotationId, 'hl_1');
  assert.match(back.summary.overview.text, /Kant argues/);
  assert.equal(back.summary.sections[0].title, 'Preface');
  assert.equal(back.document.contentHash, 'abc123');
  assert.ok(back.updatedAt);
});

test('writes are atomic and leave no temp file behind', async () => {
  await writeSidecar(docPath, readSidecar(docPath));
  const leftovers = fs.readdirSync(tmp).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('a corrupt sidecar is quarantined rather than losing the document', () => {
  const broken = path.join(tmp, 'broken.pdf');
  fs.writeFileSync(broken, 'x');
  fs.writeFileSync(sidecarPathFor(broken), '{ this is not json ');

  const data = readSidecar(broken);
  assert.deepEqual(data.annotations, []);
  assert.ok(data.recoveredFrom, 'should name the quarantined copy');

  const quarantined = fs.readdirSync(tmp).filter((name) => name.includes('.corrupt-'));
  assert.equal(quarantined.length, 1);
  assert.match(fs.readFileSync(path.join(tmp, quarantined[0]), 'utf8'), /not json/);
});

test('sidecars missing newer collections are migrated, not rejected', () => {
  const old = path.join(tmp, 'old.pdf');
  fs.writeFileSync(old, 'x');
  fs.writeFileSync(
    sidecarPathFor(old),
    JSON.stringify({ version: 0, annotations: [{ id: 'hl_old' }] })
  );

  const data = readSidecar(old);
  assert.equal(data.version, SIDECAR_VERSION);
  assert.equal(data.annotations.length, 1);
  assert.deepEqual(data.flashcards, []);
  assert.deepEqual(data.conversations, []);
  assert.deepEqual(data.summary.sections, []);
});

test('concurrent saves queue instead of clobbering each other mid-write', async () => {
  const doc = path.join(tmp, 'busy.pdf');
  fs.writeFileSync(doc, 'x');

  // Auto-study saves every few hundred ms while the page keeps growing; two
  // writes must never interleave into the same temp file.
  const saves = Array.from({ length: 12 }, (_, n) => {
    const data = emptySidecar(doc);
    data.flashcards = Array.from({ length: n + 1 }, (_, i) => ({ id: `fc${i}`, front: `t${i}`, back: 'b' }));
    return writeSidecar(doc, data);
  });
  const results = await Promise.all(saves);

  assert.equal(results.length, 12);
  assert.deepEqual(
    fs.readdirSync(tmp).filter((name) => name.startsWith('busy.pdf') && name.endsWith('.tmp')),
    [],
    'no temp file survives'
  );
  const final = readSidecar(doc);
  assert.equal(final.flashcards.length, 12, 'the last write wins, whole');
});

/* ------------------------------------------------------------------ */
/* The fact sweep: auto-study no longer highlights claims              */
/* ------------------------------------------------------------------ */

test("a reading studied under the old behaviour loses its fact highlights and their cards", async () => {
  const doc = path.join(tmp, 'studied-before.pdf');
  fs.writeFileSync(doc, 'pretend pdf');
  await writeSidecar(doc, {
    ...emptySidecar(doc),
    annotations: [
      { id: 'a1', tags: ['vocab', 'term', 'auto'], selector: { exact: 'Leviathan' }, note: 'Hobbes, 1651.' },
      { id: 'a2', tags: ['fact', 'auto'], selector: { exact: 'A claim the model liked.' } },
      { id: 'a3', tags: [], selector: { exact: 'A passage I highlighted myself.' } },
    ],
    flashcards: [
      { id: 'c1', tags: ['vocab', 'auto'], annotationId: 'a1', front: 'Leviathan', back: 'Hobbes, 1651.' },
      { id: 'c2', tags: ['fact', 'auto'], annotationId: 'a2', front: 'Why did…?', back: 'Because…' },
      { id: 'c3', tags: [], annotationId: 'a3', front: 'My own card', back: 'My own answer' },
      { id: 'c4', tags: [], front: 'A card I wrote with no highlight', back: 'still mine' },
    ],
    studyOptions: { cardsPerPage: 7 },
  });

  const swept = readSidecar(doc);
  assert.deepEqual(swept.annotations.map((item) => item.id), ['a1', 'a3'], 'only the fact highlight goes');
  assert.deepEqual(
    swept.flashcards.map((card) => card.id),
    ['c1', 'c3', 'c4'],
    "the fact's card goes with it; vocabulary and the reader's own cards stay"
  );
  assert.equal(swept.studyOptions.cardsPerPage, undefined, 'the per-reading card cap went with the feature');
});

test('a card orphaned by the sweep goes even if it was not tagged', async () => {
  const doc = path.join(tmp, 'orphans.pdf');
  fs.writeFileSync(doc, 'pretend pdf');
  await writeSidecar(doc, {
    ...emptySidecar(doc),
    annotations: [{ id: 'f1', tags: ['fact', 'auto'], selector: { exact: 'A claim.' } }],
    flashcards: [{ id: 'k1', tags: ['auto'], annotationId: 'f1', front: 'Why?', back: 'Because.' }],
  });

  const swept = readSidecar(doc);
  assert.deepEqual(swept.annotations, []);
  assert.deepEqual(swept.flashcards, [], 'a card pointing at a swept highlight has lost its source');
});

test('a reading with nothing from the old behaviour is untouched by the sweep', async () => {
  const doc = path.join(tmp, 'clean.pdf');
  fs.writeFileSync(doc, 'pretend pdf');
  const annotations = [{ id: 'v1', tags: ['vocab', 'person', 'auto'], selector: { exact: 'King John' } }];
  await writeSidecar(doc, { ...emptySidecar(doc), annotations });

  const read = readSidecar(doc);
  assert.deepEqual(read.annotations.map((item) => item.id), ['v1']);
});

test('vocabulary highlights from the blue era come forward green', async () => {
  const doc = path.join(tmp, 'blue-era.pdf');
  fs.writeFileSync(doc, 'pretend pdf');
  await writeSidecar(doc, {
    ...emptySidecar(doc),
    annotations: [
      { id: 'v1', tags: ['vocab', 'term', 'auto'], color: 'blue', selector: { exact: 'Leviathan' } },
      { id: 'v2', tags: ['vocab', 'person', 'auto'], color: 'green', selector: { exact: 'King John' } },
      { id: 'm1', tags: [], color: 'blue', selector: { exact: 'a passage I marked blue myself' } },
      { id: 'm2', tags: ['vocab'], color: 'pink', selector: { exact: 'my own colour on a term' } },
    ],
  });

  const read = readSidecar(doc);
  const byId = Object.fromEntries(read.annotations.map((item) => [item.id, item]));
  assert.equal(byId.v1.color, 'green', 'an auto vocabulary highlight is green however old it is');
  assert.equal(byId.v2.color, 'green');
  assert.equal(byId.m1.color, 'blue', "the reader's own blue highlight is left alone");
  assert.equal(byId.m2.color, 'pink', 'a colour the reader chose on a term is theirs');
});
