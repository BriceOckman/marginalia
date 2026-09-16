import { resolveSelector, rectsForRange, offsetsToRange } from './anchor/text.js';
import { termOccurrences } from './terms.js';
import { state } from './store.js';
import { el } from './util.js';

/**
 * Paints stored annotations onto the live document. Rectangles are derived
 * from the DOM every time, so zooming, resizing and re-rendering keep
 * highlights aligned without storing any coordinates.
 *
 * The same pass also paints the known-term markers: green underlines under
 * later mentions of any word that has a flashcard. Those are computed from
 * the card list on every paint and never stored.
 *
 * Call `bind(scrollEl)` once the viewer is mounted: pointer handling is
 * delegated to the scroll container (see below).
 *
 * Painting is deliberately lazy. A study run adds a dozen annotations and
 * cards to a page, each of which asks for a repaint; a window resize asks for
 * one for every page ever rendered; minimising the window asks while nothing
 * can be seen at all. Painting all of that synchronously is what made the app
 * freeze, so instead:
 *
 *   - every request marks scopes *dirty* and schedules one animation frame,
 *     so a burst of twenty changes paints once;
 *   - only scopes near the viewport are painted; the rest stay dirty until
 *     they scroll into view;
 *   - nothing is painted while the window is hidden or minimised — the work
 *     is done once, when it comes back.
 *
 * @param opts.onSelect     (annotationId, {x, y, node}) — a highlight was clicked
 * @param opts.onTermHover  (occurrence | null, node) — pointer entered / left a term marker
 * @param opts.onTermClick  (occurrence, node)
 * @param opts.onHighlightHover (highlights | null, node) — pointer entered / left
 *                             stored highlight(s); `highlights` is every highlight
 *                             under the cursor as [{id, node}], topmost first,
 *                             so the caller can rank overlapping marks
 * @param opts.terms        () => term index (see terms.js); omit for no markers
 */
/**
 * Should this annotation's fill be painted? The notes-tab toggles hide the
 * vocab and fact fills; the known-term underlines are painted separately and
 * are never affected.
 *
 * Pure; unit-tested.
 */
export function layerVisible(annotation, layers = state.hlLayers) {
  const tags = annotation?.tags ?? [];
  if (layers?.vocab === false && tags.includes('vocab')) return false;
  if (layers?.fact === false && tags.includes('fact')) return false;
  return true;
}

