import test from 'node:test';
import assert from 'node:assert/strict';

import { parseStudyJson, stripReasoning, repairTruncatedJson } from '../electron/lib/studyjson.js';
import { findPhrase, selectorFromText, findQuote } from '../src/anchor/text.js';

const TEXT =
  'Cloud Workload Characterization\n' +
  'In previous chapters, we had elaborated several contexts that justify the use of Cloud\n' +
  'services for computational needs. Each category of service poses a different workload\n' +
  'challenge. The literature [2-6] is full of such characterization definitions.';

test('model JSON is accepted bare, fenced, or wrapped in prose', () => {
  const bare = parseStudyJson('{"vocabulary":[{"term":"a","definition":"b"}],"facts":[]}');
  assert.equal(bare.vocabulary[0].term, 'a');

  const fenced = parseStudyJson('Here you go:\n```json\n{"vocabulary":[],"facts":[{"quote":"x y z"}]}\n```');
  assert.equal(fenced.facts[0].quote, 'x y z');

  const prose = parseStudyJson('Sure! {"vocabulary":[],"facts":[]} Hope that helps.');
  assert.deepEqual(prose, { subject: '', vocabulary: [], facts: [] });

  assert.throws(() => parseStudyJson('I cannot do that.'), /valid JSON/);
});

test('missing arrays default to empty rather than crashing', () => {
  assert.deepEqual(parseStudyJson('{"vocabulary": null}'), { subject: '', vocabulary: [], facts: [] });
  assert.equal(parseStudyJson('{"subject":"  American politics  ","facts":[]}').subject, 'American politics');
});

test('findPhrase: exact match wins', () => {
  const hit = findPhrase(TEXT, 'workload');
  assert.equal(TEXT.slice(hit.start, hit.end), 'workload');
});

test('findPhrase: case-insensitive at a word boundary, never inside a word', () => {
  const hit = findPhrase(TEXT, 'cloud services');
  assert.equal(TEXT.slice(hit.start, hit.end).toLowerCase(), 'cloud\nservices');
  // "load" occurs inside "Workload" — must not match there.
  assert.equal(findPhrase(TEXT, 'load'), null);
});

test('findPhrase: tolerates the model collapsing a line break to a space', () => {
  const hit = findPhrase(TEXT, 'justify the use of Cloud services for computational needs');
  assert.ok(hit);
  assert.match(TEXT.slice(hit.start, hit.end), /^justify the use of Cloud\nservices for computational needs$/);
});

test('findPhrase: falls back to a leading fragment when the model trims the tail', () => {
  const hit = findPhrase(TEXT, 'Each category of service poses a different workload challenge for everyone involved');
  assert.ok(hit);
  assert.ok(TEXT.slice(hit.start, hit.end).startsWith('Each category of service poses'));
});

test('findPhrase: rejects things that are not in the text', () => {
  assert.equal(findPhrase(TEXT, 'quantum entanglement'), null);
  assert.equal(findPhrase(TEXT, ''), null);
});

test('selectors built from text resolve exactly against the same text', () => {
  const hit = findPhrase(TEXT, 'characterization definitions');
  const selector = selectorFromText(TEXT, hit.start, hit.end);
  assert.equal(selector.exact, 'characterization definitions');
  assert.ok(selector.prefix.endsWith('full of such '));
  const resolved = findQuote(TEXT, selector);
  assert.equal(resolved.confidence, 'exact');
  assert.equal(resolved.start, hit.start);
});

/* ---- replies from small and reasoning-tuned models ---- */

test('a reasoning model\'s <think> block is stripped before parsing', () => {
  const reply =
    '<think>The user wants vocabulary. Let me scan the page... "anarchy" appears.</think>\n' +
    '{"vocabulary":[{"term":"anarchy","definition":"Lawlessness."}],"facts":[]}';
  const parsed = parseStudyJson(reply);
  assert.equal(parsed.vocabulary[0].term, 'anarchy');
});

test('an unclosed thinking tag does not swallow the whole reply', () => {
  assert.equal(stripReasoning('<think>still pondering'), '');
  assert.equal(stripReasoning('<reasoning>a</reasoning> {"x":1}'), '{"x":1}');
});

test('braces inside a thinking block do not get mistaken for the answer', () => {
  const reply =
    '<thinking>Maybe {"vocabulary":[{"term":"WRONG","definition":"from the scratchpad"}]}</thinking>' +
    '{"vocabulary":[{"term":"right","definition":"the real answer"}],"facts":[]}';
  assert.equal(parseStudyJson(reply).vocabulary[0].term, 'right');
});

test('a reply truncated by the output limit keeps its complete entries', () => {
  const truncated =
    '{"vocabulary":[{"term":"government","definition":"Public institutions."},' +
    '{"term":"anarchy","definition":"Lawlessness and discord."},' +
    '{"term":"social cont';
  const parsed = parseStudyJson(truncated);
  assert.equal(parsed.repaired, true);
  assert.equal(parsed.vocabulary.length, 2, 'the two finished terms survive');
  assert.equal(parsed.vocabulary[1].term, 'anarchy');
  assert.deepEqual(parsed.facts, []);
});

test('truncation repair closes nested structures', () => {
  const repaired = repairTruncatedJson('{"facts":[{"quote":"a"},{"quote":"b"}');
  assert.deepEqual(JSON.parse(repaired), { facts: [{ quote: 'a' }, { quote: 'b' }] });
  assert.equal(repairTruncatedJson('not json'), null);
});

test('repair can be disabled, and truly unusable replies still throw', () => {
  const truncated = '{"vocabulary":[{"term":"a","definition":"b"},{"term":"trunc';
  assert.throws(() => parseStudyJson(truncated, { allowRepair: false }), /valid JSON/);
  assert.throws(() => parseStudyJson('Sorry, I cannot help with that.'), /valid JSON/);
  assert.throws(() => parseStudyJson(''), /empty reply/);
});

test('the parse error quotes what the model actually said, for the sidebar', () => {
  try {
    parseStudyJson('I am unable to comply with this request.');
    assert.fail('should have thrown');
  } catch (err) {
    assert.match(err.message, /I am unable to comply/);
  }
});
