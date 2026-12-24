import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeFront,
  groupExact,
  needsModelMerge,
  mergeLocally,
  planConsolidation,
  applyModelGroups,
  assembleDeck,
  consolidate,
  batch,
} from '../src/consolidate.js';
import { planFolderQuiz, describeFolderPlan } from '../src/folderquiz.js';
import { isSelfReferential, selfReferentialMatch, cleanCardBack, isSubstantive } from '../electron/lib/cardtext.js';
import { parseGroupsJson, parseMergedCard } from '../electron/lib/groupjson.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readFolderNotes, writeFolderNotes, notesPath, createFolder } from '../electron/lib/folders.js';

/* ------------------------------------------------------------------ */
/* Card backs must teach the subject, not describe the source          */
/* ------------------------------------------------------------------ */

test('backs that describe the reading are caught', () => {
  const bad = [
    'In this reading, the social contract is presented as an agreement.',
    'The text defines anarchy as lawlessness.',
    'According to the author, government provides order.',
    'As used in this passage, it means a governing body.',
    'The passage states that Hobbes wrote Leviathan.',
    'Per the document, sovereignty is supreme authority.',
  ];
  for (const back of bad) {
    assert.ok(isSelfReferential(back), `should have been flagged: ${back}`);
    assert.ok(selfReferentialMatch(back), 'the offending phrase is reported for the retry');
  }
});

test('backs that teach the concept are accepted', () => {
  const good = [
    'An agreement in which people accept a governing authority in exchange for protection of their rights. Hobbes, Locke and Rousseau each gave different accounts of what it requires.',
    'Lawlessness arising from the absence of an effective governing authority. Hobbes argued it would make life "solitary, poor, nasty, brutish, and short".',
    'The supreme authority to govern within a territory, held by a state and recognised by other states since the Peace of Westphalia in 1648.',
  ];
  for (const back of good) {
    assert.equal(isSelfReferential(back), false, `should have passed: ${back.slice(0, 50)}`);
    assert.equal(selfReferentialMatch(back), null);
  }
});

test('a back must say more than the front does', () => {
  assert.equal(isSubstantive('Government.', 'government'), false);
  assert.equal(isSubstantive('A type of government', 'government'), false);
  assert.equal(
    isSubstantive(
      'The institutions that make and enforce law in a territory, funded by taxation and legitimated by elections or by force.',
      'government'
    ),
    true
  );
});

test('scaffolding around an answer is stripped', () => {
  assert.equal(cleanCardBack('  Answer: A governing body.  '), 'A governing body.');
  assert.equal(cleanCardBack('"A governing body."'), 'A governing body.');
  assert.equal(cleanCardBack('Definition — sovereignty is supreme power.'), 'sovereignty is supreme power.');
});

/* ------------------------------------------------------------------ */
/* Local overlap detection                                             */
/* ------------------------------------------------------------------ */

test('fronts are normalized past case, articles, plurals and glosses', () => {
  assert.equal(normalizeFront('The Social Contract'), 'social contract');
  assert.equal(normalizeFront('social contracts'), 'social contract');
  assert.equal(normalizeFront('  SOCIAL   CONTRACT!  '), 'social contract');
  assert.equal(normalizeFront('Gross Domestic Product (GDP)'), 'gross domestic product');
  assert.equal(normalizeFront('a policy'), 'policy');
  assert.equal(normalizeFront('analyses'), 'analysis', 'academic plurals matter here');
  assert.equal(normalizeFront('Theses'), 'thesis');
  assert.equal(normalizeFront('criteria'), 'criterion');
  assert.equal(normalizeFront('processes'), 'process');
});

test('normalization does not collapse genuinely different terms', () => {
  assert.notEqual(normalizeFront('civil liberties'), normalizeFront('civil rights'));
  assert.notEqual(normalizeFront('federalism'), normalizeFront('federal government'));
});

const card = (id, front, back, readingId = 'r1') => ({
  id,
  front,
  back,
  readingId,
  readingName: readingId === 'r1' ? 'Chapter 1' : 'Chapter 2',
});

test('cards with the same normalized front are grouped', () => {
  const { groups, singles } = groupExact([
    card('a', 'social contract', 'An agreement to be governed.'),
    card('b', 'The Social Contracts', 'An agreement to be governed.', 'r2'),
    card('c', 'federalism', 'Power divided between levels of government.'),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].cards.length, 2);
  assert.equal(singles.length, 1);
  assert.equal(singles[0].front, 'federalism');
});

