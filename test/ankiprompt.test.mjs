import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeCard, cardsFromFact, collectFacts, MAX_CARDS_PER_FACT } from '../electron/lib/studyjson.js';
import { studyPrompt, STUDY_SYSTEM, CARD_EXAMPLES, CARD_PRINCIPLES } from '../electron/lib/prompts/anki.js';
import { isMarkableTerm } from '../src/terms.js';
import { VOCAB_KINDS, VOCAB_EXAMPLES, VOCAB_GUIDE, normalizeVocabKind, vocabExampleBlock } from '../electron/lib/prompts/vocab.js';
import { findPhrase } from '../src/anchor/text.js';

/* ---------------- the prompt itself ---------------- */

test('the prompt states the three principles and the three-step method', () => {
  assert.match(CARD_PRINCIPLES, /Minimum information principle/);
  assert.match(CARD_PRINCIPLES, /Optimized wording/);
  assert.match(CARD_PRINCIPLES, /Ask for understanding, not recall/);
  assert.match(CARD_PRINCIPLES, /history: why an actor chose/);
  assert.match(CARD_PRINCIPLES, /science and medicine: the mechanism/);
  assert.match(CARD_PRINCIPLES, /"Does history repeat itself\?" is worthless/);
  const prompt = studyPrompt({ docTitle: 'D', unitLabel: 'p. 1', text: 'Some text.', maxCards: 7 });
  assert.match(prompt, /Step 1 — Rewrite/);
  assert.match(prompt, /Step 2 — Find the claims in it that carry understanding/);
  assert.match(prompt, /Step 3 — For each such claim/);
  assert.match(prompt, /AT MOST 7 cards in total/);
  assert.match(prompt, /"cards": \[ \{ "q": "\.\.\.", "a": "\.\.\." \} \]/);
  assert.ok(prompt.trim().endsWith('Some text.'), 'the unit text comes last');
});

test('the worked examples ask why and how, and show what is not worth a card', () => {
  const prompt = studyPrompt({ docTitle: 'D', unitLabel: 'p. 1', text: 'x' });
  assert.match(prompt, /Question-card example 1 \(history\)/);
  assert.match(prompt, /Q: How did Trump's 2024 victory repeat Grover Cleveland's path to the presidency\?/);
  assert.match(prompt, /Q: Why must a patient lie fully relaxed for an ECG trace to be clear\?/);
  assert.match(prompt, /Not worth a card:\n- "Does history repeat itself\?"/);
  assert.match(prompt, /"In what year did Cleveland first win the presidency\?" — 1884 — a bare date/);
  for (const example of CARD_EXAMPLES) {
    for (const [q, a] of example.cards) {
      assert.ok(/^(why|how|what)\b/i.test(q), `asks for understanding: ${q}`);
      assert.ok(normalizeCard({ q, a }), `the example passes its own validator: ${q}`);
    }
    for (const [q] of example.rejected) {
      const verdict = normalizeCard({ q, a: 'some three word answer' });
      // The validator catches the mechanical ones; the rest are judgment calls the prompt teaches.
      if (/^(does|in what year|how many)/i.test(q)) assert.equal(verdict, null, `the validator rejects: ${q}`);
    }
  }
});

test('the system prompt asks for JSON only, keeps vocabulary, and asks the model to judge the subject', () => {
  assert.match(STUDY_SYSTEM, /strictly valid JSON/);
  assert.match(STUDY_SYSTEM, /vocabulary/);
  assert.match(STUDY_SYSTEM, /Minimum information principle/);
  assert.match(STUDY_SYSTEM, /Infer the subject of the document/);
});

/* ---------------- card validation ---------------- */

test('normalizeCard cleans Q:/A: prefixes, whitespace and trailing punctuation', () => {
  assert.deepEqual(
    normalizeCard({
      q: ' Q: Why did Cleveland lose the   1888 election despite winning the popular vote ',
      a: 'A: Harrison carried the swing states of the day, New York and Indiana, and so won the Electoral College. ',
    }),
    {
      front: 'Why did Cleveland lose the 1888 election despite winning the popular vote?',
      back: 'Harrison carried the swing states of the day, New York and Indiana, and so won the Electoral College',
    }
  );
  assert.deepEqual(
    normalizeCard({ question: 'Why is the Dead Sea called dead', answer: 'because its salt content lets only simple organisms live in it' }),
    { front: 'Why is the Dead Sea called dead?', back: 'because its salt content lets only simple organisms live in it' }
  );
});

