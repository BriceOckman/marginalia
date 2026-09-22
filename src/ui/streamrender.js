import { renderMarkdown } from '../util.js';

/**
 * Incremental paragraph-by-paragraph painting for live Ask answers.
 *
 * Tokens keep arriving in real time (true model streaming); this module only
 * changes how they land visually. The streamed markdown is split into
 * blank-line-separated paragraphs. Each paragraph paints exactly once —
 * fading in as it completes — and is never re-rendered, while the
 * in-progress tail paragraph keeps updating live. Three things keep it
 * smooth:
 *
 * - Only the not-yet-consumed remainder of the text is scanned for new
 *   paragraph boundaries. Re-splitting the whole answer per token is O(n^2)
 *   and visibly stutters on long answers.
 * - Token paints are coalesced to one per animation frame
 *   (createStreamPainter). Tokens can arrive far faster than the display
 *   refreshes; painting every one re-renders markdown and relayouts the
 *   bubble many times per frame, which reads as choppy flicker.
 * - The entrance fade is opacity-only (no translate), so a settling
 *   paragraph never shifts the layout of the text below it.
 *
 * Blank-line boundaries are append-stable: once a blank line lands,
 * everything before it is a complete paragraph that later tokens can never
 * change, so settled paragraphs are safe to freeze.
 */

const PARAGRAPH_SEP = /\r?\n(?:[ \t]*\r?\n)+/g;

/** Split streamed markdown into blank-line-separated paragraph blocks. */
export function splitStreamBlocks(text) {
  return String(text ?? '').split(/\r?\n(?:[ \t]*\r?\n)+/);
}

/**
 * Paint streamed markdown into the answer bubble, fading each newly
 * completed paragraph in once. `bubble._stream` carries the paint state
 * ({ consumed, tail, quiet }) across token callbacks; `consumed` is the
 * already-settled source prefix, so each paint only scans the new remainder.
 *
 * A bubble with no paint state was rebuilt by renderAsk mid-stream (it
 * carries the full streamed text already): its paragraphs settle quietly
 * instead of replaying every entrance animation. `doc` is injectable for
 * tests.
 */
export function paintStreamBubble(bubble, text, doc = globalThis.document) {
  text = String(text ?? '');
  let state = bubble._stream;
  if (!state) {
    bubble.innerHTML = '';
    state = bubble._stream = { consumed: '', tail: null, quiet: true };
  }
  let rest;
  if (state.consumed && text.startsWith(state.consumed)) {
    rest = text.slice(state.consumed.length);
  } else if (state.consumed) {
    // Text was replaced rather than appended (shouldn't happen while live,
    // but stay correct): rebuild quietly instead of duplicating paragraphs.
    bubble.innerHTML = '';
    state.tail = null;
    state.quiet = true;
    state.consumed = '';
    rest = text;
  } else {
    rest = text;
  }
  PARAGRAPH_SEP.lastIndex = 0;
  let pos = 0;
  let m;
  const fresh = [];
  while ((m = PARAGRAPH_SEP.exec(rest)) !== null) {
    fresh.push(rest.slice(pos, m.index));
    pos = m.index + m[0].length;
  }
  const tailSrc = rest.slice(pos);
  // Complete paragraphs: each one is painted exactly once, inserted ahead
  // of the tail so order is kept.
  for (const src of fresh) {
    const html = renderMarkdown(src).trim();
    if (!html) continue; // e.g. a lone "---" renders to nothing
    const node = doc.createElement('div');
    node.className = state.quiet ? 'stream-block' : 'stream-block stream-in';
    node.innerHTML = html;
    bubble.insertBefore(node, state.tail);
  }
  state.quiet = false;
  // Everything before the tail was consumed by settled paragraphs.
  state.consumed = text.slice(0, text.length - tailSrc.length);
  // The in-progress tail paints live, with no entrance animation.
  if (!state.tail) {
    state.tail = doc.createElement('div');
    state.tail.className = 'stream-tail';
    bubble.appendChild(state.tail);
  }
  const tailHtml = renderMarkdown(tailSrc).trim();
  if (state.tail.innerHTML !== tailHtml) state.tail.innerHTML = tailHtml;
}

/**
 * Find the live answer bubble, creating it from the Thinking placeholder on
 * the first token. Before the first token renderAsk shows a Thinking
 * indicator where the bubble will go; nothing else swaps it out, so the
 * first paint takes it over in place (no full re-render, so the composer
 * keeps focus). Returns null when no stream is visible — e.g. the user is
 * looking at another conversation.
 */
export function ensureStreamBubble(host) {
  const live = host.querySelector('.msg.assistant.is-streaming');
  if (live) return live;
  const thinking = host.querySelector('.msg.assistant > .thinking');
  const bubble = thinking ? thinking.parentElement : null;
  if (!bubble) return null;
  bubble.classList.add('is-streaming');
  bubble.innerHTML = '';
  // Fresh live bubble: paragraphs that complete from here fade in.
  bubble._stream = { consumed: '', tail: null, quiet: false };
  return bubble;
}

/**
 * Coalesce per-token paints to at most one per animation frame, always with
 * the latest text. The scheduler ({ request, cancel }) is injectable for
 * tests; the default uses requestAnimationFrame.
 */
export function createStreamPainter(scheduler = null) {
  const requestFrame =
    scheduler?.request ?? ((cb) => requestAnimationFrame(cb));
  const cancelFrame = scheduler?.cancel ?? ((id) => cancelAnimationFrame(id));
  let frame = 0;
  let job = null;
  const run = () => {
    frame = 0;
    const pending = job;
    job = null;
    paintStreamBubble(...pending);
  };
  return {
    schedule(bubble, text, doc = globalThis.document) {
      job = [bubble, text, doc];
      if (!frame) frame = requestFrame(run);
    },
    /** Paint the latest pending text immediately. */
    flush() {
      if (frame) {
        cancelFrame(frame);
        frame = 0;
      }
      if (job) {
        const pending = job;
        job = null;
        paintStreamBubble(...pending);
      }
    },
    /** Drop any pending paint; the next full render supersedes it. */
    cancel() {
      if (frame) {
        cancelFrame(frame);
        frame = 0;
      }
      job = null;
    },
  };
}
