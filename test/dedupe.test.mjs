import test from 'node:test';
import assert from 'node:assert/strict';

import { createDuplicateIndex, coveredSubjects, containment, cardSignature } from '../src/dedupe.js';
import { normalizeFront, contentTokens, anchorTokens } from '../src/textkey.js';
import { isConcise, countSentences } from '../electron/lib/cardtext.js';
import {
  isPublishingNoise,
  isOffSubject,
  filterVocabulary,
} from '../electron/lib/relevance.js';

/* ---------------- keys and tokens ---------------- */

test('a front key folds the differences that make the same term look new', () => {
  assert.equal(normalizeFront('Super PACs'), normalizeFront('Super PAC'));
  assert.equal(normalizeFront('The Electoral College,'), 'electoral college');
  assert.equal(normalizeFront('Gross Domestic Product (GDP)'), 'gross domestic product');
  assert.notEqual(normalizeFront('PAC'), normalizeFront('Super PAC'), 'a narrower term is not the same term');
});

test('content tokens drop filler and keep the numbers that pin a claim down', () => {
  const tokens = contentTokens('By 2055, Asian Americans are projected to be the largest immigrant group.');
  assert.ok(tokens.has('2055'));
  assert.ok(tokens.has('asian') && tokens.has('american') && tokens.has('immigrant'));
  assert.ok(!tokens.has('the') && !tokens.has('are') && !tokens.has('be'));
  assert.ok(anchorTokens('By 2055, Asian Americans lead').has('2055'), 'a year is always an anchor');
  assert.ok(!anchorTokens('the big red cat').has('cat'), 'a short common word is not an anchor');
});

test('containment measures the smaller set inside the larger', () => {
  assert.equal(containment(new Set(['a', 'b']), new Set(['a', 'b', 'c', 'd'])), 1);
  assert.equal(containment(new Set(['a', 'x']), new Set(['a', 'b', 'c', 'd'])), 0.5);
  assert.equal(containment(new Set(), new Set(['a'])), 0);
});

/* ---------------- the two failures this exists for ---------------- */

test('“Super PACs” does not become a second card for “Super PAC”', () => {
  const index = createDuplicateIndex([
    { id: 'c1', front: 'Super PAC', back: 'A political committee that may raise unlimited sums but cannot coordinate with a campaign.' },
  ]);
  const hit = index.find({ front: 'Super PACs', back: 'Committees that spend without limit, independently of campaigns.' });
  assert.equal(hit?.reason, 'same-term');
  assert.equal(hit.card.id, 'c1');
});

test('four differently-worded cards about one projection collapse to the first', () => {
  const index = createDuplicateIndex([
    {
      id: 'c1',
      front: 'Why is the immigrant share of the population projected to shift by 2055?',
      back: 'Asian Americans are projected to become the largest immigrant group in the United States by 2055, overtaking Hispanic immigrants.',
    },
  ]);

  const repeats = [
    {
      front: 'Which group is projected to be the largest immigrant population by 2055?',
      back: 'Asian Americans, overtaking Hispanic immigrants in the United States.',
    },
    {
      front: 'What does the projection for 2055 say about Asian American immigration?',
      back: 'That Asian Americans will make up the largest share of immigrants in the United States.',
    },
    {
      front: 'How is the composition of the immigrant population expected to change by 2055?',
      back: 'Asian Americans are projected to be the largest immigrant group, passing Hispanic immigrants.',
    },
  ];
  for (const repeat of repeats) {
    const hit = index.find(repeat);
    assert.equal(hit?.reason, 'same-topic', `should be caught: ${repeat.front}`);
    assert.ok(hit.shared.includes('2055') || hit.shared.includes('immigrant'), 'caught by a real anchor');
  }
});

test('two genuinely different cards about the same event are both kept', () => {
  const index = createDuplicateIndex([
    {
      id: 'c1',
      front: 'Why did Cleveland lose the 1888 election despite winning the popular vote?',
      back: 'Harrison carried the swing states of the day, New York and Indiana, and so won the Electoral College.',
    },
  ]);
  assert.equal(
    index.find({
      front: 'What does the Cleveland–Trump parallel suggest about a defeated president’s coalition?',
      back: 'That losing office does not dissolve it: the base can persist and return when the successor falters.',
    }),
    null
  );
  assert.equal(
    index.find({ front: 'Electoral College', back: 'The body that formally elects the president, allocating votes by state.' }),
    null,
    'a term card is not a duplicate of a question card that mentions it'
  );
});

test('the index only scores cards that share an anchor, and grows as cards are added', () => {
  const index = createDuplicateIndex([{ id: 'c1', front: 'Filibuster', back: 'A Senate delaying tactic.' }]);
  assert.equal(index.size, 1);
  assert.equal(index.find({ front: 'Cloture', back: 'The Senate vote that ends debate.' }), null);

  index.add({ id: 'c2', front: 'Cloture', back: 'The Senate vote that ends debate.' });
  assert.equal(index.size, 2);
  assert.equal(index.find({ front: 'cloture', back: 'A vote to close debate in the Senate.' })?.reason, 'same-term');
});