test('normalizeCard rejects yes/no questions, bare recall, stubs and paragraphs', () => {
  assert.equal(normalizeCard({ q: 'Does history repeat itself?', a: 'No, not literally' }), null, 'yes/no');
  assert.equal(normalizeCard({ q: 'Is the Dead Sea salty?', a: 'Yes, seven times saltier than the ocean' }), null, 'yes/no');
  assert.equal(normalizeCard({ q: 'In what year did Cleveland first win the presidency?', a: 'in the year 1884' }), null, 'bare date');
  assert.equal(normalizeCard({ q: 'How many chambers does the heart have?', a: 'it has four chambers' }), null, 'bare count');
  assert.equal(normalizeCard({ q: 'How long is the Dead Sea?', a: '74 km' }), null, 'a bare figure is not an explanation');
  assert.equal(normalizeCard({ q: 'What is the Dead Sea?', a: 'the Dead Sea' }), null, 'restates the front');
  assert.equal(normalizeCard({ q: 'Why?', a: 'because of salt content' }), null, 'stub');
  assert.equal(normalizeCard({ q: 'Why does it float?', a: 'because of the high salt content' }), null, 'too short to name its subject');
  const paragraph = Array.from({ length: 80 }, () => 'word').join(' ');
  assert.equal(normalizeCard({ q: 'Why did the First Barons\' War break out?', a: paragraph }), null, 'a paragraph is not a card');
  assert.equal(normalizeCard('nonsense'), null);
});

test('normalizeCard keeps understanding questions with explanatory answers', () => {
  assert.ok(normalizeCard({ q: 'Who benefited from the repeal of the Corn Laws, and why?', a: 'Urban workers and manufacturers: cheaper imported grain lowered food prices and wages pressure.' }));
  assert.ok(normalizeCard({ q: 'Why can the four-chambered heart be treated as having only two chambers electrically?', a: 'The two atria depolarize together and then the two ventricles do, so the ECG sees just two electrical events per beat.' }));
  assert.ok(normalizeCard({ q: 'What does the Cleveland–Trump parallel suggest about a defeated president\'s coalition?', a: 'That losing office does not dissolve it; the base can persist and return.' }));
});

test('cardsFromFact deduplicates by question across the unit and caps per fact', () => {
  const seen = new Set();
  const first = cardsFromFact(
    {
      quote: 'x',
      cards: [
        { q: 'Why does the Dead Sea keep swimmers afloat?', a: 'its extreme salt content makes the water dense enough to buoy a body' },
        { q: 'why does the dead sea keep swimmers afloat', a: 'the water is so dense with salt that a body floats' }, // same question, different words
        { q: 'Why can only simple organisms live in the Dead Sea?', a: 'the salt concentration is far beyond what complex life tolerates' },
      ],
    },
    seen
  );
  assert.equal(first.cards.length, 2);
  assert.equal(first.dropped, 1);

  const second = cardsFromFact({ quote: 'y', cards: [{ q: 'Why does the Dead Sea keep swimmers afloat?', a: 'because of its salt density' }] }, seen);
  assert.equal(second.cards.length, 0, 'a question already asked by another fact is not asked twice');

  const many = cardsFromFact({
    quote: 'z',
    cards: Array.from({ length: 8 }, (_, n) => ({ q: `Why does mechanism number ${n} of the sea matter?`, a: `because reason number ${n} follows from it` })),
  });
  assert.equal(many.cards.length, MAX_CARDS_PER_FACT);
  assert.equal(many.dropped, 8 - MAX_CARDS_PER_FACT);
});

test('collectFacts keeps the quotes, attaches valid cards, and honours the unit-wide cap', () => {
  const raw = [
    { quote: 'Its shoreline is the lowest point on the Earth\'s surface, averaging 396 m below sea level.', cards: [
      { q: 'Why is the Dead Sea shoreline the lowest point on the Earth\'s surface?', a: 'it lies in a rift valley that has sunk far below sea level' },
      { q: 'What makes the Dead Sea basin keep sinking?', a: 'the rift between two plates continues to pull apart' },
    ] },
    { quote: 'Its density keeps swimmers afloat.', cards: [{ q: 'Why does the Dead Sea keep swimmers afloat?', a: 'its salt makes the water dense enough to buoy a body' }] },
    { quote: 'short', cards: [{ q: 'Why is this one kept?', a: 'it should not be kept' }] }, // quote too short: dropped with its cards
    { quote: 'It is seven times as salty (30% by volume) as the ocean.', cards: [
      { q: 'Why is the Dead Sea so much saltier than the ocean?', a: 'water flows in but only evaporates out, leaving the salt behind' },
      { q: 'What does evaporation without outflow do to a lake over time?', a: 'it concentrates dissolved salts until the water becomes brine' },
    ] },
  ];
  const { facts, droppedCards } = collectFacts(raw, { maxFacts: 6, maxCards: 4 });
  assert.deepEqual(facts.map((fact) => fact.cards.length), [2, 1, 1], 'the cap of 4 is spread in fact order');
  assert.equal(droppedCards, 1);
  assert.equal(facts[3], undefined);

  const unlimited = collectFacts(raw, { maxFacts: 2, maxCards: 100 });
  assert.equal(unlimited.facts.length, 2, 'maxFacts still applies');

  const none = collectFacts(raw, { maxCards: 0 });
  assert.ok(none.facts.length >= 3 && none.facts.every((fact) => fact.cards.length === 0), 'a cap of 0 keeps the highlights, drops the cards');

  const legacy = collectFacts([{ quote: 'A plain quote with no cards at all.' }, 'a bare string quote here']);
  assert.deepEqual(legacy.facts.map((fact) => fact.cards), [[], []]);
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
