import test from 'node:test';
import assert from 'node:assert/strict';

import { planQuiz, unitCapacity, describePlan } from '../src/quizplan.js';
import {
  parseQuizJson,
  normalizeQuestion,
  shuffleChoices,
  shuffle,
} from '../electron/lib/quizjson.js';

const units = (counts) =>
  counts.map((noteCount, index) => ({
    key: `page:${index + 1}`,
    label: `p. ${index + 1}`,
    noteCount,
  }));

/* ------------------------------------------------------------------ */
/* Coverage: no lower clamp — fewer questions than units is allowed    */
/* ------------------------------------------------------------------ */

test('the allocation always adds up to the reported total', () => {
  for (const counts of [[3], [1, 1], [5, 2, 9, 1], [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]]) {
    for (const requested of [0, 1, 3, 7, 12, 40, 500]) {
      const plan = planQuiz(units(counts), requested);
      assert.equal(plan.allocation.length, counts.length, 'no unit is dropped from the plan');
      assert.equal(
        plan.allocation.reduce((sum, slot) => sum + slot.count, 0),
        plan.total,
        'the allocation adds up to the reported total'
      );
    }
  }
});

test('asking for fewer questions than there are units does not raise the count', () => {
  const plan = planQuiz(units([4, 4, 4, 4, 4]), 2);
  assert.equal(plan.total, 2, 'the request is honoured as-is');
  assert.equal(plan.minimum, 1);
  assert.equal(plan.clamped, null);
  assert.equal(plan.covered, 2);
  assert.match(describePlan(plan), /2 questions across the 2 most annotated of 5 parts/);
});

test('with fewer questions than units, the note-richest units are asked first', () => {
  const plan = planQuiz(units([1, 9, 2, 7]), 2);
  const byLabel = Object.fromEntries(plan.allocation.map((slot) => [slot.label, slot.count]));
  assert.equal(byLabel['p. 2'], 1, 'most notes asked first');
  assert.equal(byLabel['p. 4'], 1, 'second-most asked second');
  assert.equal(byLabel['p. 1'], 0, 'note-poor unit skipped');
  assert.equal(byLabel['p. 3'], 0, 'note-poor unit skipped');
});

test('at one question per unit and above, every unit is asked', () => {
  for (const counts of [[3], [1, 1], [5, 2, 9, 1]]) {
    for (const requested of [counts.length, counts.length + 2, 500]) {
      const plan = planQuiz(units(counts), requested);
      for (const slot of plan.allocation) {
        assert.ok(slot.count >= 1, `${slot.label} got ${slot.count} with requested=${requested}`);
      }
    }
  }
});

test('asking for more than the notes support lowers the count', () => {
  const plan = planQuiz(units([1, 2]), 50);
  assert.equal(plan.capacity, 3);
  assert.equal(plan.total, 3);
  assert.equal(plan.clamped, 'lowered');
  assert.match(describePlan(plan), /Lowered to 3/);
});

test('a request that fits is honoured exactly', () => {
  const plan = planQuiz(units([5, 5, 5]), 9);
  assert.equal(plan.total, 9);
  assert.equal(plan.clamped, null);
});

test('no unit is allocated more questions than its notes can support', () => {
  const plan = planQuiz(units([1, 1, 20]), 22);
  const byLabel = Object.fromEntries(plan.allocation.map((slot) => [slot.label, slot.count]));
  assert.equal(byLabel['p. 1'], 1);
  assert.equal(byLabel['p. 2'], 1);
  assert.equal(byLabel['p. 3'], 20);
  assert.equal(plan.total, 22);
});

test('extra questions go to the units with the most notes', () => {
  const plan = planQuiz(units([1, 10, 1]), 6);
  const counts = plan.allocation.map((slot) => slot.count);
  assert.equal(plan.total, 6);
  assert.equal(counts[0], 1);
  assert.equal(counts[2], 1);
  assert.equal(counts[1], 4, 'the note-rich unit absorbs the remainder');
});

test('units with no notes are excluded rather than asked about', () => {
  const plan = planQuiz(units([3, 0, 2]), 5);
  assert.equal(plan.units, 2);
  assert.deepEqual(plan.allocation.map((slot) => slot.label), ['p. 1', 'p. 3']);
});

test('a document with no notes yields an empty, explained plan', () => {
  const plan = planQuiz([], 10);
  assert.equal(plan.total, 0);
  assert.deepEqual(plan.allocation, []);
  assert.match(describePlan(plan), /no notes/i);
});

test('capacity is at least one even for a single note', () => {
  assert.equal(unitCapacity(1), 1);
  assert.equal(unitCapacity(0), 1);
  assert.equal(unitCapacity(7), 7);
});

/* ------------------------------------------------------------------ */
/* Question validation                                                 */
/* ------------------------------------------------------------------ */

const good = {
  question: 'What does a social contract describe?',
  choices: [
    'An agreement to form a government and abide by its laws',
    'A treaty between two nations',
    'A contract of employment',
    'A record of a census',
  ],
  answer: 'An agreement to form a government and abide by its laws',
  explanation: 'It is the agreement people make to be governed.',
};

test('a well-formed question is accepted and the answer located by text', () => {
  const question = normalizeQuestion(good, { unitKey: 'page:2', unitLabel: 'p. 2' });
  assert.equal(question.answerIndex, 0);
  assert.equal(question.choices.length, 4);
  assert.equal(question.unitLabel, 'p. 2');
  assert.match(question.explanation, /agreement/);
});