test('identical backs merge locally, differing backs need the model', () => {
  const same = { key: 'k', cards: [card('a', 'x', 'Same text.'), card('b', 'x', 'Same text.', 'r2')] };
  assert.equal(needsModelMerge(same), false);

  const contained = {
    key: 'k',
    cards: [card('a', 'x', 'A short definition.'), card('b', 'x', 'A short definition. Plus more detail.', 'r2')],
  };
  assert.equal(needsModelMerge(contained), false, 'a longer back that contains the other loses nothing');

  const different = {
    key: 'k',
    cards: [card('a', 'x', 'Defined one way entirely.'), card('b', 'x', 'A completely separate explanation here.', 'r2')],
  };
  assert.equal(needsModelMerge(different), true);
});

test('a local merge keeps the shortest front and the fullest back', () => {
  const merged = mergeLocally({
    key: 'k',
    cards: [
      card('a', 'The Social Contract Theory', 'Short.'),
      card('b', 'social contract', 'A much longer and more complete explanation of the idea.', 'r2'),
    ],
  });
  assert.equal(merged.front, 'social contract');
  assert.match(merged.back, /much longer/);
  assert.equal(merged.mergedFrom.length, 2);
  assert.equal(merged.method, 'local');
});

test('planning reports the work before any model call', () => {
  const plan = planConsolidation(
    [
      card('a', 'social contract', 'Same.'),
      card('b', 'Social Contracts', 'Same.', 'r2'),
      card('c', 'anarchy', 'One account.'),
      card('d', 'Anarchy', 'A different account entirely, with other substance.', 'r2'),
      card('e', 'federalism', 'Power divided.'),
    ],
    { batchSize: 60 }
  );

  assert.equal(plan.localMerges.length, 1, 'identical backs: free');
  assert.equal(plan.modelMerges.length, 1, 'differing backs: one rewrite');
  assert.equal(plan.candidates.length, 1, 'only the unpaired card is worth asking about');
  assert.equal(plan.estimate.mergeCalls, 1);
  assert.equal(plan.estimate.groupingBatches, 1);
});

test('only the undecided cards are sent for grouping', () => {
  const many = Array.from({ length: 130 }, (_, i) => card(`c${i}`, `term ${i}`, `back ${i}`));
  const plan = planConsolidation(many, { batchSize: 60 });
  assert.equal(plan.estimate.groupingBatches, 3, '130 unpaired cards in batches of 60');
  assert.equal(plan.estimate.mergeCalls, 0);
});

test('batching splits evenly and loses nothing', () => {
  const items = Array.from({ length: 7 }, (_, i) => i);
  assert.deepEqual(batch(items, 3), [[0, 1, 2], [3, 4, 5], [6]]);
  assert.deepEqual(batch([], 3), []);
});

test('model-proposed groups ignore unknown ids and never double-claim a card', () => {
  const candidates = [card('a', 'A', '1'), card('b', 'B', '2'), card('c', 'C', '3')];
  const { groups, leftovers } = applyModelGroups(candidates, [
    ['a', 'b'],
    ['b', 'c'], // b is already claimed
    ['a', 'nonexistent'],
    ['zzz'],
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].cards.map((item) => item.id), ['a', 'b']);
  assert.deepEqual(leftovers.map((item) => item.id), ['c']);
});

test('the deck is assembled alphabetically with provenance on every card', () => {
  const deck = assembleDeck({
    merged: [{ front: 'zeta', back: 'z', mergedFrom: [{ id: 'a' }, { id: 'b' }], method: 'local' }],
    singles: [card('c', 'alpha', 'a')],
  });
  assert.deepEqual(deck.map((item) => item.front), ['alpha', 'zeta']);
  assert.equal(deck[0].method, 'kept');
  assert.equal(deck[0].mergedFrom.length, 1);
});

/* ------------------------------------------------------------------ */
/* The whole consolidation flow                                        */
/* ------------------------------------------------------------------ */

test('consolidation is non-destructive and merges what it should', async () => {
  const cards = [
    card('a', 'social contract', 'An agreement to be governed.'),
    card('b', 'The Social Contract', 'An agreement to be governed.', 'r2'),
    card('c', 'anarchy', 'Lawlessness.'),
    card('d', 'Anarchy', 'A state with no effective authority at all, quite differently put.', 'r2'),
    card('e', 'federalism', 'Power divided between levels.'),
    card('f', 'divided government', 'One party holds the legislature, another the executive.', 'r2'),
  ];
  const input = JSON.parse(JSON.stringify(cards));

  const groupCalls = [];
  const mergeCalls = [];
  const result = await consolidate({
    cards,
    subject: 'POLS 206',
    callGroup: async (payload) => {
      groupCalls.push(payload.terms.map((term) => term.id));
      return { groups: [], model: 'fake/model' }; // no semantic duplicates found
    },
    callMerge: async (payload) => {
      mergeCalls.push(payload.cards.map((item) => item.id));
      return { front: 'anarchy', back: 'Merged explanation of anarchy.', model: 'fake/model' };
    },
  });

  assert.deepEqual(cards, input, 'the input cards are never mutated');
  assert.equal(mergeCalls.length, 1, 'only the group with differing backs was rewritten');
  assert.deepEqual(groupCalls[0].sort(), ['e', 'f'], 'only unpaired cards were compared');

  assert.equal(result.stats.input, 6);
  assert.equal(result.stats.output, 4, '6 cards, two pairs merged');
  assert.equal(result.stats.groups, 2);
  assert.equal(result.stats.absorbed, 2);
  assert.equal(result.stats.localMerges, 1);
  assert.equal(result.stats.modelMerges, 1);

  const merged = result.cards.filter((item) => item.mergedFrom.length > 1);
  assert.equal(merged.length, 2);
  for (const item of merged) {
    assert.ok(item.mergedFrom.every((source) => source.readingId && source.front));
  }
});

