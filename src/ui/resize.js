/**
 * The divider between the document and the pane on its right.
 *
 * Drag it, or focus it and use the arrow keys; double-click puts the pane back
 * to its default width. The width is written to a CSS custom property as the
 * pointer moves — nothing re-renders — and only committed to settings when the
 * drag ends, so a drag across the screen is one write rather than a hundred.
 *
 * Dragging the divider below the snap threshold (see panewidth.js) snaps the
 * pane fully closed; the 5px divider column stays behind as a thin edge
 * handle — drag it back out, or click / double-click it, to reopen.
 */
import {
  clampPaneWidth,
  rawWidthFromDrag,
  shouldSnapClosed,
  DEFAULT_PANE_WIDTH,
  MIN_PANE_WIDTH,
  MAX_PANE_WIDTH,
} from '../panewidth.js';

const STEP = 16;
/** A pointer that barely moves between down and up counts as a click. */
const CLICK_SLOP = 4;

/**
 * @param opts.handle    the divider element
 * @param opts.apply     (width) => void — put the width on screen
 * @param opts.commit    (width) => void — remember an open width; called once per gesture
 * @param opts.current   () => number — the open width in force right now
 * @param opts.isClosed  () => boolean — whether the pane is currently shut
 * @param opts.setClosed (closed) => void — snap shut or reopen; applies + persists
 * @param opts.viewport  () => number — the window width, injectable for tests
 */
export function createPaneResizer({
  handle,
  apply,
  commit,
  current,
  isClosed,
  setClosed,
  viewport = () => window.innerWidth,
}) {
  let dragging = false;
  let startX = 0;
  let lastX = 0;

  const setWidth = (width) => {
    const next = clampPaneWidth(width, viewport());
    apply(next);
    return next;
  };

  const onPointerMove = (event) => {
    if (!dragging) return;
    event.preventDefault();
    lastX = event.clientX;
    const raw = rawWidthFromDrag(event.clientX, viewport());
    if (shouldSnapClosed(raw)) {
      // Past the stop: jump shut. setClosed applies and persists.
      if (!isClosed()) setClosed(true);
    } else {
      if (isClosed()) setClosed(false);
      setWidth(raw);
    }
  };

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('is-dragging');
    document.body.classList.remove('is-resizing');
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    // A click (not a drag) on the shut divider reopens at the last width.
    if (isClosed() && Math.abs(lastX - startX) < CLICK_SLOP) {
      setClosed(false);
      return;
    }
    if (!isClosed()) commit(clampPaneWidth(current(), viewport()));
  };

  handle.addEventListener('pointerdown', (event) => {
    // Left button only: a right-click on the divider is not a drag.
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    startX = event.clientX;
    lastX = event.clientX;
    handle.classList.add('is-dragging');
    // While dragging, the whole window shows the resize cursor and stops
    // selecting text under the pointer.
    document.body.classList.add('is-resizing');
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  });

  handle.addEventListener('dblclick', () => {
    // Double-click always lands open: from shut it reopens, otherwise it
    // resets to the default width as before.
    if (isClosed()) setClosed(false);
    commit(setWidth(DEFAULT_PANE_WIDTH));
  });

  handle.addEventListener('keydown', (event) => {
    // The pane grows leftwards, so ArrowLeft widens it.
    const delta = event.key === 'ArrowLeft' ? STEP : event.key === 'ArrowRight' ? -STEP : 0;
    if (!delta) return;
    event.preventDefault();
    // Widening a shut pane reopens it at its last width.
    if (isClosed()) {
      if (delta > 0) setClosed(false);
      return;
    }
    commit(setWidth(current() + delta));
  });

  return {
    isDragging: () => dragging,
    /** For the keyboard hint and the aria attributes. */
    bounds: { min: MIN_PANE_WIDTH, max: MAX_PANE_WIDTH, default: DEFAULT_PANE_WIDTH },
    destroy: endDrag,
  };
}
