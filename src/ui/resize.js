/**
 * The divider between the document and the pane on its right.
 *
 * Drag it, or focus it and use the arrow keys; double-click puts the pane back
 * to its default width. The width is written to a CSS custom property as the
 * pointer moves — nothing re-renders — and only committed to settings when the
 * drag ends, so a drag across the screen is one write rather than a hundred.
 */
import { clampPaneWidth, widthFromDrag, DEFAULT_PANE_WIDTH, MIN_PANE_WIDTH, MAX_PANE_WIDTH } from '../panewidth.js';

const STEP = 16;

/**
 * @param opts.handle    the divider element
 * @param opts.apply     (width) => void — put the width on screen
 * @param opts.commit    (width) => void — remember it; called once per gesture
 * @param opts.current   () => number — the width in force right now
 * @param opts.viewport  () => number — the window width, injectable for tests
 */
export function createPaneResizer({ handle, apply, commit, current, viewport = () => window.innerWidth }) {
  let dragging = false;

  const setWidth = (width) => {
    const next = clampPaneWidth(width, viewport());
    apply(next);
    return next;
  };

  const onPointerMove = (event) => {
    if (!dragging) return;
    event.preventDefault();
    setWidth(widthFromDrag(event.clientX, viewport()));
  };

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('is-dragging');
    document.body.classList.remove('is-resizing');
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    commit(clampPaneWidth(current(), viewport()));
  };

  handle.addEventListener('pointerdown', (event) => {
    // Left button only: a right-click on the divider is not a drag.
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    handle.classList.add('is-dragging');
    // While dragging, the whole window shows the resize cursor and stops
    // selecting text under the pointer.
    document.body.classList.add('is-resizing');
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  });

  handle.addEventListener('dblclick', () => {
    commit(setWidth(DEFAULT_PANE_WIDTH));
  });

  handle.addEventListener('keydown', (event) => {
    // The pane grows leftwards, so ArrowLeft widens it.
    const delta = event.key === 'ArrowLeft' ? STEP : event.key === 'ArrowRight' ? -STEP : 0;
    if (!delta) return;
    event.preventDefault();
    commit(setWidth(current() + delta));
  });

  return {
    isDragging: () => dragging,
    /** For the keyboard hint and the aria attributes. */
    bounds: { min: MIN_PANE_WIDTH, max: MAX_PANE_WIDTH, default: DEFAULT_PANE_WIDTH },
    destroy: endDrag,
  };
}
