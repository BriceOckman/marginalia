/**
 * The flashcard prompt used by auto-study.
 *
 * It is a synthesis of three well-known Anki prompts, kept as text so it can
 * be read, argued with, and unit-tested for the guarantees it makes:
 *
 *   - the minimum information principle and optimized wording (SuperMemo's
 *     twenty rules, as the "professional Anki card creator" prompt states them);
 *   - the four instructions of the simpler deck prompts — simple, clear,
 *     focused; specific and unambiguous questions; direct language;
 *   - the step-by-step method — rewrite plainly, find the claims, then write
 *     cards per claim — which is what stops a model from writing one bloated
 *     card per paragraph.
 *
 * With one deliberate departure: the source prompts' answers are single
 * facts ("74 km"). Here, bare facts — names, dates, definitions — are the
 * vocabulary's job, and the few question cards a page gets are spent on
 * UNDERSTANDING: why, how, what it caused, what it shows, how it compares.
 * The model is told to use judgment about the subject (a history page asks
 * why an actor chose as they did; a physiology page asks for the mechanism),
 * and shown, for each example, the questions not worth a card.
 *
 * Auto-study adds one requirement of its own: every card must cite the
 * verbatim sentence it came from, so the app can highlight that sentence
 * and link the card back to it. A card whose sentence is not in the text is
 * dropped, never invented.
 */

import { VOCAB_GUIDE, vocabRule, vocabExampleBlock } from './vocab.js';

export const CARD_PRINCIPLES = [
  'You write flashcards for a student. Three principles govern every question-and-answer card.',
  '',
  '1. Minimum information principle. Each card teaches exactly one idea — one cause, one ' +
    'mechanism, one comparison, one reason. An explanation with three parts becomes three ' +
    'cards, not one card with three parts. Simplicity never means skipping the hard part — it ' +
    'means cutting the hard part into pieces small enough to recall in one step.',
  '',
  '2. Optimized wording. The question must make the right bulb in the brain light up in ' +
    'minimum time. Specific and unambiguous: it names its subject — the event, the person, the ' +
    'idea, the experiment — and has exactly one correct answer. Simple, direct language, no ' +
    'clauses the reader has to untangle. The answer states the why or how directly, in one to ' +
    'three plain sentences.',
  '',
  '3. Ask for understanding, not recall. Names, dates and definitions are already covered by ' +
    'the vocabulary, so the few question cards on a page are spent on what the student must ' +
    'UNDERSTAND: why something happened, how it worked, what it caused, what it shows, how it ' +
    'compares. Use judgment about the subject —',
  '   history: why an actor chose as they did, what a decision or event led to, what pattern ' +
    'or echo the author draws between periods, why a movement or idea took hold;',
  '   science and medicine: the mechanism, why a result follows from a cause, what an ' +
    'experiment or observation demonstrates, why a method has a condition attached;',
  '   philosophy, theory and argument: what the author claims and on what grounds, what a ' +
    'thought experiment is meant to show, what objection the argument answers;',
  '   law, policy and economics: what a rule is for, what it changed, why it produced a given ' +
    'outcome, who gained and who lost;',
  '   literature and the arts: why a character acts, what a device or scene accomplishes, how ' +
    'a work responds to its moment.',
  '   A question a student could answer without having understood the passage is wasted. ' +
    'Never a yes/no question. Never a generality — "Does history repeat itself?" is worthless; ' +
    '"How did Trump\'s 2024 comeback repeat Grover Cleveland\'s?" is a card.',
  '',
  'What to avoid: yes/no questions; questions answerable without reading the text; questions ' +
    'about a bare date, number or name (vocabulary covers those); answers that restate the ' +
    'question; cards about headings, page numbers, figure captions or references; two cards ' +
    'that ask the same thing in different words.',
].join('\n');

