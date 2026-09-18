import test from 'node:test';
import assert from 'node:assert/strict';

import { wireReopenTab } from '../src/ui/reopentab.js';

/* A minimal DOM: elements with classList, querySelector and window listeners. */
function makeDom() {
  const listeners = {};
  const classes = new Set();
  const tab = {
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
  };
  const handle = { querySelector: () => tab };
  globalThis.window = {
    innerWidth: 1600,
    addEventListener: (t, fn) => ((listeners[t] ||= []).push(fn)),
    removeEventListener: (t, fn) => (listeners[t] = (listeners[t] ?? []).filter((f) => f !== fn)),
  };
  const move = (clientX) => listeners.pointermove.forEach((fn) => fn({ clientX }));
  return { handle, tab: classes, move, listenerCount: () => (listeners.pointermove ?? []).length };
}

const VIEWPORT = () => 1600;

test('the tab pops out when the pointer nears the right edge of a shut pane', () => {
  const dom = makeDom();
  wireReopenTab({ handle: dom.handle, isClosed: () => true, isDragging: () => false, viewport: VIEWPORT });
  dom.move(1590);
  assert.ok(dom.tab.has('is-visible'));
  dom.move(100);
  assert.ok(!dom.tab.has('is-visible'));
});

test('the tab stays hidden while the pane is open', () => {
  const dom = makeDom();
  wireReopenTab({ handle: dom.handle, isClosed: () => false, isDragging: () => false, viewport: VIEWPORT });
  dom.move(1590);
  assert.ok(!dom.tab.has('is-visible'));
});

test('the tab stays hidden during a resize drag', () => {
  const dom = makeDom();
  wireReopenTab({ handle: dom.handle, isClosed: () => true, isDragging: () => true, viewport: VIEWPORT });
  dom.move(1590);
  assert.ok(!dom.tab.has('is-visible'));
});

test('flash shows the tab, then tucks it away', async () => {
  const dom = makeDom();
  const api = wireReopenTab({ handle: dom.handle, isClosed: () => true, isDragging: () => false, viewport: VIEWPORT });
  api.flash();
  assert.ok(dom.tab.has('is-visible'));
  await new Promise((r) => setTimeout(r, 1750));
  assert.ok(!dom.tab.has('is-visible'));
  api.destroy();
});

test('flash leaves the tab out while the pointer is at the edge', async () => {
  const dom = makeDom();
  const api = wireReopenTab({ handle: dom.handle, isClosed: () => true, isDragging: () => false, viewport: VIEWPORT });
  dom.move(1590);
  api.flash();
  await new Promise((r) => setTimeout(r, 1750));
  assert.ok(dom.tab.has('is-visible'));
  api.destroy();
});

test('a handle with no tab is a no-op', () => {
  const dom = makeDom();
  assert.equal(wireReopenTab({ handle: { querySelector: () => null }, isClosed: () => true, isDragging: () => false }), null);
  assert.equal(dom.listenerCount(), 0);
});

test('destroy removes the pointer listener', () => {
  const dom = makeDom();
  const api = wireReopenTab({ handle: dom.handle, isClosed: () => true, isDragging: () => false, viewport: VIEWPORT });
  api.destroy();
  assert.equal(dom.listenerCount(), 0);
});
