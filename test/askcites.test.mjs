import test from 'node:test';
import assert from 'node:assert/strict';

import { renderMarkdown } from '../src/util.js';

test('page citations become links', () => {
  const html = renderMarkdown('The rate rose sharply [p. 3] after the vote.');
  assert.match(html, /<a class="cite" data-page="3" title="Go to page 3">\[p\. 3\]<\/a>/);
});

test('page citations tolerate missing space', () => {
  const html = renderMarkdown('See the appendix [p.12] for details.');
  assert.match(html, /data-page="12"/);
});

test('section citations become links', () => {
  const html = renderMarkdown('The method is described in [§ "Methods"] above.');
  assert.match(
    html,
    /<a class="cite" data-section="Methods" title="Go to section">\[§ &quot;Methods&quot;\]<\/a>/
  );
});

test('section titles with & round-trip through entities', () => {
  const html = renderMarkdown('As shown in [§ "Fish & Chips"].');
  assert.match(html, /data-section="Fish &amp; Chips"/);
  assert.match(html, /\[§ &quot;Fish &amp; Chips&quot;\]/);
});

test('non-citation brackets are untouched', () => {
  const html = renderMarkdown('An array[0] and [not a cite] stay literal.');
  assert.ok(!html.includes('class="cite"'));
  assert.ok(html.includes('[not a cite]'));
});

test('> lines become clickable quote blocks', () => {
  const html = renderMarkdown('> The quick brown fox\n\nA comment.');
  assert.match(html, /<blockquote class="quote" title="Jump to this passage in the document">/);
  assert.ok(html.includes('The quick brown fox'));
});

test('quotes keep their citations as links', () => {
  const html = renderMarkdown('> The rate rose [p. 3]');
  assert.match(html, /<blockquote class="quote"/);
  assert.match(html, /data-page="3"/);
});

test('> mid-line is not a blockquote', () => {
  const html = renderMarkdown('a > b is not a quote block');
  assert.ok(!html.includes('<blockquote'));
});

test('bare > line is skipped', () => {
  const html = renderMarkdown('>\n\ntext');
  assert.ok(!html.includes('<blockquote'));
  assert.ok(html.includes('text'));
});

test('model output is still HTML-escaped', () => {
  const html = renderMarkdown('<script>alert(1)</script> [p. 2]');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.match(html, /data-page="2"/);
});

test('existing markdown still renders', () => {
  const html = renderMarkdown('## Head\n\n- one\n- two\n\n**bold** and *ital* and `code`');
  assert.match(html, /<h2>Head<\/h2>/);
  assert.match(html, /<li>one<\/li>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>ital<\/em>/);
  assert.match(html, /<code>code<\/code>/);
});

/* ---------------- web-source links (Ask fallback) ---------------- */

test('markdown links become web-src links opening in the browser', () => {
  const html = renderMarkdown('See [the docs](https://example.com/docs) for details.');
  assert.match(
    html,
    /<a class="web-src" href="https:\/\/example\.com\/docs" target="_blank" rel="noopener" title="Open source in browser">the docs<\/a>/
  );
  assert.ok(!html.includes('class="cite"'));
});

test('web-src links are visually distinct from document citations', () => {
  const html = renderMarkdown('From [p. 3] and [the docs](https://example.com/docs).');
  assert.ok(html.includes('class="cite"'), 'document citation keeps its class');
  assert.ok(html.includes('class="web-src"'), 'web source gets its own class');
});

test('links to blocked hosts degrade to plain text', () => {
  const html = renderMarkdown('Per [a thread](https://www.reddit.com/r/x) and [a post](https://x.com/y).');
  assert.ok(!html.includes('<a class="web-src"'), 'no clickable link to blocked hosts');
  assert.ok(!html.includes('reddit.com'), 'blocked URLs are dropped, not shown');
  assert.ok(html.includes('a thread'), 'the label text survives');
});

test('non-http links are never linkified', () => {
  const html = renderMarkdown('Try [click](javascript:alert(1)) me.');
  assert.ok(!html.includes('href="javascript:'), 'javascript: URLs are not linked');
});

test('query strings survive entity round-tripping in hrefs', () => {
  const html = renderMarkdown('See [results](https://example.com/s?a=1&b=2).');
  assert.ok(html.includes('href="https://example.com/s?a=1&amp;b=2"'), 'href stays valid HTML');
});

test('the appended Sources section renders as web-src links', () => {
  const html = renderMarkdown('The answer.\n\n**Sources:**\n- [Example](https://example.com/a)');
  assert.ok(html.includes('<strong>Sources:</strong>'));
  assert.match(html, /<a class="web-src" href="https:\/\/example\.com\/a"/);
});