export function createHighlighter(
  viewer,
  {
    onSelect,
    onTermHover,
    onTermClick,
    onHighlightHover,
    terms,
    // Injectable so a test can simulate the case this is built to survive:
    // an animation frame that is requested and never delivered.
    raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null,
    cancelRaf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null,
    backstopMs = 250,
  } = {}
) {
  /** annotationId -> 'exact' | 'quote' | 'fuzzy' | 'missing' */
  const resolution = new Map();
  const painted = new Set();
  /** scope -> number of term markers painted there, for the harness and the chrome */
  const termCounts = new Map();
  /** marker node -> its occurrence, for hit-testing */
  const occurrencesByNode = new WeakMap();
  /** scope -> the last term scan, reused until the terms or the text change */
  const termCache = new Map();
  /** scopes that need painting before they are next seen */
  const dirty = new Set();
  let resizeObserver = null;
  let unbind = null;
  let frame = null;
  let timer = null;
  let scrollEl = null;
  /** Cheap counters, so "why is this slow?" has an answer instead of a guess. */
  const stats = { paints: 0, scans: 0, skippedHidden: 0, skippedOffscreen: 0 };

  function annotationsFor(scope) {
    return (state.sidecar?.annotations ?? []).filter((item) => item.scope === scope);
  }

  function setHover(layer, id, on) {
    for (const node of layer.querySelectorAll(`.hl[data-id="${id}"]`)) {
      node.classList.toggle('is-hover', on);
    }
  }

  /* ---------------- pointer handling ----------------
   *
   * The highlight layer sits *underneath* the text (it has to: the text must
   * stay selectable and the fill multiplies with the glyphs), so the pointer
   * never lands on a highlight node directly. Instead the scroll container is
   * watched and every position is hit-tested through the stack with
   * elementsFromPoint, which sees through the text layer to what is painted
   * beneath it. A drag that selects text is not a click.
   */

  function hitAt(x, y) {
    let stack;
    try {
      stack = document.elementsFromPoint(x, y);
    } catch {
      return null;
    }
    for (const node of stack) {
      if (node.classList?.contains('hl') && node.dataset.id) return { kind: 'hl', node, id: node.dataset.id };
      if (node.classList?.contains('term')) {
        const occurrence = occurrencesByNode.get(node);
        if (occurrence) return { kind: 'term', node, occurrence };
      }
    }
    return null;
  }

  /**
   * Every mark under the cursor, not just the topmost: several highlights
   * can cover the same word (a vocab highlight, the reader's own mark, a
   * study highlight), and hover ranks them instead of taking whatever
   * painted last. A term marker outranks all highlights.
   */
  function hitsAt(x, y) {
    let stack;
    try {
      stack = document.elementsFromPoint(x, y);
    } catch {
      return { term: null, highlights: [] };
    }
    let term = null;
    const highlights = [];
    const seen = new Set();
    for (const node of stack) {
      if (node.classList?.contains('term') && !term) {
        const occurrence = occurrencesByNode.get(node);
        if (occurrence) term = { occurrence, node };
      } else if (node.classList?.contains('hl') && node.dataset.id && !seen.has(node.dataset.id)) {
        seen.add(node.dataset.id);
        highlights.push({ id: node.dataset.id, node });
      }
    }
    return { term, highlights };
  }

  function bind(scrollEl) {
    unbind?.();
    let hover = null; // { kind: 'term', node, occurrence } | { kind: 'hl', highlights: [{id, node}], node }
    let frame = null;
    let pressed = null; // { x, y }

    const leave = () => {
      if (!hover) return;
      if (hover.kind === 'hl') {
        for (const { id } of hover.highlights) {
          for (const node of scrollEl.querySelectorAll(`.hl[data-id="${id}"]`)) node.classList.remove('is-hover');
        }
        onHighlightHover?.(null, hover.node);
      } else {
        onTermHover?.(null, hover.node);
      }
      scrollEl.classList.remove('is-over-mark');
      hover = null;
    };

    const sameHighlights = (a, b) =>
      a.length === b.length && a.every((hit) => b.some((other) => other.id === hit.id));

    const update = (x, y) => {
      const hits = hitsAt(x, y);
      const next = hits.term
        ? { kind: 'term', node: hits.term.node, occurrence: hits.term.occurrence }
        : hits.highlights.length > 0
          ? { kind: 'hl', highlights: hits.highlights, node: hits.highlights[0].node }
          : null;
      const same =
        next !== null &&
        hover !== null &&
        next.kind === hover.kind &&
        (next.kind === 'term' ? next.node === hover.node : sameHighlights(next.highlights, hover.highlights));
      if (same) return;
      leave();
      if (!next) return;
      hover = next;
      scrollEl.classList.add('is-over-mark');
      if (next.kind === 'hl') {
        for (const { id, node } of next.highlights) setHover(node.parentElement, id, true);
        onHighlightHover?.(next.highlights, next.node);
      } else {
        onTermHover?.(next.occurrence, next.node);
      }
    };

    const onMove = (event) => {
      // Don't fight a drag-selection in progress.
      if (event.buttons) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => update(event.clientX, event.clientY));
    };
    const onDown = (event) => {
      pressed = { x: event.clientX, y: event.clientY };
    };
    const onClick = (event) => {
      const moved = pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 4;
      pressed = null;
      if (moved) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return; // a selection, not a click
      const hit = hitAt(event.clientX, event.clientY);
      if (!hit) return;
      if (hit.kind === 'hl') onSelect?.(hit.id, { x: event.clientX, y: event.clientY, node: hit.node });
      else onTermClick?.(hit.occurrence, hit.node);
    };
    const onLeave = () => leave();
    const onScroll = () => leave();

    scrollEl.addEventListener('mousemove', onMove);
    scrollEl.addEventListener('mousedown', onDown);
    scrollEl.addEventListener('click', onClick);
    scrollEl.addEventListener('mouseleave', onLeave);
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    unbind = () => {
      cancelAnimationFrame(frame);
      leave();
      scrollEl.removeEventListener('mousemove', onMove);
      scrollEl.removeEventListener('mousedown', onDown);
      scrollEl.removeEventListener('click', onClick);
      scrollEl.removeEventListener('mouseleave', onLeave);
      scrollEl.removeEventListener('scroll', onScroll);
      scrollEl.classList.remove('is-over-mark');
      unbind = null;
    };
  }

  function paintScope(scope) {
    const parts = viewer.scopeParts(scope);
    if (!parts) return;
    const index = viewer.scopeIndex(scope);
    if (!index) return;

    parts.layer.replaceChildren();
    painted.add(scope);
    dirty.delete(scope);
    stats.paints += 1;

    const occupied = [];

    for (const annotation of annotationsFor(scope)) {
      // A hidden layer paints nothing and occupies nothing, so the term
      // underlines — which always paint — cover the word instead.
      if (!layerVisible(annotation)) continue;
      const hit = resolveSelector(index, annotation.selector);
      if (!hit) {
        resolution.set(annotation.id, 'missing');
        continue;
      }
      resolution.set(annotation.id, hit.confidence);
      occupied.push({ start: hit.start, end: hit.end });

      const rects = rectsForRange(hit.range, parts.origin);
      const hasNote = Boolean(annotation.note?.trim());
      rects.forEach((rect, i) => {
        const node = el('div', {
          class: `hl${annotation.id === state.activeAnnotationId ? ' is-active' : ''}${
            hasNote && i === rects.length - 1 ? ' has-note' : ''
          }`,
          'data-id': annotation.id,
          'data-color': annotation.color,
          title: hasNote ? annotation.note : '',
        });
        node.style.left = `${rect.left}px`;
        node.style.top = `${rect.top}px`;
        node.style.width = `${rect.width}px`;
        node.style.height = `${rect.height}px`;
        parts.layer.append(node);
      });
    }

    paintTerms(scope, parts, index, occupied);
  }

  /**
   * Scanning a page for every known term costs milliseconds, and nothing about
   * it changes when the window is merely resized. Keyed on the identity of the
   * term list (rebuilt only when the cards change) and of the scope's text.
   */
  function occurrencesFor(scope, index, list, occupied) {
    const occupiedKey = `${occupied.length}:${occupied.map((range) => range.start).join(',')}`;
    const cached = termCache.get(scope);
    if (cached && cached.list === list && cached.text === index.text && cached.occupiedKey === occupiedKey) {
      return cached.occurrences;
    }
    stats.scans += 1;
    const occurrences = termOccurrences(index.text, list, occupied);
    termCache.set(scope, { list, text: index.text, occupiedKey, occurrences });
    return occurrences;
  }

  function paintTerms(scope, parts, index, occupied) {
    const list = terms?.() ?? [];
    termCounts.set(scope, 0);
    if (list.length === 0) return;

    const occurrences = occurrencesFor(scope, index, list, occupied);
    let count = 0;
    for (const occurrence of occurrences) {
      const range = offsetsToRange(index, occurrence.start, occurrence.end);
      if (!range) continue;
      const rects = rectsForRange(range, parts.origin);
      if (rects.length === 0) continue;
      count += 1;
      for (const rect of rects) {
        const node = el('div', {
          class: `term${occurrence.term.local ? '' : ' is-foreign'}`,
          'data-term': occurrence.term.key,
          'data-card': occurrence.term.cardId,
        });
        node.style.left = `${rect.left}px`;
        node.style.top = `${rect.top}px`;
        node.style.width = `${rect.width}px`;
        node.style.height = `${rect.height}px`;
        occurrencesByNode.set(node, occurrence);
        parts.layer.append(node);
      }
    }
    termCounts.set(scope, count);
  }

  function paintAll() {
    for (const scope of viewer.listScopes()) {
      if (viewer.scopeParts(scope)) paintScope(scope);
    }
  }

  /* ---------------- scheduling ---------------- */

  /** Minimised, in another Space, or behind a full-screen window. */
  function hidden() {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  /**
   * Is this scope worth painting now? One viewport of margin either side, so
   * scrolling reveals painted pages rather than blank ones.
   */
  function nearViewport(scope, bounds) {
    const parts = viewer.scopeParts(scope);
    if (!parts) return false;
    if (!bounds) return true;
    const box = parts.origin.getBoundingClientRect();
    if (box.height === 0 && box.width === 0) return false;
    return box.bottom >= bounds.top - bounds.margin && box.top <= bounds.bottom + bounds.margin;
  }

  function viewportBounds() {
    if (!scrollEl) return null;
    const box = scrollEl.getBoundingClientRect();
    if (box.height === 0) return null; // minimised or detached: paint nothing
    return { top: box.top, bottom: box.bottom, margin: box.height };
  }

  /** Paint the dirty scopes that can actually be seen. */
  function flush() {
    cancelPending();
    if (dirty.size === 0) return;
    if (hidden()) {
      stats.skippedHidden += 1;
      return; // stay dirty; we paint when the window comes back
    }

    const bounds = viewportBounds();
    if (scrollEl && !bounds) {
      stats.skippedHidden += 1;
      return; // zero-height container: minimised
    }

    for (const scope of [...dirty]) {
      if (!viewer.scopeParts(scope)) {
        dirty.delete(scope); // the page was unmounted
        continue;
      }
      if (!nearViewport(scope, bounds)) {
        stats.skippedOffscreen += 1;
        continue; // stays dirty until it scrolls in
      }
      paintScope(scope);
    }
  }

  /**
   * Paint on the next frame — but never *only* on the next frame.
   *
   * A window that is minimised stops being given animation frames, and a frame
   * requested just before it went away is simply never delivered. Waiting for
   * it, with a guard that refuses to schedule another, latched the whole app:
   * on restore nothing repainted, nothing re-rendered, and every click landed
   * on a screen that never updated again. So every request arms a timer as
   * well, and whichever arrives first does the work and cancels the other.
   */
  function schedule() {
    if (frame !== null || timer !== null) return;
    const run = () => {
      cancelPending();
      flush();
    };
    if (raf) frame = raf(run);
    timer = setTimeout(run, backstopMs);
  }

  function cancelPending() {
    if (frame !== null) {
      cancelRaf?.(frame);
      frame = null;
    }
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  /** Mark one scope as needing paint, and schedule the frame. */
  function invalidate(scope) {
    dirty.add(scope);
    schedule();
  }

  /** Mark everything already painted as needing repainting, and schedule it. */
  function repaintPaintedScopes() {
    for (const scope of painted) dirty.add(scope);
    schedule();
  }

  /**
   * Coming back from minimised (or from another Space, or from behind another
   * window). Whatever was queued for a frame that never came is dropped, and
   * the work that was waiting is done now rather than scheduled again.
   */
  function onVisibility() {
    if (hidden()) return;
    cancelPending();
    flush();
  }

  function observe(element) {
    scrollEl = element;
    if (!resizeObserver) {
      resizeObserver = new ResizeObserver((records) => {
        // Minimising reports a zero-sized box; there is nothing to lay out
        // against, and painting now would be thrown away on restore.
        const collapsed = records.every(
          (record) => record.contentRect.width === 0 || record.contentRect.height === 0
        );
        if (collapsed) return;
        // Geometry changed, so cached rectangles are stale everywhere.
        repaintPaintedScopes();
      });
    }
    resizeObserver.observe(element);

    element.addEventListener('scroll', schedule, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    // macOS restores a window without always changing visibility state.
    window.addEventListener('focus', onVisibility);
  }

  async function scrollToAnnotation(id) {
    const annotation = (state.sidecar?.annotations ?? []).find((item) => item.id === id);
    if (!annotation) return;

    await viewer.scrollToScope(annotation.scope);
    paintScope(annotation.scope);

    const parts = viewer.scopeParts(annotation.scope);
    const node = parts?.layer.querySelector(`.hl[data-id="${id}"]`);
    if (node) {
      node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  return {
    paintScope,
    paintAll,
    repaint: repaintPaintedScopes,
    /** Mark one scope for painting — what the viewer calls when a page is ready. */
    invalidate,
    /** Paint the dirty scopes right now, for tests and for a forced redraw. */
    flush,
    dirtyCount: () => dirty.size,
    stats: () => ({ ...stats }),
    scrollToAnnotation,
    observe,
    bind,
    hitAt,
    statusOf: (id) => resolution.get(id) ?? null,
    termCount: (scope) => termCounts.get(scope) ?? 0,
    destroy() {
      resizeObserver?.disconnect();
      resizeObserver = null;
      cancelPending();
      scrollEl?.removeEventListener('scroll', schedule);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onVisibility);
      termCache.clear();
      dirty.clear();
      scrollEl = null;
      unbind?.();
    },
  };
}
