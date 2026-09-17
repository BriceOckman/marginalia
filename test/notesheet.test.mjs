import test from 'node:test';
import assert from 'node:assert/strict';

import {
  state,
  normalizeNoteSheet,
  getNoteSheet,
  saveNoteSheet,
  addNoteQuote,
  getNoteQuote,
  rememberNoteMark,
  noteSheetRuns,
  summarizeNoteSheet,
} from '../src/store.js';

function freshSidecar(noteSheet = null) {
  // state.doc stays null so the debounced persist() flush is a no-op in node.
  state.doc = null;
  state.sidecar = { noteSheet };
}

/* ---------------- normalizeNoteSheet ---------------- */

test('normalizeNoteSheet keeps a continuous sheet as it is', () => {
  const sheet = normalizeNoteSheet({
    html: '<p data-mark="page:2" data-gutter="p. 2">two</p>',
    quotes: [{ id: 'q1', text: 't', scope: 'page:2', selector: {} }],
    marks: { 'page:2': 'p. 2', 'page:9': 42 },
  });
  assert.equal(sheet.html, '<p data-mark="page:2" data-gutter="p. 2">two</p>');
  assert.equal(sheet.quotes.length, 1);
  assert.deepEqual(sheet.marks, { 'page:2': 'p. 2' });
});

test('normalizeNoteSheet folds the older page-sectioned shape into one document', () => {
  const sheet = normalizeNoteSheet({
    sections: [
      { id: 'b', page: 3, pageLabel: 'p. 3', html: '<p>three</p><p>more three</p>' },
      {
        id: 'a',
        page: 1,
        pageLabel: 'p. 1',
        html: '<h2>one</h2>',
        quotes: [{ id: 'q1', text: 't', scope: 'page:1', selector: {} }],
      },
      null,
      { id: 'c', html: 'loose text' },
      { id: 'empty', page: 2, html: '   ' },
    ],
  });

  // Page order is preserved, the first block of each run carries the label,
  // and the blocks that follow carry only the mark.
  assert.equal(
    sheet.html,
    '<h2 data-mark="page:1" data-gutter="p. 1">one</h2>' +
      '<p data-mark="page:3" data-gutter="p. 3">three</p><p>more three</p>' +
      '<p data-mark="sheet" data-gutter="Notes">loose text</p>'
  );
  assert.equal(sheet.quotes.length, 1);
  assert.equal(sheet.marks['page:1'], 'p. 1');
  assert.equal(sheet.marks['page:3'], 'p. 3');
});

test('normalizeNoteSheet tolerates null and non-objects', () => {
  for (const raw of [null, undefined, 'junk', { html: 7, quotes: 'no', marks: [] }]) {
    const sheet = normalizeNoteSheet(raw);
    assert.equal(sheet.html, '');
    assert.deepEqual(sheet.quotes, []);
    assert.deepEqual(sheet.marks, {});
  }
});

/* ---------------- saving ---------------- */

test('saveNoteSheet stores the text and stamps updatedAt', () => {
  freshSidecar();
  const sheet = saveNoteSheet('<p data-mark="page:1" data-gutter="p. 1">hello</p>');
  assert.match(sheet.html, /hello/);
  assert.ok(sheet.updatedAt);
  assert.equal(getNoteSheet().html, sheet.html);
});

test('saveNoteSheet prunes quotes whose figure was deleted from the text', () => {
  freshSidecar();
  const kept = addNoteQuote({ text: 'kept', scope: 'page:1', selector: { start: 0, end: 4 } });
  const dropped = addNoteQuote({ text: 'dropped', scope: 'page:1', selector: { start: 5, end: 9 } });
  assert.ok(kept && dropped);
  assert.equal(getNoteQuote(kept)?.text, 'kept');

  saveNoteSheet(`<p>note</p><figure class="note-quote" data-quote-id="${kept}"><blockquote>kept</blockquote></figure>`);
  assert.deepEqual(getNoteSheet().quotes.map((quote) => quote.id), [kept]);
  assert.equal(getNoteQuote(dropped), null);
});

