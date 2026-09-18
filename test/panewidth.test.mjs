import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clampPaneWidth,
  widthFromDrag,
  rawWidthFromDrag,
  shouldSnapClosed,
  MIN_PANE_WIDTH,
  MAX_PANE_WIDTH,
  DEFAULT_PANE_WIDTH,
  SNAP_CLOSED_THRESHOLD,
} from '../src/panewidth.js';

test('a width within the bounds is kept as it is', () => {
  assert.equal(clampPaneWidth(420, 1600), 420);
  assert.equal(clampPaneWidth(MIN_PANE_WIDTH, 1600), MIN_PANE_WIDTH);
  assert.equal(clampPaneWidth(MAX_PANE_WIDTH, 2000), MAX_PANE_WIDTH);
});

test('the pane can be neither hair-thin nor wider than its ceiling', () => {
  assert.equal(clampPaneWidth(40, 1600), MIN_PANE_WIDTH);
  assert.equal(clampPaneWidth(-200, 1600), MIN_PANE_WIDTH);
  assert.equal(clampPaneWidth(5000, 2000), MAX_PANE_WIDTH);
});

test('the reading column keeps its share of a small window', () => {
  // 60% of 900 is 540, so a stored 700 from a big monitor comes down to fit.
  assert.equal(clampPaneWidth(700, 900), 540);
  // Even on a very narrow window the pane stays usable rather than collapsing.
  assert.equal(clampPaneWidth(400, 300), MIN_PANE_WIDTH);
});

test('junk falls back to the default, itself fitted to the window', () => {
  assert.equal(clampPaneWidth(undefined, 1600), DEFAULT_PANE_WIDTH);
  assert.equal(clampPaneWidth(null, 1600), DEFAULT_PANE_WIDTH);
  assert.equal(clampPaneWidth('wide', 1600), DEFAULT_PANE_WIDTH);
  assert.equal(clampPaneWidth(NaN, 600), 360, 'the default still has to fit');
});

test('a width is always a whole number of pixels', () => {
  assert.equal(clampPaneWidth(420.6, 1600), 421);
  assert.equal(clampPaneWidth(419.2, 1600), 419);
});

test('dragging the divider sets the width from the right edge', () => {
  // The pane is what lies to the right of the pointer.
  assert.equal(widthFromDrag(1200, 1600), 400);
  assert.equal(widthFromDrag(900, 1600), 700);
  // Dragging past either end stops at the bound rather than inverting.
  assert.equal(widthFromDrag(1590, 1600), MIN_PANE_WIDTH);
  assert.equal(widthFromDrag(0, 1600), 720);
  assert.equal(widthFromDrag(-50, 1600), 720);
});

test('the raw drag width is unclamped so the snap decision sees the truth', () => {
  assert.equal(rawWidthFromDrag(1200, 1600), 400);
  // Below the minimum stop the raw value is NOT lifted to the minimum —
  // that is what tells the resizer the drag crossed the snap threshold.
  assert.equal(rawWidthFromDrag(1500, 1600), 100);
  assert.equal(rawWidthFromDrag(1590, 1600), 10);
  assert.equal(rawWidthFromDrag(0, 1600), 1600);
});

test('widthFromDrag keeps its clamped semantics', () => {
  // The clamped helper still stops at the bounds; the snap lives in the
  // resizer, which consults the raw value first.
  assert.equal(widthFromDrag(1500, 1600), MIN_PANE_WIDTH);
  assert.equal(widthFromDrag(1200, 1600), 400);
});

test('only a drag well below the minimum stop snaps the pane closed', () => {
  assert.equal(shouldSnapClosed(SNAP_CLOSED_THRESHOLD - 1), true);
  assert.equal(shouldSnapClosed(0), true);
  assert.equal(shouldSnapClosed(SNAP_CLOSED_THRESHOLD), false);
  // The snap threshold sits safely under the minimum so a deliberately
  // narrow pane never jumps shut.
  assert.ok(SNAP_CLOSED_THRESHOLD < MIN_PANE_WIDTH);
  assert.equal(shouldSnapClosed(MIN_PANE_WIDTH), false);
});
