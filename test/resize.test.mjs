import test from 'node:test';
import assert from 'node:assert/strict';

import { createPaneResizer } from '../src/ui/resize.js';
import { DEFAULT_PANE_WIDTH, SNAP_CLOSED_THRESHOLD } from '../src/panewidth.js';

/* createPaneResizer touches `document` and `window` only inside its event
   handlers, so plain global stubs are enough to drive full drag gestures. */

function installDomStubs() {
  const listeners = new Map();
  globalThis.window = {
    innerWidth: 1600,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  };
  globalThis.document = {
    body: { classList: { add() {}, remove() {} } },
  };
  return { fire: (type, event) => listeners.get(type)?.(event) };
}

function fakeHandle() {
  const target = new EventTarget();
  target.classList = { add() {}, remove() {} };
  return target;
}

function pointerEvent(type, { clientX = 0 } = {}) {
  const event = new Event(type);
  event.button = 0;
  event.clientX = clientX;
  event.preventDefault = () => {};
  return event;
}

function keyEvent(key) {
  const event = new Event('keydown');
  event.key = key;
  event.preventDefault = () => {};
  return event;
}

/** A resizer wired to spies, with the closed flag held locally like main.js does. */
function setup({ closed = false } = {}) {
  const dom = installDomStubs();
  const handle = fakeHandle();
  const calls = { apply: [], commit: [], setClosed: [] };
  let isClosed = closed;
  // Like main.js: the open width in force tracks whatever was last applied.
  let openWidth = 420;
  createPaneResizer({
    handle,
    apply: (width) => {
      openWidth = width;
      calls.apply.push(width);
    },
    commit: (width) => calls.commit.push(width),
    current: () => openWidth,
    isClosed: () => isClosed,
    setClosed: (next) => {
      isClosed = next;
      calls.setClosed.push(next);
    },
    viewport: () => 1600,
  });
  const down = (clientX) => handle.dispatchEvent(pointerEvent('pointerdown', { clientX }));
  const move = (clientX) => dom.fire('pointermove', pointerEvent('pointermove', { clientX }));
  const up = (clientX) => dom.fire('pointerup', pointerEvent('pointerup', { clientX }));
  return { handle, calls, down, move, up, isClosed: () => isClosed };
}

test('dragging below the snap threshold snaps the pane closed', () => {
  const r = setup({ closed: false });
  r.down(1180); // an open pane 420 wide
  r.move(1600 - SNAP_CLOSED_THRESHOLD + 10); // raw width 190: past the stop
  assert.deepEqual(r.calls.setClosed, [true]);
  assert.deepEqual(r.calls.apply, [], 'closing applies nothing itself; setClosed owns the visuals');
  r.up(1600 - SNAP_CLOSED_THRESHOLD + 10);
  assert.deepEqual(r.calls.commit, [], 'a closed gesture commits no width');
  assert.equal(r.isClosed(), true);
});

test('dragging above the threshold resizes normally', () => {
  const r = setup({ closed: false });
  r.down(1180);
  r.move(1300); // raw width 300: narrow, but not a snap
  assert.deepEqual(r.calls.setClosed, []);
  assert.deepEqual(r.calls.apply, [300]);
  r.up(1300);
  assert.deepEqual(r.calls.commit, [300]);
  assert.equal(r.isClosed(), false);
});

test('dragging the shut edge handle back out reopens the pane', () => {
  const r = setup({ closed: true });
  r.down(1595);
  r.move(1100); // raw width 500: out of the snap zone
  assert.deepEqual(r.calls.setClosed, [false]);
  assert.deepEqual(r.calls.apply, [500]);
  r.up(1100);
  assert.deepEqual(r.calls.commit, [500]);
});

test('a click on the shut divider reopens without dragging', () => {
  const r = setup({ closed: true });
  r.down(1595);
  r.up(1596); // moved 1px: a click, not a drag
  assert.deepEqual(r.calls.setClosed, [false]);
  assert.deepEqual(r.calls.apply, []);
  assert.deepEqual(r.calls.commit, []);
});

test('a real drag that ends shut stays shut', () => {
  const r = setup({ closed: true });
  r.down(1595);
  r.move(1590); // still inside the snap zone
  r.up(1590); // moved 5px: a drag, so no click-to-reopen
  assert.deepEqual(r.calls.setClosed, []);
  assert.equal(r.isClosed(), true);
});

test('double-click reopens a shut pane at the default width', () => {
  const r = setup({ closed: true });
  r.handle.dispatchEvent(new Event('dblclick'));
  assert.deepEqual(r.calls.setClosed, [false]);
  assert.deepEqual(r.calls.apply, [DEFAULT_PANE_WIDTH]);
  assert.deepEqual(r.calls.commit, [DEFAULT_PANE_WIDTH]);
});

test('double-click on an open pane still resets to the default', () => {
  const r = setup({ closed: false });
  r.handle.dispatchEvent(new Event('dblclick'));
  assert.deepEqual(r.calls.setClosed, []);
  assert.deepEqual(r.calls.apply, [DEFAULT_PANE_WIDTH]);
  assert.deepEqual(r.calls.commit, [DEFAULT_PANE_WIDTH]);
});

test('widening a shut pane with the keyboard reopens it', () => {
  const r = setup({ closed: true });
  r.handle.dispatchEvent(keyEvent('ArrowLeft'));
  assert.deepEqual(r.calls.setClosed, [false]);
});

test('narrowing a shut pane with the keyboard does nothing', () => {
  const r = setup({ closed: true });
  r.handle.dispatchEvent(keyEvent('ArrowRight'));
  assert.deepEqual(r.calls.setClosed, []);
  assert.deepEqual(r.calls.commit, []);
});

test('arrow keys still nudge an open pane', () => {
  const r = setup({ closed: false });
  r.handle.dispatchEvent(keyEvent('ArrowLeft'));
  assert.deepEqual(r.calls.commit, [436]);
});