test('semantic groups found by the model are merged too', async () => {
  const cards = [
    card('a', 'GDP', 'The total value of goods and services produced.'),
    card('b', 'gross domestic product', 'A measure of national output, counted yearly.', 'r2'),
  ];
  // Normalization already strips the "(GDP)" gloss, but bare "GDP" versus the
  // expansion is exactly the case only the model can pair.
  const result = await consolidate({
    cards,
    callGroup: async () => ({ groups: [['a', 'b']], model: 'fake/model' }),
    callMerge: async () => ({ front: 'GDP', back: 'The total value of output produced in a country in a year.', model: 'fake/model' }),
  });
  assert.equal(result.stats.output, 1);
  assert.equal(result.cards[0].mergedFrom.length, 2);
});

test('a failed merge still combines the cards rather than losing them', async () => {
  const cards = [
    card('a', 'anarchy', 'One account.'),
    card('b', 'Anarchy', 'A wholly different account with separate substance.', 'r2'),
  ];
  const result = await consolidate({
    cards,
    callGroup: async () => ({ groups: [] }),
    callMerge: async () => {
      throw new Error('model unavailable');
    },
  });
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].mergedFrom.length, 2);
  assert.equal(result.cards[0].method, 'local', 'fell back to the local merge');
});

test('consolidation works with no model at all', async () => {
  const result = await consolidate({
    cards: [card('a', 'x', 'Same.'), card('b', 'X', 'Same.', 'r2'), card('c', 'y', 'Other.')],
  });
  assert.equal(result.stats.output, 2);
  assert.equal(result.model, null);
});

/* ------------------------------------------------------------------ */
/* Folder quiz coverage                                               */
/* ------------------------------------------------------------------ */

const reading = (id, name, noteCounts) => ({
  id,
  name,
  units: noteCounts.map((noteCount, index) => ({
    key: `page:${index + 1}`,
    label: `p. ${index + 1}`,
    noteCount,
  })),
});

test('by default every selected reading gets at least one question', () => {
  const readings = [reading('r1', 'One', [4, 4, 4]), reading('r2', 'Two', [2]), reading('r3', 'Three', [9, 1])];
  for (const requested of [0, 1, 3, 8, 20, 400]) {
    const plan = planFolderQuiz(readings, requested);
    assert.equal(plan.readings.length, 3, `all readings present at requested=${requested}`);
    for (const item of plan.readings) {
      assert.ok(item.count >= 1, `${item.name} got ${item.count}`);
      assert.ok(item.units.length >= 1);
    }
    assert.equal(
      plan.readings.reduce((sum, item) => sum + item.count, 0),
      plan.total
    );
  }
});

test('a 10-question quiz over 4 long readings is possible by default', () => {
  const readings = [
    reading('r1', 'One', Array(20).fill(2)),
    reading('r2', 'Two', Array(20).fill(2)),
    reading('r3', 'Three', Array(20).fill(2)),
    reading('r4', 'Four', Array(20).fill(2)),
  ];
  const plan = planFolderQuiz(readings, 10);
  assert.equal(plan.minimum, 4, 'floor is one per reading, not one per page');
  assert.equal(plan.total, 10);
  assert.equal(plan.clamped, null);
});

test('full coverage puts the floor back at one question per unit', () => {
  const readings = [reading('r1', 'One', [1, 1, 1]), reading('r2', 'Two', [1, 1])];
  const loose = planFolderQuiz(readings, 2);
  assert.equal(loose.total, 2);

  const strict = planFolderQuiz(readings, 2, { fullCoverage: true });
  assert.equal(strict.minimum, 5);
  assert.equal(strict.total, 5);
  assert.equal(strict.clamped, 'raised');
  for (const item of strict.readings) {
    assert.equal(item.units.length, item.unitCount, 'every unit is included');
    for (const unit of item.units) assert.ok(unit.count >= 1);
  }
  assert.match(describeFolderPlan(strict), /every one of the 5 annotated parts/);
});

