import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BLOCKED_HOSTS,
  CANNOT_ANSWER_MARKER,
  CANNOT_ANSWER_INSTRUCTION,
  WEB_FALLBACK_SYSTEM,
  isBlockedSource,
  extractCannotAnswer,
  webSearchPlugin,
  webSourceLinks,
  appendSourcesSection,
} from '../electron/lib/websources.js';

/* ---------------- cannot-answer detection ---------------- */

test('the marker line is detected and stripped', () => {
  assert.equal(extractCannotAnswer(`${CANNOT_ANSWER_MARKER}\nThe passage never defines the term.`), 'The passage never defines the term.');
});

test('marker detection tolerates leading whitespace and no note', () => {
  assert.equal(extractCannotAnswer(`  ${CANNOT_ANSWER_MARKER}\n`), '');
});

test('an ordinary answer is not a cannot-answer', () => {
  assert.equal(extractCannotAnswer('The term means… [p. 3]'), null);
  assert.equal(extractCannotAnswer('I cannot answer that from the text.'), null, 'plain prose is not the marker');
  assert.equal(extractCannotAnswer(''), null);
});

test('the instruction names the exact marker the detector looks for', () => {
  assert.ok(CANNOT_ANSWER_INSTRUCTION.includes(CANNOT_ANSWER_MARKER));
});

/* ---------------- trusted-source policy ---------------- */

test('reddit and low-trust forums/social are blocked', () => {
  assert.ok(BLOCKED_HOSTS.includes('reddit.com'));
  assert.ok(isBlockedSource('https://www.reddit.com/r/AskHistorians/comments/x'));
  assert.ok(isBlockedSource('http://old.reddit.com/x'));
  assert.ok(isBlockedSource('https://quora.com/question'));
  assert.ok(isBlockedSource('https://x.com/someone/status/1'));
  assert.ok(isBlockedSource('https://facebook.com/page'));
  assert.ok(isBlockedSource('https://instagram.com/p/x'));
});

test('reputable hosts are not blocked', () => {
  assert.ok(!isBlockedSource('https://www.nytimes.com/article'));
  assert.ok(!isBlockedSource('https://en.wikipedia.org/wiki/X'));
  assert.ok(!isBlockedSource('https://developer.mozilla.org/en-US/docs/x'));
  assert.ok(!isBlockedSource('https://www.nature.com/articles/x'));
});

test('non-http(s) and unparseable URLs are treated as blocked', () => {
  assert.ok(isBlockedSource('javascript:alert(1)'));
  assert.ok(isBlockedSource('data:text/html,hi'));
  assert.ok(isBlockedSource('not a url'));
});

test('a lookalike host does not match the blocklist', () => {
  assert.ok(!isBlockedSource('https://notreddit.com/'), 'substring match must not block');
  assert.ok(!isBlockedSource('https://reddit.com.evil.example/'), 'suffix trick must not block');
});

test('the fallback prompt states the trusted-source policy', () => {
  assert.ok(WEB_FALLBACK_SYSTEM.includes('reddit.com'));
  assert.ok(WEB_FALLBACK_SYSTEM.includes('Markdown link'));
  assert.ok(!WEB_FALLBACK_SYSTEM.includes('[p. N]'), 'no document citation rules in the web prompt');
});

/* ---------------- annotation links ---------------- */

const cite = (url, title) => ({ type: 'url_citation', url_citation: { url, title } });

test('webSourceLinks keeps trusted annotations and drops blocked ones', () => {
  const links = webSourceLinks([
    cite('https://en.wikipedia.org/wiki/X', 'X — Wikipedia'),
    cite('https://www.reddit.com/r/x', 'Reddit thread'),
    cite('https://example.com/a', 'Example'),
  ]);
  assert.deepEqual(
    links.map((l) => l.url),
    ['https://en.wikipedia.org/wiki/X', 'https://example.com/a']
  );
  assert.equal(links[0].title, 'X — Wikipedia');
});

test('webSourceLinks skips duplicates and URLs already linked inline', () => {
  const links = webSourceLinks(
    [
      cite('https://example.com/a', 'A'),
      cite('https://example.com/a', 'A again'),
      cite('https://example.com/b', 'B'),
    ],
    'see [A](https://example.com/a) for details'
  );
  assert.deepEqual(
    links.map((l) => l.url),
    ['https://example.com/b']
  );
});

test('webSourceLinks ignores non-citation annotations and missing data', () => {
  assert.deepEqual(webSourceLinks(null), []);
  assert.deepEqual(webSourceLinks([{ type: 'other' }, { type: 'url_citation' }]), []);
});

test('webSearchPlugin builds the OpenRouter web plugin', () => {
  assert.deepEqual(webSearchPlugin(5), [{ id: 'web', max_results: 5 }]);
});

test('appendSourcesSection appends a Markdown list, or nothing when empty', () => {
  const withSources = appendSourcesSection('The answer.', [
    { url: 'https://example.com/a', title: 'Example A' },
  ]);
  assert.ok(withSources.includes('**Sources:**'));
  assert.ok(withSources.includes('- [Example A](https://example.com/a)'));
  assert.ok(withSources.startsWith('The answer.'));
  assert.equal(appendSourcesSection('The answer.', []), 'The answer.');
});