test('an empty card cannot poison the index', () => {
  const index = createDuplicateIndex([{ front: '', back: '' }, null, undefined].filter(Boolean));
  assert.equal(index.size, 0);
  assert.equal(index.find({ front: 'Anything', back: 'at all' }), null);
});

test('coveredSubjects sends the model a short, deduplicated, recent list', () => {
  const cards = [
    { front: 'Super PAC' },
    { front: 'Super PACs' },
    { front: 'Electoral College' },
    { front: 'A very long question that would eat the prompt budget if it were ever included in this list at all' },
    { front: 'Filibuster' },
  ];
  const covered = coveredSubjects(cards, { limit: 3 });
  assert.ok(!covered.some((front) => front.length > 60), 'long fronts are left out');
  assert.equal(new Set(covered.map(normalizeFront)).size, covered.length, 'no repeats');
  assert.ok(covered.includes('Filibuster'), 'the most recent pages are the ones that matter');
  assert.deepEqual(coveredSubjects([]), []);
});

/* ---------------- relevance ---------------- */

test('the publisher, the copyright line and the front matter are never vocabulary', () => {
  assert.ok(isPublishingNoise('Sage'));
  assert.ok(isPublishingNoise('SAGE Publications'));
  assert.ok(isPublishingNoise('Routledge'));
  assert.ok(isPublishingNoise('Oxford University Press'));
  assert.ok(isPublishingNoise('University of Chicago Press'));
  assert.ok(isPublishingNoise('Thousand Oaks'));
  assert.ok(isPublishingNoise('ISBN'));
  assert.ok(isPublishingNoise('Acknowledgments'));
  assert.ok(isPublishingNoise('Further reading'));
  assert.ok(isPublishingNoise('© 2019 SAGE Publications, Inc.'));
  assert.ok(isPublishingNoise('Pearson', 'The publisher of this textbook.'), 'caught by the definition too');

  assert.ok(!isPublishingNoise('Electoral College'), 'a real term survives');
  assert.ok(!isPublishingNoise('Sage Institute for Policy', 'A think tank studied in this chapter.'), 'a longer name is not the imprint');
});

test('a film named in passing is dropped from a politics chapter but kept in a film one', () => {
  const item = { definition: 'A 2015 film about the subprime mortgage crisis, mentioned as an illustration.' };
  assert.ok(isOffSubject({ ...item, subject: 'American political science' }));
  assert.ok(!isOffSubject({ ...item, subject: 'film studies' }), 'the subject makes it relevant');
  assert.ok(!isOffSubject({ ...item, subject: '' }), 'with no subject stated, nothing is dropped on this rule');
  assert.ok(
    !isOffSubject({ definition: 'A political action committee that may raise unlimited sums.', subject: 'American political science' })
  );
});

test('filterVocabulary keeps the reading and reports what it dropped and why', () => {
  const { kept, dropped } = filterVocabulary(
    [
      { term: 'Super PAC', definition: 'A committee that may raise unlimited sums independently of a campaign.' },
      { term: 'Sage', definition: 'The publisher of this textbook.' },
      { term: 'The Big Short', definition: 'A 2015 film about the subprime mortgage crisis, used here as an illustration.' },
      { term: 'Citizens United', definition: 'The 2010 Supreme Court ruling that struck down limits on independent political spending.' },
    ],
    { subject: 'American political science' }
  );
  assert.deepEqual(kept.map((item) => item.term), ['Super PAC', 'Citizens United']);
  assert.deepEqual(dropped, [
    { term: 'Sage', reason: 'publishing' },
    { term: 'The Big Short', reason: 'off-subject' },
  ]);
});

test('cardSignature exposes the three things the index compares on', () => {
  const signature = cardSignature({ front: 'Super PACs', back: 'Unlimited independent spending since 2010.' });
  assert.equal(signature.key, 'super pac');
  assert.ok(signature.tokens.has('spending'));
  assert.ok(signature.anchors.has('2010'));
});

/* ------------------------------------------------------------------ */
/* A card back is read in seconds: the length backstop                 */
/* ------------------------------------------------------------------ */

test('a back of a sentence or two passes, however dense', () => {
  assert.ok(
    isConcise(
      'Two levels of government share power, each with a sphere of its own — formally, authority ' +
        'is divided between a national government and regional units, neither able to abolish the ' +
        "other's. In the US that division dates from 1787."
    )
  );
  assert.ok(isConcise('King of England (r. 1199–1216), forced by his barons to seal Magna Carta in 1215.'));
  assert.ok(isConcise(''), 'an empty back is not the length check’s problem');
});

test('an abbreviation is not a sentence end', () => {
  assert.equal(countSentences('King of England (r. 1199–1216), who sealed Magna Carta.'), 1);
  assert.equal(countSentences('Adenine pairs with thymine, cf. guanine with cytosine.'), 1);
  assert.equal(countSentences('A rule of pairing. It explains replication.'), 2);
});

test('a back that rambles is caught, by length or by sentence count', () => {
  assert.ok(
    !isConcise(
      'A system in which power is divided. It has many features. Scholars have debated it for a ' +
        'long time. There are several schools of thought on the question.'
    ),
    'four sentences is a ramble whatever they say'
  );
  assert.ok(!isConcise(Array.from({ length: 70 }, () => 'word').join(' ')), 'sixty-odd words is over the ceiling');
});
