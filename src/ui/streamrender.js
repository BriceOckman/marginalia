import { renderMarkdown } from '../util.js';

/**
 * Incremental paragraph-by-paragraph painting for live Ask answers.
 *
 * Tokens keep arriving in real time (true model streaming); this module only
 * changes how they land visually. The streamed markdown is split into
 * blank-line-separated paragraphs. Each paragraph paints exactly once —
 * fading in as it completes — and is never re-rendered, while the
 * in-progress tail paragraph keeps updating live per token. Rebuilding the
 * whole bubble per token (the old behavior) reset every paragraph's DOM and
 * made the answer visibly jitter.
 *
 * Blank-line boundaries are append-stable: once a "\n\n" lands, everything
 * before it is a complete paragraph that later tokens can never change, so
 * settled paragraphs are safe to freeze.
 */

/** Split streamed markdown into blank-line-separated paragraph blocks. */
export function splitStreamBlocks(text) {
  return String(text ?? '').split(/\r?\n(?:[ \t]*\r?\n)+/);
}

/**
 * Paint streamed markdown into the answer bubble, fading each newly
 * completed paragraph in once. `bubble._stream` carries the paint state
 * ({ settled, tail, quiet }) across token callbacks.
 *
 * A bubble with no paint state was rebuilt by renderAsk mid-stream (it
 * carries the full streamed text already): its paragraphs settle quietly
 * instead of replaying every entrance animation. `doc` is injectable for
 * tests.
 */
export function paintStreamBubble(bubble, text, doc = globalThis.document) {
  const blocks = splitStreamBlocks(text);
  let state = bubble._stream;
  if (!state) {
    bubble.innerHTML = '';
    state = bubble._stream = { settled: 0, tail: null, quiet: true };
  }
  // Complete paragraphs: every block except the in-progress tail. Each one
  // is painted exactly once, inserted ahead of the tail so order is kept.
  for (let i = state.settled; i < blocks.length - 1; i++) {
    const html = renderMarkdown(blocks[i]).trim();
    state.settled = i + 1;
    if (!html) continue; // e.g. a lone "---" renders to nothing
    const node = doc.createElement('div');
    node.className = state.quiet ? 'stream-block' : 'stream-block stream-in';
    node.innerHTML = html;
    bubble.insertBefore(node, state.tail);
  }
  state.quiet = false;
  // The in-progress tail paints live per token, with no entrance animation.
  if (!state.tail) {
    state.tail = doc.createElement('div');
    state.tail.className = 'stream-tail';
    bubble.appendChild(state.tail);
  }
  const tailHtml = renderMarkdown(blocks[blocks.length - 1]).trim();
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
  bubble._stream = { settled: 0, tail: null, quiet: false };
  return bubble;
}
