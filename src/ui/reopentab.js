/**
 * The reopen tab: a grab affordance that pops out of the shut divider.
 *
 * It appears when the pointer nears the right edge of a shut pane (and
 * briefly, right after the pane snaps shut, so the way back is discovered),
 * and tucks away otherwise. It lives inside the divider handle, so grabbing
 * it drags the pane back open like the handle itself — this module only
 * owns showing and hiding it.
 *
 * @param opts.handle    the divider element, containing .pane-reopen-tab
 * @param opts.isClosed  () => boolean — whether the pane is currently shut
 * @param opts.isDragging () => boolean — whether a resize drag is in flight
 * @param opts.viewport  () => number — the window width, injectable for tests
 */
const ZONE = 64;
/** How long the tab lingers after the pane snaps shut. */
const FLASH_MS = 1600;

export function wireReopenTab({
  handle,
  isClosed,
  isDragging,
  viewport = () => window.innerWidth,
}) {
  const tab = handle.querySelector('.pane-reopen-tab');
  if (!tab) return null;

  let timer = null;
  let lastX = -1;

  const show = (on) => tab.classList.toggle('is-visible', on);

  const onPointerMove = (event) => {
    lastX = event.clientX;
    show(isClosed() && !isDragging() && event.clientX >= viewport() - ZONE);
  };
  window.addEventListener('pointermove', onPointerMove);

  /** Pop the tab out briefly — used when the pane snaps shut. */
  const flash = () => {
    show(true);
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (lastX < viewport() - ZONE) show(false);
    }, FLASH_MS);
  };

  const destroy = () => {
    window.removeEventListener('pointermove', onPointerMove);
    clearTimeout(timer);
  };

  return { show, flash, destroy };
}