export const CARD_METHOD = [
  'Work step by step, but output only the final JSON:',
  '',
  'Step 1 — Rewrite the passage in clear, concise language, keeping its meaning.',
  'Step 2 — Find the claims in it that carry understanding: the causes, mechanisms, ' +
    'consequences, comparisons and arguments — not the bare facts.',
  'Step 3 — For each such claim, find the verbatim sentence or clause it rests on in the ' +
    'ORIGINAL text, and write the one question that tests whether the student understood it.',
].join('\n');

/**
 * Worked examples: a history passage and a physiology passage, each with the
 * questions worth asking and, for contrast, the ones not worth a card.
 */
export const CARD_EXAMPLES = [
  {
    subject: 'history',
    text:
      'Grover Cleveland won the presidency in 1884, lost it in 1888 to Benjamin Harrison despite ' +
      'winning the popular vote, and won it back in 1892 — the only president to serve two ' +
      'non-consecutive terms until Donald Trump repeated the pattern in 2024 after his 2020 defeat. ' +
      'Cleveland lost in 1888 because Harrison carried New York and Indiana, the swing states of the ' +
      'day, in the Electoral College. The parallel suggests that losing office does not dissolve a ' +
      'president\'s coalition: a defeated incumbent\'s base can persist and return when the ' +
      'succeeding administration falters.',
    cards: [
      [
        'How did Trump\'s 2024 victory repeat Grover Cleveland\'s path to the presidency?',
        'Both lost re-election after one term (Cleveland in 1888, Trump in 2020) and won the office back four years later — the only two non-consecutive presidencies.',
      ],
      [
        'Why did Cleveland lose the 1888 election despite winning the popular vote?',
        'Harrison carried the swing states of the day, New York and Indiana, and so won the Electoral College.',
      ],
      [
        'What does the Cleveland–Trump parallel suggest about a defeated president\'s coalition?',
        'That losing office does not dissolve it: the base can persist and return when the succeeding administration falters.',
      ],
    ],
    rejected: [
      ['Does history repeat itself?', 'Not literally — a generality, and yes/no.'],
      ['In what year did Cleveland first win the presidency?', '1884 — a bare date; vocabulary covers it.'],
      ['Who beat Cleveland in 1888?', 'Benjamin Harrison — a bare name; vocabulary covers it.'],
    ],
  },
  {
    subject: 'physiology',
    text:
      'The contraction of any muscle is associated with electrical changes called depolarization, ' +
      'and these changes can be detected by electrodes attached to the surface of the body. Since ' +
      'all muscular contraction will be detected, the electrical changes associated with contraction ' +
      'of the heart muscle will only be clear if the patient is fully relaxed and no skeletal muscles ' +
      'are contracting. Although the heart has four chambers, from the electrical point of view it ' +
      'can be thought of as having only two, because the two atria contract together, and then the ' +
      'two ventricles contract together.',
    cards: [
      [
        'Why must a patient lie fully relaxed for an ECG trace to be clear?',
        'The electrodes pick up the depolarization of every contracting muscle, so any skeletal muscle activity would be recorded on top of the heart\'s signal.',
      ],
      [
        'Why can the four-chambered heart be treated as having only two chambers electrically?',
        'The two atria depolarize together and then the two ventricles do, so the ECG sees just two electrical events per beat.',
      ],
    ],
    rejected: [
      ['What is depolarization?', 'A definition — vocabulary covers it.'],
      ['How many chambers does the heart have?', 'Four — a bare number.'],
    ],
  },
];

function exampleBlock() {
  return CARD_EXAMPLES.map((example, n) => {
    const good = example.cards.map(([q, a]) => `Q: ${q}\nA: ${a}`).join('\n');
    const bad = example.rejected.map(([q, why]) => `- "${q}" — ${why}`).join('\n');
    return [
      `Question-card example ${n + 1} (${example.subject}) text:\n${example.text}`,
      '',
      `Cards worth making from that text:\n${good}`,
      '',
      `Not worth a card:\n${bad}`,
    ].join('\n');
  }).join('\n\n');
}

/**
 * The system prompt for the auto-study pass. It replaces the reading prompt's
 * "no outside knowledge" rule with the card principles: cards are still
 * grounded in the text (every one cites its sentence), but their wording is
 * the point.
 */
