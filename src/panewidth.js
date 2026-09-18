/**
 * How wide the pane on the right of the reader is.
 *
 * One width for whatever is on that side — the tabs, or the notes sheet —
 * so the document column does not shift underneath you when notes open and
 * close. Dragging the divider sets it, and it is remembered with your
 * settings.
 *
 * Pure; unit-tested.
 */

/** Below this the tab strip starts wrapping; above it the reading column suffers. */
export const MIN_PANE_WIDTH = 280;
export const MAX_PANE_WIDTH = 720;
export const DEFAULT_PANE_WIDTH = 420;

/**
 * Dragging the divider below this raw width snaps the pane fully closed —
 * past the minimum stop, the pane jumps shut instead of stopping. Chosen well
 * under MIN_PANE_WIDTH so the snap never steals a deliberate narrow pane.
 */
export const SNAP_CLOSED_THRESHOLD = 200;

/** The reading column always keeps at least this share of the window. */
const MAX_SHARE = 0.6;

/**
 * A width that fits the window: never narrower than the minimum, never wider
 * than the ceiling, and never more than {@link MAX_SHARE} of a small window —
 * so a stored width from a large monitor does not swallow a laptop screen.
 */
export function clampPaneWidth(width, viewportWidth = 1280) {
  const ceiling = Math.max(MIN_PANE_WIDTH, Math.min(MAX_PANE_WIDTH, Math.round(viewportWidth * MAX_SHARE)));
  // null and '' coerce to 0, which is a stored width of nothing rather than a
  // deliberate hair-thin pane: both mean "never set", so both take the default.
  const given = width === null || width === '' ? NaN : Number(width);
  const wanted = Math.round(given);
  if (!Number.isFinite(wanted)) return Math.min(ceiling, DEFAULT_PANE_WIDTH);
  return Math.min(ceiling, Math.max(MIN_PANE_WIDTH, wanted));
}

/**
 * The width implied by the divider being dragged to `clientX`, unclamped.
 * The resizer needs the true value — not the clamped one — to know when the
 * drag has crossed the snap-closed threshold.
 */
export function rawWidthFromDrag(clientX, viewportWidth) {
  return Math.round(viewportWidth - clientX);
}

/** A raw width snaps the pane closed when it falls below the threshold. */
export function shouldSnapClosed(rawWidth) {
  return rawWidth < SNAP_CLOSED_THRESHOLD;
}

/** The width implied by the divider being dragged to `clientX`. */
export function widthFromDrag(clientX, viewportWidth) {
  return clampPaneWidth(rawWidthFromDrag(clientX, viewportWidth), viewportWidth);
}