test('asking for more than the notes support is lowered', () => {
  const plan = planFolderQuiz([reading('r1', 'One', [1]), reading('r2', 'Two', [2])], 99);
  assert.equal(plan.capacity, 3);
  assert.equal(plan.total, 3);
  assert.equal(plan.clamped, 'lowered');
  assert.match(describeFolderPlan(plan), /Lowered to 3/);
});

test('readings with no notes are left out, not asked about', () => {
  const plan = planFolderQuiz([reading('r1', 'One', [3]), reading('r2', 'Empty', [0, 0])], 4);
  assert.equal(plan.readings.length, 1);
  assert.equal(plan.readings[0].name, 'One');
});

test('an empty selection is explained rather than crashing', () => {
  const plan = planFolderQuiz([], 10);
  assert.equal(plan.total, 0);
  assert.match(describeFolderPlan(plan), /notes yet/i);
});

test('the note-richest reading receives the extra questions', () => {
  const plan = planFolderQuiz([reading('r1', 'Thin', [1]), reading('r2', 'Thick', [10, 10])], 8);
  const byName = Object.fromEntries(plan.readings.map((item) => [item.name, item.count]));
  assert.equal(plan.total, 8);
  assert.equal(byName.Thin, 1);
  assert.equal(byName.Thick, 7);
});

/* ------------------------------------------------------------------ */
/* Grouping and merge replies                                          */
/* ------------------------------------------------------------------ */

test('group replies parse from several shapes, and nothing found is not an error', () => {
  assert.deepEqual(parseGroupsJson('{"groups":[["a","b"],["c","d","e"]]}'), [['a', 'b'], ['c', 'd', 'e']]);
  assert.deepEqual(parseGroupsJson('```json\n{"groups":[["a","b"]]}\n```'), [['a', 'b']]);
  assert.deepEqual(parseGroupsJson('<think>hmm</think>{"groups":[]}'), []);
  assert.deepEqual(parseGroupsJson('[["a","b"]]'), [['a', 'b']]);
  assert.deepEqual(parseGroupsJson('{"groups":[{"ids":["a","b"]}]}'), [['a', 'b']]);
  assert.deepEqual(parseGroupsJson('I found no duplicates.'), [], 'unparseable means nothing to merge');
  assert.deepEqual(parseGroupsJson(''), []);
});

test('singleton groups are discarded', () => {
  assert.deepEqual(parseGroupsJson('{"groups":[["only"],["a","b"]]}'), [['a', 'b']]);
});

test('a merged card parses, and missing pieces come back empty for the caller to fill', () => {
  assert.deepEqual(parseMergedCard('{"front":"GDP","back":"Total output."}'), {
    front: 'GDP',
    back: 'Total output.',
  });
  assert.deepEqual(parseMergedCard('{"term":"GDP","definition":"Total output."}'), {
    front: 'GDP',
    back: 'Total output.',
  });
  assert.deepEqual(parseMergedCard('nonsense'), { front: '', back: '' });
});

/* ------------------------------------------------------------------ */
/* The folder's own notes sheet                                        */
/* ------------------------------------------------------------------ */

test("a folder's notes sheet round-trips, and a missing one reads empty", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-folder-notes-'));
  try {
    const folder = createFolder(root, 'Econ 101');
    // Nothing written yet: an empty sheet, not a throw.
    const blank = readFolderNotes(root, folder.id);
    assert.deepEqual(blank, { html: '', quotes: [], marks: {}, updatedAt: null });

    const saved = writeFolderNotes(root, folder.id, {
      html: '<p>Both readings treat scarcity as a starting point.</p>',
      quotes: [{ id: 'nq1', text: 'scarcity', scope: 'page:2', selector: {} }],
      marks: { junk: 1 },
    });
    assert.match(saved.html, /scarcity as a starting point/);
    assert.ok(saved.updatedAt, 'a save is timestamped');

    const read = readFolderNotes(root, folder.id);
    assert.equal(read.html, saved.html);
    assert.equal(read.quotes.length, 1);
    assert.deepEqual(read.marks, { junk: 1 });

    // The sheet lives with the folder, not with any reading.
    assert.ok(fs.existsSync(notesPath(root, folder.id)));
    assert.match(notesPath(root, folder.id), /_folders[/\\]econ-101-[a-z0-9]+[/\\]notes\.json$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("junk in a folder's notes file reads as an empty sheet", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-folder-notes-'));
  try {
    const folder = createFolder(root, 'Bad Notes');
    const file = notesPath(root, folder.id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{not json', 'utf8');
    assert.deepEqual(readFolderNotes(root, folder.id), { html: '', quotes: [], marks: {}, updatedAt: null });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