export const STUDY_SYSTEM = [
  CARD_PRINCIPLES,
  '',
  'Infer the subject of the document from its title and text, and ask the kind of question ' +
    'that subject rewards.',
  '',
  'You also identify vocabulary — the people, events, documents and terms the student must ' +
    'recognize later — each with a back that identifies it and says why it matters.',
  '',
  'You output strictly valid JSON when asked to. Quoted spans must be verbatim substrings of ' +
    'the input. Do not think out loud, do not explain, do not use code fences: emit the JSON ' +
    'object and nothing else.',
].join('\n');

/**
 * The user prompt for one unit (a page or a section).
 *
 * @param opts.docTitle
 * @param opts.unitLabel
 * @param opts.text        the unit's text, already clamped by the caller
 * @param opts.maxVocab    vocabulary items at most (null = as many as the text needs)
 * @param opts.maxFacts    quoted sentences at most
 * @param opts.maxCards    Q/A cards at most, across all facts — deliberately small: the
 *                         vocabulary carries the bulk of a page, and three sharp questions
 *                         on its most important facts beat ten thin ones
 */
export function studyPrompt({ docTitle, unitLabel, text, maxVocab = null, maxFacts = 6, maxCards = 3, covered = [] }) {
  const alreadyCovered =
    covered.length > 0
      ? [
          '',
          'Already covered by earlier pages of this document — do NOT propose any of these again, ' +
            'and do not write a card that makes the same point in different words. Spend this ' +
            'page on what is new:',
          covered.map((subject) => `- ${subject}`).join('\n'),
        ].join('\n')
      : '';

  return [
    `Document: ${docTitle}`,
    `Unit: ${unitLabel}`,
    '',
    'Read the text below and return ONLY a JSON object with this exact shape:',
    '',
    '{',
    '  "subject": "...",',
    '  "vocabulary": [ { "term": "...", "kind": "person|event|document|term", "definition": "..." } ],',
    '  "facts": [',
    '    { "quote": "...", "cards": [ { "q": "...", "a": "..." } ] }',
    '  ]',
    '}',
    '',
    'Vocabulary guide:',
    VOCAB_GUIDE,
    '',
    CARD_METHOD,
    '',
    'Rules:',
    '- subject: two to five words naming the field this document belongs to, inferred from its title and text ("American political science", "cardiac physiology", "early modern European history"). Everything you select must belong to that subject.',
    vocabRule(maxVocab),
    `- facts: up to ${maxFacts} of the most important claims, findings, causes, consequences or arguments. "quote" must be a verbatim, contiguous span copied exactly from the text, 8-300 characters, ideally one full sentence or clause. Never paraphrase, never join separate sentences.`,
    `- cards: a fact may carry the question cards it supports, following the three principles — one idea per card. There are AT MOST ${maxCards} cards in total for this unit, so choose: put them on the ${maxCards === 1 ? 'single claim' : `${maxCards} claims`} of the page a student most needs to UNDERSTAND — the why, the how, the consequence, the comparison — and leave the other facts with an empty "cards" array (they are still highlighted). Anything with a name — a person, event, document or term — belongs in vocabulary, not in a card. "q" is a specific question that names its subject and ends with a question mark; never yes/no, never a generality. "a" is the explanation: one to three plain sentences, at most about sixty words, stating the why or how directly.`,
    '- Skip headings, page numbers, figure captions, references, and everything that is the book rather than the reading: the publisher or imprint, the copyright line, ISBN, series editors, acknowledgements, permissions.',
    '- Skip anything named only as a passing illustration from outside the subject — a film, a novel, a TV show — unless the passage actually analyses it.',
    '- If the unit has nothing worth studying, return empty arrays.',
    '- No markdown, no commentary, no code fences: the JSON object only.',
    '',
    alreadyCovered,
    '',
    vocabExampleBlock(),
    '',
    exampleBlock(),
    '',
    '---',
    '',
    text,
  ].join('\n');
}
