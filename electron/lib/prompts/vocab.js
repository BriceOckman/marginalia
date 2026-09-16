/**
 * What counts as "vocabulary" for auto-study, and how its flashcards are
 * written.
 *
 * A vocabulary item is anything with a name that the reading expects you to
 * recognize later — not only technical terms. Four kinds:
 *
 *   person    — a named individual (or a named group treated as an actor)
 *   event     — a dated happening: a battle, treaty, election, discovery, law
 *   document  — a named text: a treaty, act, charter, paper, letter, speech
 *   term      — a technical term, named concept, doctrine, or piece of jargon
 *
 * Every item becomes a green highlight at its first mention and one flashcard:
 * the name on the front, and on the back an identifying line first (a date
 * for an event, a role and era for a person, an author and year for a
 * document, a definition for a term), then one line on why it matters in
 * this reading. The front is always the name as printed, so it can be
 * anchored, underlined wherever it recurs, and searched.
 */

export const VOCAB_KINDS = ['person', 'event', 'document', 'term'];

export const VOCAB_GUIDE = [
  'Vocabulary is everything with a name that the student will be expected to recognize later. ' +
    'Four kinds, and every item is tagged with one:',
  '',
  '- "person": a named individual, or a named group acting as one (a party, a court, a dynasty). ' +
    'Back: who they were — role, place, era — then why they matter in this text.',
  '- "event": a dated happening — a battle, treaty signing, election, discovery, ruling, law ' +
    'passed. Back: the date first (as precise as the text gives it), then what happened and ' +
    'why it mattered.',
  '- "document": a named text — a treaty, act, charter, constitution, paper, letter, speech, ' +
    'ruling. Back: who issued or wrote it and when, then what it established or argued.',
  '- "term": a technical term, named concept, doctrine, principle, or piece of jargon. Back: a ' +
    'plain definition, then how this text uses it if that adds anything.',
  '',
  'Relevance: an item must belong to the SUBJECT of the reading — what the course would test. ' +
    'Never the book\'s apparatus: the publisher or imprint (Sage, Routledge, Oxford University ' +
    'Press), the copyright line, ISBN, series editors, acknowledgements, permissions, running ' +
    'heads, or a heading like "Contents" or "Further reading". Never a work named only to ' +
    'illustrate a point — a film, novel or TV show mentioned in passing (in a political science ' +
    'chapter, "The Big Short" is an aside, not a key term) — unless the passage actually ' +
    'analyses that work. A proper noun is only an item when the reading treats it as part of ' +
    'its own subject matter.',
  '',
  'Rules: the "term" field is copied character-for-character from the text as it first appears ' +
    '(same casing, singular/plural, no added words) so it can be located. Prefer the fullest ' +
    'form the text uses ("Treaty of Westphalia" over "the treaty"). A date on its own is never ' +
    'an item — the event is, and the date goes on the back. Do not list a person, event or ' +
    'document that is merely mentioned in passing; list the ones the passage is about or ' +
    'leans on. The back is 1-3 plain sentences that would still make sense months later with ' +
    'no text at hand, and never restates the front.',
].join('\n');

/**
 * Worked examples, one passage each for a humanities and a science page, so
 * the model sees all four kinds and the shape of a good back.
 */
