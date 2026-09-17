import test from 'node:test';
import assert from 'node:assert/strict';

import { studyPrompt, STUDY_SYSTEM } from '../electron/lib/prompts/study.js';
import { isMarkableTerm } from '../src/terms.js';
import { VOCAB_KINDS, VOCAB_EXAMPLES, VOCAB_GUIDE, normalizeVocabKind, vocabExampleBlock } from '../electron/lib/prompts/vocab.js';
import { findPhrase } from '../src/anchor/text.js';

/* ---------------- the prompt itself ---------------- */

test('the prompt asks for vocabulary and nothing else', () => {
  const prompt = studyPrompt({ docTitle: 'D', unitLabel: 'p. 1', text: 'Some text.' });
  assert.match(prompt, /"vocabulary": \[ \{ "term": "\.\.\.", "kind": "person\|event\|document\|term", "definition": "\.\.\." \} \]/);
  // The claim-highlighting half of auto-study is gone: no facts, no question cards.
  assert.doesNotMatch(prompt, /"facts"/);
  assert.doesNotMatch(prompt, /"q":/);
  assert.doesNotMatch(prompt, /cards/i);
  assert.ok(prompt.trim().endsWith('Some text.'), 'the unit text comes last');
});

test('the prompt insists a term is verbatim, so it can be highlighted where it appears', () => {
  const prompt = studyPrompt({ docTitle: 'D', unitLabel: 'p. 1', text: 'x' });
  assert.match(prompt, /verbatim, contiguous span copied exactly from the text/);
  assert.match(prompt, /never propose a term that does not appear in the text/);
});

test('what earlier pages covered is passed on, so a page spends itself on what is new', () => {
  const prompt = studyPrompt({
    docTitle: 'D',
    unitLabel: 'p. 4',
    text: 'x',
    covered: ['social contract', 'Leviathan'],
  });
  assert.match(prompt, /Already covered by earlier pages/);
  assert.match(prompt, /- social contract/);
  assert.match(prompt, /- Leviathan/);

  const first = studyPrompt({ docTitle: 'D', unitLabel: 'p. 1', text: 'x' });
  assert.doesNotMatch(first, /Already covered/, 'the first page is not told about an empty list');
});

test('the system prompt asks for JSON only, and for the model to judge the subject', () => {
  assert.match(STUDY_SYSTEM, /strictly valid JSON/);
  assert.match(STUDY_SYSTEM, /vocabulary/);
  assert.match(STUDY_SYSTEM, /Infer the subject of the document/);
  assert.doesNotMatch(STUDY_SYSTEM, /card/i);
});

/* ---------------- interaction with known terms ---------------- */

test('a question front is never treated as a known term to underline', () => {
  assert.ok(!isMarkableTerm('How long is the Dead Sea?'));
  assert.ok(!isMarkableTerm('Why salt?'));
  assert.ok(isMarkableTerm('Dead Sea'));
});

/* ---------------- vocabulary: people, events, documents, terms ---------------- */

test('vocabulary covers people, events, documents and terms, and the prompt says so', () => {
  assert.deepEqual(VOCAB_KINDS, ['person', 'event', 'document', 'term']);
  for (const kind of VOCAB_KINDS) assert.match(VOCAB_GUIDE, new RegExp(`"${kind}"`));
  assert.match(VOCAB_GUIDE, /A date on its own is never an item/);
  const prompt = studyPrompt({ docTitle: 'D', unitLabel: 'p. 1', text: 'x' });
  assert.match(prompt, /"kind": "person\|event\|document\|term"/);
  assert.match(prompt, /Vocabulary guide:/);
  assert.match(prompt, /\[document\] Magna Carta —/);
  assert.match(prompt, /\[person\] Rosalind Franklin —/);
  assert.match(prompt, /\[event\] First Barons' War — 1215–1217\./);
});

test('every example item is verbatim in its example text, so the app could anchor it', () => {
  for (const example of VOCAB_EXAMPLES) {
    for (const item of example.items) {
      assert.ok(VOCAB_KINDS.includes(item.kind), item.term);
      assert.ok(findPhrase(example.text, item.term), `"${item.term}" must appear verbatim in the example`);
      assert.ok(item.definition.length > 40, `${item.term} has a substantive back`);
      assert.ok(!item.definition.toLowerCase().startsWith(item.term.toLowerCase()), `${item.term}: back does not restate the front`);
    }
  }
  const kinds = new Set(VOCAB_EXAMPLES.flatMap((example) => example.items.map((item) => item.kind)));
  assert.deepEqual([...kinds].sort(), ['document', 'event', 'person', 'term'], 'the examples show all four kinds');
  assert.match(vocabExampleBlock(), /Vocabulary example 2 text:/);
});

test('an event example leads with its date; a person with who they were', () => {
  const byTerm = Object.fromEntries(VOCAB_EXAMPLES.flatMap((example) => example.items).map((item) => [item.term, item]));
  assert.match(byTerm["First Barons' War"].definition, /^1215–1217\./);
  assert.match(byTerm['King John'].definition, /^King of England \(r\. 1199–1216\)/);
  assert.match(byTerm['Magna Carta'].definition, /1215/);
  assert.match(byTerm['Photograph 51'].definition, /1952/);
});

test('normalizeVocabKind accepts our kinds and coerces a model’s synonyms, defaulting to term', () => {
  assert.equal(normalizeVocabKind('Person'), 'person');
  assert.equal(normalizeVocabKind('event'), 'event');
  assert.equal(normalizeVocabKind('historical figure'), 'person');
  assert.equal(normalizeVocabKind('treaty'), 'document');
  assert.equal(normalizeVocabKind('battle'), 'event');
  assert.equal(normalizeVocabKind('concept'), 'term');
  assert.equal(normalizeVocabKind(undefined), 'term');
  assert.equal(normalizeVocabKind(42), 'term');
});
