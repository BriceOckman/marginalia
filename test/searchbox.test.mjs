import test from 'node:test';
import assert from 'node:assert/strict';

/* searchBox and folderSearchFocused touch the DOM only through `document`,
   so small stubs are enough to drive the full key handling. The stubs are
   installed before the dynamic imports below (static imports would hoist
   above them). */

function installDomStubs() {
  globalThis.document = {
    activeElement: null,
    createElement: (tag) => {
      const target = new EventTarget();
      target.tagName = String(tag).toUpperCase();
      target.value = '';
      target.className = '';
      target.dataset = {};
      target.setAttribute = (key, value) => {
        // A real <input> created with a value attribute reports it via .value.
        if (key === 'value') target.value = String(value);
      };
      target.querySelector = () => null;
      return target;
    },
    createTextNode: (text) => ({ textContent: String(text) }),
  };
}
installDomStubs();

const { searchBox } = await import('../src/ui/panels.js');
const { folderSearchFocused } = await import('../src/ui/folder.js');

function keyEvent(key) {
  const event = new Event('keydown', { bubbles: true });
  event.key = key;
  event.preventDefault = () => {};
  return event;
}

/* ---------------- applyOnEnterOnly (folder Highlights search) ---------------- */

test('typing never applies the search until Enter', async () => {
  const applied = [];
  const input = searchBox('', (value) => applied.push(value), { applyOnEnterOnly: true });

  for (const value of ['l', 'lo', 'loc', 'lock']) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  // Past the notecard search's 140ms debounce: still nothing applied.
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.deepEqual(applied, []);

  input.value = 'locke';
  input.dispatchEvent(keyEvent('Enter'));
  assert.deepEqual(applied, ['locke']);
});

test('Enter applies the exact box contents', () => {
  const applied = [];
  const input = searchBox('old query', (value) => applied.push(value), { applyOnEnterOnly: true });
  input.value = '  spaced out  ';
  input.dispatchEvent(keyEvent('Enter'));
  assert.deepEqual(applied, ['  spaced out  ']);
});

test('Escape clears the box and applies the empty query at once', () => {
  const applied = [];
  const input = searchBox('locke', (value) => applied.push(value), { applyOnEnterOnly: true });
  input.dispatchEvent(keyEvent('Escape'));
  assert.equal(input.value, '');
  assert.deepEqual(applied, ['']);
});

test('blurring does not apply a half-typed query', async () => {
  const applied = [];
  const input = searchBox('', (value) => applied.push(value), { applyOnEnterOnly: true });
  input.value = 'loc';
  input.dispatchEvent(new Event('blur', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.deepEqual(applied, []);
});

/* ---------------- default mode (notecard search) is unchanged ---------------- */

test('the default box still applies after a pause', async () => {
  const applied = [];
  const input = searchBox('', (value) => applied.push(value));
  input.value = 'l';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(applied, ['l']);
});

test('the default box applies on Enter without waiting for the pause', () => {
  const applied = [];
  const input = searchBox('', (value) => applied.push(value));
  input.value = 'locke';
  input.dispatchEvent(keyEvent('Enter'));
  assert.deepEqual(applied, ['locke']);
});

/* ---------------- folderSearchFocused ---------------- */

function fakeHost(focusedNode) {
  return { contains: (node) => node === focusedNode };
}

function fakeNode(isSearchBox) {
  const target = new EventTarget();
  target.classList = { contains: (name) => isSearchBox && name === 'card-search' };
  return target;
}

test('folderSearchFocused is true only while the folder search box has focus', () => {
  const box = fakeNode(true);
  const other = fakeNode(false);
  const host = fakeHost(box);

  globalThis.document.activeElement = box;
  assert.equal(folderSearchFocused(host), true);

  globalThis.document.activeElement = other;
  assert.equal(folderSearchFocused(host), false);

  // A search box in some other host does not count either.
  globalThis.document.activeElement = box;
  assert.equal(folderSearchFocused(fakeHost(other)), false);

  globalThis.document.activeElement = null;
  assert.equal(folderSearchFocused(host), false);
});
