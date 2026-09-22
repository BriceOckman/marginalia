import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  splitStreamBlocks,
  paintStreamBubble,
  ensureStreamBubble,
  createStreamPainter,
} from '../src/ui/streamrender.js';

/* Minimal fake DOM: elements with classList, innerHTML, and child ops. */
function makeElement(tag) {
  const children = [];
  const classes = new Set();
  const node = {
    tag,
    children,
    parentElement: null,
    _html: '',
    htmlSets: 0,
    get innerHTML() {
      return this._html;
    },
    set innerHTML(v) {
      this._html = String(v);
      this.htmlSets += 1;
      // Like the real DOM, assigning innerHTML replaces the children.
      for (const child of children) child.parentElement = null;
      children.length = 0;
    },
    get className() {
      return [...classes].join(' ');
    },
    set className(v) {
      classes.clear();
      for (const c of String(v).split(/\s+/)) if (c) classes.add(c);
    },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    appendChild(child) {
      child.parentElement = node;
      children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentElement = node;
      if (!ref) {
        children.push(child);
        return child;
      }
      const i = children.indexOf(ref);
      if (i === -1) children.push(child);
      else children.splice(i, 0, child);
      return child;
    },
  };
  return node;
}

const fakeDoc = { createElement: (tag) => makeElement(tag) };

/** Host with a querySelector covering the two selectors streamrender uses. */
function makeHost() {
  const host = makeElement('div');
  host.querySelector = (sel) => {
    const nodes = [];
    const walk = (n) => {
      nodes.push(n);
      n.children.forEach(walk);
    };
    walk(host);
    if (sel === '.msg.assistant.is-streaming') {
      return (
        nodes.find(
          (n) =>
            n.classList.contains('msg') &&
            n.classList.contains('assistant') &&
            n.classList.contains('is-streaming')
        ) ?? null
      );
    }
    if (sel === '.msg.assistant > .thinking') {
      return (
        nodes.find(
          (n) =>
            n.classList.contains('thinking') &&
            n.parentElement?.classList.contains('msg') &&
            n.parentElement?.classList.contains('assistant')
        ) ?? null
      );
    }
    return null;
  };
  return host;
}

/** A live (taken-over) bubble, as ensureStreamBubble would hand back. */
function liveBubble() {
  const host = makeHost();
  const placeholder = makeElement('div');
  placeholder.className = 'msg assistant';
  placeholder.appendChild(makeElement('span')).classList.add('thinking');
  host.appendChild(placeholder);
  return { host, bubble: ensureStreamBubble(host) };
}

const settledBlocks = (bubble) =>
  bubble.children.filter((c) => c.classList.contains('stream-block'));
const tailOf = (bubble) => bubble.children.find((c) => c.classList.contains('stream-tail'));

test('splitStreamBlocks splits on blank lines', () => {
  assert.deepEqual(splitStreamBlocks('a\n\nb'), ['a', 'b']);
  assert.deepEqual(splitStreamBlocks('a\n\nb\n\nc'), ['a', 'b', 'c']);
});

test('splitStreamBlocks tolerates whitespace-only lines and CRLF', () => {
  assert.deepEqual(splitStreamBlocks('a\r\n\r\nb'), ['a', 'b']);
  assert.deepEqual(splitStreamBlocks('a\n   \n\nb'), ['a', 'b']);
  assert.deepEqual(splitStreamBlocks('a\n\n\n\nb'), ['a', 'b']);
});

test('splitStreamBlocks keeps text without blank lines as one block', () => {
  assert.deepEqual(splitStreamBlocks('just one'), ['just one']);
  assert.deepEqual(splitStreamBlocks(''), ['']);
});

test('the tail streams live with no settled paragraphs yet', () => {
  const { bubble } = liveBubble();
  paintStreamBubble(bubble, 'Hel', fakeDoc);
  paintStreamBubble(bubble, 'Hello', fakeDoc);
  assert.equal(settledBlocks(bubble).length, 0);
  assert.equal(tailOf(bubble).innerHTML, '<p>Hello</p>');
});