export const VOCAB_EXAMPLES = [
  {
    text:
      'In June 1215, at Runnymede, King John of England set his seal to Magna Carta after the ' +
      'rebel barons, led by Robert Fitzwalter, had occupied London. The charter\'s most enduring ' +
      'clause promised that no free man would be imprisoned except by the lawful judgment of his ' +
      'peers or the law of the land — the germ of what later jurists called due process. Pope ' +
      'Innocent III annulled the charter within ten weeks, and the First Barons\' War followed.',
    items: [
      {
        term: 'Magna Carta',
        kind: 'document',
        definition:
          'The charter King John sealed at Runnymede in June 1215 under pressure from rebel barons. ' +
          'It bound the king to the law and promised judgment by one\'s peers, the root of due process.',
      },
      {
        term: 'King John',
        kind: 'person',
        definition:
          'King of England (r. 1199–1216), whose conflict with his barons forced him to seal Magna Carta ' +
          'in 1215; he had it annulled by the pope within weeks.',
      },
      {
        term: 'Robert Fitzwalter',
        kind: 'person',
        definition:
          'Leader of the rebel barons who occupied London in 1215 and forced King John to negotiate ' +
          'Magna Carta.',
      },
      {
        term: 'due process',
        kind: 'term',
        definition:
          'The principle that the state may punish or imprison someone only by lawful procedure and ' +
          'judgment. Later jurists traced it to Magna Carta\'s "lawful judgment of his peers" clause.',
      },
      {
        term: 'First Barons\' War',
        kind: 'event',
        definition:
          '1215–1217. The civil war between King John and the rebel barons that broke out after the ' +
          'pope annulled Magna Carta.',
      },
    ],
  },
  {
    text:
      'In 1953 James Watson and Francis Crick proposed the double helix, drawing on X-ray ' +
      'diffraction images taken by Rosalind Franklin, notably Photograph 51. The model explained ' +
      'complementary base pairing — adenine with thymine, guanine with cytosine — and so suggested ' +
      'how DNA could copy itself.',
    items: [
      {
        term: 'double helix',
        kind: 'term',
        definition:
          'The structure of DNA: two strands wound around each other, held together by paired bases. ' +
          'Proposed by Watson and Crick in 1953; the pairing explains how DNA copies itself.',
      },
      {
        term: 'Rosalind Franklin',
        kind: 'person',
        definition:
          'X-ray crystallographer at King\'s College London whose diffraction images of DNA, ' +
          'especially Photograph 51, were decisive evidence for the double helix.',
      },
      {
        term: 'Photograph 51',
        kind: 'document',
        definition:
          'Rosalind Franklin\'s 1952 X-ray diffraction image of DNA, whose X-shaped pattern revealed the ' +
          'helical structure Watson and Crick built their 1953 model on.',
      },
      {
        term: 'complementary base pairing',
        kind: 'term',
        definition:
          'The rule that adenine pairs with thymine and guanine with cytosine across the two DNA strands, ' +
          'so each strand specifies the other.',
      },
    ],
  },
];

/** The examples as they appear in the prompt. */
export function vocabExampleBlock() {
  return VOCAB_EXAMPLES.map((example, n) => {
    const lines = example.items.map((item) => `- [${item.kind}] ${item.term} — ${item.definition}`).join('\n');
    return `Vocabulary example ${n + 1} text:\n${example.text}\n\nVocabulary from that text:\n${lines}`;
  }).join('\n\n');
}

/** The vocabulary rule for the JSON prompt. No cap unless one is given. */
export function vocabRule(maxVocab = null) {
  const howMany =
    maxVocab == null
      ? 'as many items as THIS text needs — every person, event, document and term the student ' +
        'would be expected to recognize later, none merely mentioned in passing'
      : `up to ${maxVocab} items from THIS text`;
  return (
    `- vocabulary: ${howMany}, each with "kind" set to one of ` +
    `${VOCAB_KINDS.map((kind) => `"${kind}"`).join(', ')}. See the vocabulary guide above for what each ` +
    'kind is and what its "definition" must contain.'
  );
}

/** Coerce a model-written kind to one of ours. */
export function normalizeVocabKind(kind) {
  const value = String(kind ?? '')
    .toLowerCase()
    .trim();
  if (VOCAB_KINDS.includes(value)) return value;
  if (/people|name|individual|figure|author|group/.test(value)) return 'person';
  if (/date|battle|war|treaty signing|happening|occurrence/.test(value)) return 'event';
  if (/text|treaty|act|charter|paper|book|work|law|speech|letter/.test(value)) return 'document';
  return 'term';
}