test('a sheet needs a sidecar: the writers no-op without one', () => {
  state.doc = null;
  state.sidecar = null;
  assert.equal(getNoteSheet(), null);
  assert.equal(saveNoteSheet('<p>x</p>'), null);
  assert.equal(addNoteQuote({ text: 'x', scope: 'page:1', selector: {} }), null);
  assert.equal(rememberNoteMark('page:1', 'p. 1'), null);
});

test('addNoteQuote refuses a quote with nothing to anchor it', () => {
  freshSidecar();
  assert.equal(addNoteQuote({ text: 'x', scope: '', selector: {} }), null);
  assert.equal(addNoteQuote({ text: 'x', scope: 'page:1', selector: null }), null);
  assert.deepEqual(getNoteSheet().quotes, []);
});

/* ---------------- marks ---------------- */

test('rememberNoteMark keeps the label a mark was written under', () => {
  freshSidecar();
  assert.equal(rememberNoteMark('heading:methods', 'Methods'), 'Methods');
  assert.equal(getNoteSheet().marks['heading:methods'], 'Methods');
  // Same label again is a no-op, a new one wins.
  assert.equal(rememberNoteMark('heading:methods', 'Methods'), 'Methods');
  rememberNoteMark('heading:methods', 'Methods and materials');
  assert.equal(getNoteSheet().marks['heading:methods'], 'Methods and materials');
});

/* ---------------- runs ---------------- */

test('noteSheetRuns groups blocks under the label that opens each run', () => {
  const runs = noteSheetRuns(
    '<p data-mark="page:1" data-gutter="p. 1">first</p><p data-mark="page:1">still first</p>' +
      '<h2 data-mark="page:4" data-gutter="p. 4">fourth</h2>'
  );
  assert.deepEqual(
    runs.map((run) => run.label),
    ['p. 1', 'p. 4']
  );
  assert.match(runs[0].html, /still first/);
});

test('noteSheetRuns labels text written before any mark as unlabeled', () => {
  const runs = noteSheetRuns('<p>no mark yet</p><p data-mark="page:2" data-gutter="p. 2">second</p>');
  assert.equal(runs.length, 2);
  assert.equal(runs[0].label, null);
  assert.equal(runs[1].label, 'p. 2');
});

test('noteSheetRuns drops runs that hold no text', () => {
  assert.deepEqual(noteSheetRuns(''), []);
  assert.deepEqual(noteSheetRuns('<p><br></p>'), []);
});

/* ---------------- summarizeNoteSheet ---------------- */

test('summarizeNoteSheet strips tags, skips empty runs, truncates', () => {
  const preview = summarizeNoteSheet(
    {
      html:
        '<h1 data-mark="page:1" data-gutter="p. 1">Title</h1><p data-mark="page:1">Some <b>bold</b> words here.</p>' +
        '<p data-mark="page:2" data-gutter="p. 2"><br></p>' +
        `<p data-mark="page:3" data-gutter="p. 3">${'x'.repeat(300)}</p>`,
    },
    60
  );
  assert.equal(preview.length, 2);
  assert.equal(preview[0].pageLabel, 'p. 1');
  assert.equal(preview[0].snippet, 'Title Some bold words here.');
  assert.equal(preview[1].pageLabel, 'p. 3');
  assert.ok(preview[1].snippet.endsWith('…'));
  assert.ok(preview[1].snippet.length <= 61);
});

test('summarizeNoteSheet reads a sheet still stored in the older shape', () => {
  const preview = summarizeNoteSheet({
    sections: [{ id: 'a', page: 2, pageLabel: 'p. 2', html: '<p>from the old shape</p>' }],
  });
  assert.deepEqual(preview, [{ pageLabel: 'p. 2', snippet: 'from the old shape' }]);
});

test('summarizeNoteSheet on an empty sheet is empty', () => {
  assert.deepEqual(summarizeNoteSheet(null), []);
});