test('"A)" and "2." prefixes on choices and answers are handled', () => {
  const question = normalizeQuestion({
    question: 'Which is the capital of the example?',
    choices: ['A) Alpha', 'B) Beta', 'C) Gamma'],
    answer: 'B) Beta',
  });
  assert.deepEqual(question.choices, ['Alpha', 'Beta', 'Gamma']);
  assert.equal(question.answerIndex, 1);
});

test('a bare letter or number answer refers to a position', () => {
  assert.equal(normalizeQuestion({ ...good, answer: 'B' }).answerIndex, 1);
  assert.equal(normalizeQuestion({ ...good, answer: '3' }).answerIndex, 2);
});

test('an explicit answerIndex is accepted as a fallback', () => {
  const { answer, ...withoutAnswer } = good;
  assert.equal(normalizeQuestion({ ...withoutAnswer, answerIndex: 2 }).answerIndex, 2);
});

test('questions whose answer cannot be identified are rejected', () => {
  assert.equal(normalizeQuestion({ ...good, answer: 'something not in the list' }), null);
  assert.equal(normalizeQuestion({ ...good, answer: '', answerIndex: 9 }), null);
  const { answer, ...noAnswer } = good;
  assert.equal(normalizeQuestion(noAnswer), null);
});

test('duplicate choices are rejected, because the answer becomes ambiguous', () => {
  assert.equal(
    normalizeQuestion({
      question: 'Which one is right?',
      choices: ['Alpha', 'alpha ', 'Beta'],
      answer: 'Beta',
    }),
    null
  );
});

test('too few or too many choices are rejected', () => {
  assert.equal(normalizeQuestion({ ...good, choices: ['only', 'two'], answer: 'only' }), null);
  assert.equal(
    normalizeQuestion({
      question: 'Pick one of many',
      choices: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
      answer: 'a',
    }),
    null
  );
});

test('an empty or trivial question stem is rejected', () => {
  assert.equal(normalizeQuestion({ ...good, question: 'Why?' }), null);
  assert.equal(normalizeQuestion({ ...good, question: '' }), null);
  assert.equal(normalizeQuestion(null), null);
});

/* ------------------------------------------------------------------ */
/* Parsing a whole reply                                               */
/* ------------------------------------------------------------------ */

test('a fenced reply with a reasoning block still parses', () => {
  const reply =
    '<think>Let me pick a question from note 1.</think>\n```json\n' +
    JSON.stringify({ questions: [good] }) +
    '\n```';
  const parsed = parseQuizJson(reply, { unitKey: 'page:1', unitLabel: 'p. 1' });
  assert.equal(parsed.questions.length, 1);
  assert.equal(parsed.questions[0].unitKey, 'page:1');
});

test('malformed questions are dropped and counted, good ones kept', () => {
  const reply = JSON.stringify({
    questions: [
      good,
      { question: 'Broken, no choices' },
      { ...good, question: 'Duplicate answer text here?', choices: ['x', 'x', 'y', 'z'], answer: 'y' },
      { ...good, question: 'A second perfectly good question?' },
    ],
  });
  const parsed = parseQuizJson(reply);
  assert.equal(parsed.questions.length, 2);
  assert.equal(parsed.dropped, 2);
});

test('the same question asked twice is only kept once', () => {
  const parsed = parseQuizJson(JSON.stringify({ questions: [good, { ...good }] }));
  assert.equal(parsed.questions.length, 1);
  assert.equal(parsed.dropped, 1);
});

test('a truncated reply keeps the questions that completed', () => {
  const full = JSON.stringify({ questions: [good, good] });
  const truncated = full.slice(0, full.length - 60);
  const parsed = parseQuizJson(truncated);
  assert.ok(parsed.questions.length >= 1);
  assert.equal(parsed.repaired, true);
});

test('a reply with nothing usable throws rather than producing an empty quiz', () => {
  assert.throws(() => parseQuizJson('I cannot write questions about that.'), /valid JSON/);
  assert.throws(() => parseQuizJson(''), /empty reply/);
});

/* ------------------------------------------------------------------ */
/* Choice order                                                        */
/* ------------------------------------------------------------------ */

test('shuffling choices keeps the answer pointing at the same text', () => {
  const question = normalizeQuestion(good);
  const correct = question.choices[question.answerIndex];
  // A reversing "shuffle" is the worst case for an index that is not updated.
  let calls = 0;
  const reversing = () => {
    calls += 1;
    return 0;
  };
  const shuffled = shuffleChoices(question, reversing);
  assert.ok(calls > 0);
  assert.equal(shuffled.choices[shuffled.answerIndex], correct);
  assert.equal(shuffled.choices.length, question.choices.length);
  assert.deepEqual([...shuffled.choices].sort(), [...question.choices].sort());
});

test('the correct answer does not always sit first after shuffling', () => {
  const question = normalizeQuestion(good);
  const positions = new Set();
  for (let seed = 0; seed < 40; seed += 1) {
    let n = seed + 1;
    const rng = () => {
      n = (n * 1103515245 + 12345) % 2147483648;
      return n / 2147483648;
    };
    positions.add(shuffleChoices(question, rng).answerIndex);
  }
  assert.ok(positions.size > 1, `answer landed in ${positions.size} distinct positions`);
});

test('shuffle preserves the multiset of items', () => {
  const items = [1, 2, 3, 4, 5];
  const out = shuffle(items, () => 0.5);
  assert.deepEqual([...out].sort(), items);
  assert.deepEqual(items, [1, 2, 3, 4, 5], 'the input is not mutated');
});
