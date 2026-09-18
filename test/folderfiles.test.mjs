import test from 'node:test';
import assert from 'node:assert/strict';

import { basename, dedupAppend, summarizeFolderAdd, summarizeLibraryAdd } from '../src/folderfiles.js';

/* ------------------------------------------------------------------ */
/* basename                                                            */
/* ------------------------------------------------------------------ */

test('basename handles both path separators', () => {
  assert.equal(basename('/home/user/docs/paper.pdf'), 'paper.pdf');
  assert.equal(basename('C:\\Users\\user\\docs\\paper.pdf'), 'paper.pdf');
  assert.equal(basename('paper.pdf'), 'paper.pdf');
  assert.equal(basename(''), '');
});

/* ------------------------------------------------------------------ */
/* dedupAppend                                                         */
/* ------------------------------------------------------------------ */

test('dedupAppend appends only new ids', () => {
  assert.deepEqual(dedupAppend(['a', 'b'], ['b', 'c', 'a', 'd']), ['a', 'b', 'c', 'd']);
});

test('dedupAppend dedups within the new ids too', () => {
  assert.deepEqual(dedupAppend([], ['a', 'a', 'b']), ['a', 'b']);
});

test('dedupAppend leaves the list untouched when everything is new-free', () => {
  assert.deepEqual(dedupAppend(['a'], []), ['a']);
});

/* ------------------------------------------------------------------ */
/* summarizeFolderAdd                                                  */
/* ------------------------------------------------------------------ */

test('batch summary: added files', () => {
  const out = summarizeFolderAdd({ appended: 3, alreadyImported: 0, failed: [] }, 'Chem 101');
  assert.equal(out.text, '\u201cChem 101\u201d: 3 added');
  assert.equal(out.kind, 'info');
});

test('batch summary: mixes added and already-imported', () => {
  const out = summarizeFolderAdd({ appended: 1, alreadyImported: 2, failed: [] }, 'Chem 101');
  assert.equal(out.text, '\u201cChem 101\u201d: 1 added \u00b7 2 already in the library');
});

test('batch summary: nothing to do', () => {
  const out = summarizeFolderAdd({ appended: 0, alreadyImported: 0, failed: [] }, 'Chem 101');
  assert.equal(out.kind, 'info');
  assert.ok(out.text.length > 0);
});

test('batch summary: failures are errors and name the file and reason', () => {
  const out = summarizeFolderAdd(
    {
      appended: 1,
      alreadyImported: 0,
      failed: [{ path: '/tmp/notes.txt', error: 'Unsupported file type: .txt' }],
    },
    'Chem 101'
  );
  assert.equal(out.kind, 'error');
  assert.equal(out.ms, 8000);
  assert.ok(out.text.includes('notes.txt'));
  assert.ok(out.text.includes('Unsupported file type: .txt'));
  assert.ok(out.text.includes('1 added'));
});

test('batch summary: total failure lists every file', () => {
  const out = summarizeFolderAdd(
    {
      appended: 0,
      alreadyImported: 0,
      failed: [
        { path: 'C:\\a\\one.txt', error: 'nope' },
        { path: '/b/two.jpg', error: 'also nope' },
      ],
    },
    'Chem 101'
  );
  assert.equal(out.kind, 'error');
  assert.ok(out.text.includes('one.txt'));
  assert.ok(out.text.includes('two.jpg'));
  assert.ok(out.text.includes('no new files'));
});

/* ------------------------------------------------------------------ */
/* summarizeLibraryAdd                                                 */
/* ------------------------------------------------------------------ */

test('library batch summary: everything landed', () => {
  const out = summarizeLibraryAdd({ added: 3, alreadyImported: 0, failed: [] });
  assert.equal(out.kind, 'info');
  assert.ok(out.text.includes('3 added to the library'));
});

test('library batch summary: deduped files are reported', () => {
  const out = summarizeLibraryAdd({ added: 2, alreadyImported: 1, failed: [] });
  assert.equal(out.kind, 'info');
  assert.ok(out.text.includes('2 added to the library'));
  assert.ok(out.text.includes('1 already in the library'));
});

test('library batch summary: empty batch says so', () => {
  const out = summarizeLibraryAdd({ added: 0, alreadyImported: 0, failed: [] });
  assert.equal(out.kind, 'info');
  assert.ok(out.text.includes('No files to add'));
});

test('library batch summary: failures name the files with reasons', () => {
  const out = summarizeLibraryAdd({
    added: 1,
    alreadyImported: 0,
    failed: [{ path: '/home/user/nope.pdf', error: 'could not read' }],
  });
  assert.equal(out.kind, 'error');
  assert.ok(out.text.includes('nope.pdf'));
  assert.ok(out.text.includes('could not read'));
  assert.equal(out.ms, 8000);
});
