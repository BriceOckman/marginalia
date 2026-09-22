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
 * document, a definition for a term), then one line on why it matters — the
 * principle it established, the movement it stands for, the consequence it set
 * in motion — anchored with the dates and events that make it recognizable.
 * The front is always the name as printed, so it can be
 * anchored, underlined wherever it recurs, and searched.
 */

export const VOCAB_KINDS = ['person', 'event', 'document', 'term'];

export const VOCAB_GUIDE = [
  'Vocabulary is everything with a name that the student will be expected to recognize later. ' +
    'Four kinds, and every item is tagged with one:',
  '',
  '- "person": a named individual, or a named group acting as one (a party, a court, a dynasty). ' +
    'Back: who they were — role, place, era, the movement or principles they stand for — and the ' +
    'one or two consequential things they did. Define the PERSON, not the passage\'s numbers ' +
    'about them: a back that only recycles one statistic from the text has failed.',
  '- "event": a dated happening — a battle, treaty signing, election, discovery, ruling, law ' +
    'passed. Back: the date first (as precise as the text gives it), then what happened and what ' +
    'it changed or settled — the consequence, not just the occurrence.',
  '- "document": a named text — a treaty, act, charter, constitution, paper, letter, speech, ' +
    'ruling. Back: who issued it and when, what it established, and the principle or doctrine ' +
    'it is remembered for.',
  '- "term": a technical term, named concept, doctrine, principle, or piece of jargon. Back: the ' +
    'plain-language gist, then the precise statement of it, then the one association or ' +
    'consequence that makes it stick.',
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
    'leans on. The back is SHORT and still makes sense months later with no ' +
    'text at hand, and never restates the front.',
  '',
  'The back DEFINES the item; it never summarizes the passage. A bad back recycles a single ' +
    'fact or statistic from this page — "defeated Clinton in 2016, winning white voters by 10 ' +
    'points while Clinton won women overall by 13" says nothing about who Trump is. A good back ' +
    'gives the identity and why it matters: role, era and principles for a person; what ' +
    'happened and what it changed for an event; what it established and the doctrine it set ' +
    'down for a document; the gist and the precise statement for a term — anchored with the ' +
    'dates and events that make it recognizable ("45th and 47th US president, 2017–2021 and ' +
    '2025–, populist-nationalist standard-bearer of the modern GOP, impeached twice and indicted ' +
    'after losing in 2020 — the only president to return to office after a lost re-election"). ' +
    'If a back is only true of this passage — a poll number, a quoted line, one page\'s framing — ' +
    'rewrite it to say what the thing IS.',
  '',
  'The shape of a back, always: ONE sentence that says plainly what it is — the everyday gist ' +
    'first, in words someone outside the field would follow, then the precise statement of it in ' +
    'the same breath. Then AT MOST one more sentence, and only when there is a fact worth ' +
    'carrying: a date, a mechanism, what it contrasts with, who is associated with it. Never a ' +
    'third sentence. Forty-five words is the ceiling, and most items need half of that. No ' +
    'preamble ("This refers to…"), no hedging, no restating the question.',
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
          'The charter the rebel barons forced on King John at Runnymede in June 1215: it bound ' +
          'the crown to the law and promised judgment by one\'s peers — the germ of due process, ' +
          'annulled within weeks and reissued ever since.',
      },
      {
        term: 'King John',
        kind: 'person',
        definition:
          'King of England (r. 1199–1216): lost Normandy, quarreled with barons and pope, and was ' +
          'forced to seal Magna Carta in 1215 — the archetypal overreaching monarch of English ' +
          'constitutional myth.',
      },
      {
        term: 'Robert Fitzwalter',
        kind: 'person',
        definition:
          'English baron who led the 1215 revolt: his occupation of London forced King John to the ' +
          'negotiating table at Runnymede, where he sealed Magna Carta.',
      },
      {
        term: 'due process',
        kind: 'term',
        definition:
          'The state has to follow the rules before it can punish you — no imprisonment or penalty except ' +
          'by lawful procedure and judgment. Later jurists traced it to Magna Carta.',
      },
      {
        term: 'First Barons\' War',
        kind: 'event',
        definition:
          '1215–1217. The civil war between John and the rebel barons, fought once the pope annulled the ' +
          'charter.',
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
          'Two strands twisted around each other like a spiral staircase — the structure of DNA, the ' +
          'strands held together by paired bases. Watson and Crick proposed it in 1953.',
      },
      {
        term: 'Rosalind Franklin',
        kind: 'person',
        definition:
          'X-ray crystallographer at King\'s College London whose DNA images, Photograph 51 above all, ' +
          'were the decisive evidence for the double helix.',
      },
      {
        term: 'Photograph 51',
        kind: 'document',
        definition:
          'Franklin\'s 1952 X-ray image of DNA: the X-shaped pattern in it is what showed the molecule is ' +
          'a helix.',
      },
      {
        term: 'complementary base pairing',
        kind: 'term',
        definition:
          'Each base has exactly one partner — adenine with thymine, guanine with cytosine — so one strand ' +
          'dictates the other.',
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