test('a completed paragraph settles once with the fade-in class', () => {
  const { bubble } = liveBubble();
  paintStreamBubble(bubble, 'Hello', fakeDoc);
  paintStreamBubble(bubble, 'Hello\n\nWor', fakeDoc);
  paintStreamBubble(bubble, 'Hello\n\nWorld', fakeDoc);
  const blocks = settledBlocks(bubble);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].innerHTML, '<p>Hello</p>');
  assert.ok(blocks[0].classList.contains('stream-in'));
  assert.equal(tailOf(bubble).innerHTML, '<p>World</p>');
  // Paragraphs stay in order: settled block ahead of the tail.
  assert.deepEqual(
    bubble.children.map((c) => c.className),
    ['stream-block stream-in', 'stream-tail']
  );
});

test('settled paragraphs are never re-rendered by later tokens', () => {
  const { bubble } = liveBubble();
  paintStreamBubble(bubble, 'One\n\nTwo', fakeDoc);
  const first = settledBlocks(bubble)[0];
  assert.equal(first.htmlSets, 1);
  paintStreamBubble(bubble, 'One\n\nTwo!', fakeDoc);
  paintStreamBubble(bubble, 'One\n\nTwo!!', fakeDoc);
  assert.equal(settledBlocks(bubble).length, 1);
  assert.equal(first.htmlSets, 1);
  assert.equal(tailOf(bubble).innerHTML, '<p>Two!!</p>');
});

test('blocks that render to nothing are skipped but still consumed', () => {
  const { bubble } = liveBubble();
  paintStreamBubble(bubble, 'First\n\n---\n\nSecond', fakeDoc);
  const blocks = settledBlocks(bubble);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].innerHTML, '<p>First</p>');
  assert.equal(tailOf(bubble).innerHTML, '<p>Second</p>');
  assert.equal(bubble._stream.consumed, 'First\n\n---\n\n');
});

test('a mid-stream panel re-render settles quietly without replaying fades', () => {
  // renderAsk rebuilt the bubble with the full text: no paint state, but
  // existing content.
  const bubble = makeElement('div');
  bubble.className = 'msg assistant is-streaming';
  bubble.innerHTML = '<p>Old</p>';
  const setsBefore = bubble.htmlSets;
  paintStreamBubble(bubble, 'Old\n\nNew', fakeDoc);
  const blocks = settledBlocks(bubble);
  assert.equal(blocks.length, 1);
  assert.ok(!blocks[0].classList.contains('stream-in'));
  assert.ok(bubble.htmlSets > setsBefore); // the stale full render was rebuilt
  // Live paragraphs after the re-render fade in again.
  paintStreamBubble(bubble, 'Old\n\nNew\n\nNext', fakeDoc);
  const again = settledBlocks(bubble);
  assert.equal(again.length, 2);
  assert.ok(again[1].classList.contains('stream-in'));
});

test('multi-line blocks (lists) settle as one paragraph', () => {
  const { bubble } = liveBubble();
  paintStreamBubble(bubble, '- a\n- b\n\ntail', fakeDoc);
  const blocks = settledBlocks(bubble);
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].innerHTML, /<ul>/);
  assert.match(blocks[0].innerHTML, /<li>a<\/li>/);
});

test('ensureStreamBubble returns the live bubble when present', () => {
  const host = makeHost();
  const bubble = makeElement('div');
  bubble.className = 'msg assistant is-streaming';
  host.appendChild(bubble);
  assert.equal(ensureStreamBubble(host), bubble);
});

test('ensureStreamBubble takes over the Thinking placeholder on first token', () => {
  const host = makeHost();
  const placeholder = makeElement('div');
  placeholder.className = 'msg assistant';
  const thinking = makeElement('span');
  thinking.className = 'thinking';
  placeholder.appendChild(thinking);
  host.appendChild(placeholder);
  const bubble = ensureStreamBubble(host);
  assert.equal(bubble, placeholder);
  assert.ok(bubble.classList.contains('is-streaming'));
  assert.equal(bubble.innerHTML, '');
  assert.deepEqual(bubble._stream, { consumed: '', tail: null, quiet: false });
});

test('ensureStreamBubble returns null with no stream visible', () => {
  const host = makeHost();
  assert.equal(ensureStreamBubble(host), null);
});

