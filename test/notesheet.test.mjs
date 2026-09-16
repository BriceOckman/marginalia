import test from 'node:test';
import assert from 'node:assert/strict';

import {
  state,
  normalizeNoteSheet,
  getNoteSheet,
  getNoteSection,
  ensureNoteSection,
  saveNoteSection,
  addNoteQuote,
  summarizeNoteSheet,
} from '../src/store.js';

function freshSidecar(noteSheet = null) {
  // state.doc stays null so the debounced persist() flush is a no-op in node.
  state.doc = null;
  state.sidecar = { noteSheet };
}

/* ---------------- normalizeNoteSheet ---------------- */

test('normalizeNoteSheet brings junk into shape and sorts by page', () => {
  const sheet = normalizeNoteSheet({
    sections: [
      { id: 'b', page: 3, html: '<p>three</p>' },
      { id: 'a', page: 1, html: '<p>one</p>', quotes: [{ id: 'q1', text: 't', scope: 'page:1', selector: {} }] },
      null,
      { id: 'c', html: '<p>unpaged</p>' },
      { id: 'd', page: 2, html: 42, quotes: 'nope' },
    ],
  });
  assert.deepEqual(sheet.sections.map((s) => s.id), ['a', 'd', 'b', 'c']);
  assert.equal(sheet.sections[0].pageLabel, 'p. 1');
  assert.equal(sheet.sections[3].pageLabel, 'Notes');
  assert.equal(sheet.sections[3].page, null);
  assert.equal(sheet.sections[1].html, '');
  assert.deepEqual(sheet.sections[1].quotes, []);
  assert.equal(sheet.sections[0].quotes.length, 1);
});

test('normalizeNoteSheet tolerates null and non-objects', () => {
  assert.deepEqual(normalizeNoteSheet(null).sections, []);
  assert.deepEqual(normalizeNoteSheet(undefined).sections, []);
  assert.deepEqual(normalizeNoteSheet('junk').sections, []);
});

/* ---------------- sections ---------------- */

test('ensureNoteSection creates once and getNoteSection finds it', () => {
  freshSidecar();
  const first = ensureNoteSection(2, 'p. 2');
  assert.equal(first.page, 2);
  assert.equal(first.pageLabel, 'p. 2');
  assert.equal(getNoteSection(2)?.id, first.id);
  const again = ensureNoteSection(2, 'p. 2');
  assert.equal(again.id, first.id);
  assert.equal(getNoteSheet().sections.length, 1);
});

test('ensureNoteSection falls back to a Notes label without a page', () => {
  freshSidecar();
  const section = ensureNoteSection(null);
  assert.equal(section.page, null);
  assert.equal(section.pageLabel, 'Notes');
  assert.equal(getNoteSection(null)?.id, section.id);
});

/* ---------------- saving + quotes ---------------- */

test('saveNoteSection stores html and prunes quotes whose figure was deleted', () => {
  freshSidecar();
  const section = ensureNoteSection(1, 'p. 1');
  const q1 = addNoteQuote(section.id, { text: 'kept', scope: 'page:1', selector: { start: 0, end: 4 } });
  const q2 = addNoteQuote(section.id, { text: 'dropped', scope: 'page:1', selector: { start: 5, end: 9 } });
  assert.ok(q1 && q2);

  saveNoteSection(section.id, `<p>hello</p><figure class="note-quote" data-quote-id="${q1}"><blockquote>kept</blockquote></figure>`);
  const kept = getNoteSection(1).quotes.map((q) => q.id);
  assert.deepEqual(kept, [q1]);
});

test('addNoteQuote on a missing section returns null', () => {
  freshSidecar();
  assert.equal(addNoteQuote('nope', { text: 'x', scope: 'page:1', selector: {} }), null);
  assert.equal(saveNoteSection('nope', '<p>x</p>'), null);
});

/* ---------------- summarizeNoteSheet ---------------- */

test('summarizeNoteSheet strips tags, skips empty sections, truncates', () => {
  const preview = summarizeNoteSheet(
    {
      sections: [
        { id: 'a', page: 1, pageLabel: 'p. 1', html: '<h1>Title</h1><p>Some <b>bold</b> words here.</p>' },
        { id: 'b', page: 2, pageLabel: 'p. 2', html: '<p>   </p>' },
        { id: 'c', page: 3, pageLabel: 'p. 3', html: `<p>${'x'.repeat(300)}</p>` },
      ],
    },
    60
  );
  assert.equal(preview.length, 2);
  assert.equal(preview[0].pageLabel, 'p. 1');
  assert.equal(preview[0].snippet, 'Title Some bold words here.');
  assert.ok(preview[1].snippet.endsWith('…'));
  assert.ok(preview[1].snippet.length <= 61);
});

test('summarizeNoteSheet on an empty sheet is empty', () => {
  assert.deepEqual(summarizeNoteSheet(null), []);
});