test('styles.css carries the paragraph fade and honors reduced motion', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.ok(css.includes('@keyframes stream-block-in'));
  assert.ok(css.includes('.stream-block.stream-in'));
  assert.ok(css.includes('prefers-reduced-motion'));
});

test('the fade is opacity-only so settling never shifts layout', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const keyframes = css.match(/@keyframes stream-block-in\s*\{[^}]*\}/s);
  assert.ok(keyframes, 'stream-block-in keyframes exist');
  assert.ok(!/transform/.test(keyframes[0]), 'no transform in the fade');
  assert.ok(/opacity/.test(keyframes[0]), 'fade uses opacity');
});

test('only the new remainder is scanned: consumed tracks the settled prefix', () => {
  const { bubble } = liveBubble();
  paintStreamBubble(bubble, 'One\n\nTwo', fakeDoc);
  assert.equal(bubble._stream.consumed, 'One\n\n');
  paintStreamBubble(bubble, 'One\n\nTwo\n\nThree', fakeDoc);
  assert.equal(bubble._stream.consumed, 'One\n\nTwo\n\n');
  assert.equal(settledBlocks(bubble).length, 2);
  assert.equal(tailOf(bubble).innerHTML, '<p>Three</p>');
});

test('replaced text rebuilds quietly instead of duplicating paragraphs', () => {
  const { bubble } = liveBubble();
  paintStreamBubble(bubble, 'aaa\n\nbbb', fakeDoc);
  assert.equal(settledBlocks(bubble).length, 1);
  paintStreamBubble(bubble, 'zzz', fakeDoc); // not an append of the old text
  assert.equal(settledBlocks(bubble).length, 0);
  assert.equal(tailOf(bubble).innerHTML, '<p>zzz</p>');
  assert.equal(bubble._stream.consumed, '');
});

/** Fake animation-frame scheduler for painter tests. */
function makeScheduler() {
  const pending = [];
  return {
    scheduler: {
      request: (cb) => {
        pending.push(cb);
        return pending.length; // fake frame id
      },
      cancel: (id) => {
        const i = pending.findIndex((_, idx) => idx + 1 === id);
        if (i !== -1) pending.splice(i, 1);
      },
    },
    runAll() {
      while (pending.length) pending.shift()();
    },
    pendingCount() {
      return pending.length;
    },
  };
}

test('createStreamPainter coalesces many token schedules into one frame', () => {
  const { scheduler, runAll, pendingCount } = makeScheduler();
  const painter = createStreamPainter(scheduler);
  const { bubble } = liveBubble();
  painter.schedule(bubble, 'a', fakeDoc);
  painter.schedule(bubble, 'ab', fakeDoc);
  painter.schedule(bubble, 'abc', fakeDoc);
  assert.equal(pendingCount(), 1);
  runAll();
  assert.equal(tailOf(bubble).innerHTML, '<p>abc</p>');
  assert.equal(pendingCount(), 0);
});

test('createStreamPainter.flush paints the latest text immediately', () => {
  const { scheduler, pendingCount } = makeScheduler();
  const painter = createStreamPainter(scheduler);
  const { bubble } = liveBubble();
  painter.schedule(bubble, 'a', fakeDoc);
  painter.schedule(bubble, 'ab', fakeDoc);
  painter.flush();
  assert.equal(tailOf(bubble).innerHTML, '<p>ab</p>');
  assert.equal(pendingCount(), 0);
});

test('createStreamPainter.cancel drops the pending paint', () => {
  const { scheduler, runAll, pendingCount } = makeScheduler();
  const painter = createStreamPainter(scheduler);
  const { bubble } = liveBubble();
  painter.schedule(bubble, 'a', fakeDoc);
  painter.cancel();
  assert.equal(pendingCount(), 0);
  runAll();
  assert.equal(bubble.children.length, 0);
});

test('createStreamPainter schedules again after a frame ran', () => {
  const { scheduler, runAll, pendingCount } = makeScheduler();
  const painter = createStreamPainter(scheduler);
  const { bubble } = liveBubble();
  painter.schedule(bubble, 'a', fakeDoc);
  runAll();
  painter.schedule(bubble, 'ab', fakeDoc);
  assert.equal(pendingCount(), 1);
  runAll();
  assert.equal(tailOf(bubble).innerHTML, '<p>ab</p>');
});
