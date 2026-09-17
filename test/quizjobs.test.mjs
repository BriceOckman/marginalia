import test from 'node:test';
import assert from 'node:assert/strict';

import { startQuizJob, cancelQuizJob } from '../electron/lib/quizjobs.js';

const note = (id, text) => ({ id, text, note: '', kind: 'your highlight' });

function specFor(keys) {
  const units = keys.map((key, i) => ({
    key,
    label: `p. ${i + 1}`,
    notes: [note(`${key}:a`, `note A on ${key}`), note(`${key}:b`, `note B on ${key}`)],
  }));
  return {
    libraryId: 'lib-1',
    docTitle: 'sample.pdf',
    units,
    allocation: units.map((unit, i) => ({ key: unit.key, label: unit.label, count: i === 0 ? 2 : 1 })),
    requested: 10,
    planned: 4,
    fullCoverage: true,
  };
}

/** Scripted model: honours the requested count, records concurrency. */
function fakeGenerate({ failKeys = new Set(), delay = 0 } = {}) {
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const generate = async ({ unitKey, unitLabel, count }) => {
    calls.push(unitKey);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    inFlight -= 1;
    if (failKeys.has(unitKey)) throw new Error(`model refused ${unitKey}`);
    return {
      model: 'fake/model',
      dropped: 0,
      questions: Array.from({ length: count }, (_, n) => ({
        prompt: `Q${n + 1} on ${unitLabel}?`,
        choices: ['a', 'b', 'c', 'd'],
        answerIndex: 0,
        explanation: 'because',
      })),
    };
  };
  return { generate, calls, stats: () => ({ maxInFlight }) };
}

/** Collects emitted events; resolves when the job is done. */
function collector() {
  const events = [];
  let resolveDone;
  const donePromise = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const emit = (channel, payload) => {
    events.push({ channel, payload });
    if (channel === 'quiz:done') resolveDone(payload);
  };
  return { events, emit, donePromise };
}

test('a job builds the quiz: progress, questions, coverage', async () => {
  const spec = specFor(['page:1', 'page:2', 'page:3']);
  const { generate } = fakeGenerate();
  const { events, emit, donePromise } = collector();

  const jobId = startQuizJob(spec, emit, { generateQuizQuestions: generate });
  assert.match(jobId, /^qj_/);

  const done = await donePromise;
  assert.equal(done.jobId, jobId);
  assert.ok(done.quiz, 'expected a quiz');

  const progress = events.filter((e) => e.channel === 'quiz:progress');
  assert.deepEqual(
    progress.map((e) => e.payload.done),
    [1, 2, 3]
  );
  assert.ok(progress.every((e) => e.payload.total === 3 && e.payload.jobId === jobId));
  // Per-unit progress carries how many questions that unit actually made,
  // so the renderer can show "N of M questions generated". Completion order
  // under concurrency is nondeterministic, so assert the sum: 2 + 1 + 1.
  assert.equal(
    progress.reduce((sum, e) => sum + e.payload.questions, 0),
    4
  );

  const quiz = done.quiz;
  assert.equal(quiz.requested, 10);
  assert.equal(quiz.planned, 4);
  assert.equal(quiz.fullCoverage, true);
  assert.equal(quiz.model, 'fake/model');
  assert.deepEqual(quiz.attempts, []);
  // 2 + 1 + 1 questions across the three units.
  assert.equal(quiz.questions.length, 4);
  assert.ok(quiz.questions.every((q) => Array.isArray(q.sourceIds) && q.sourceIds.length === 2));
  assert.deepEqual(
    quiz.coverage.map((c) => [c.key, c.planned, c.asked]),
    [
      ['page:1', 2, 2],
      ['page:2', 1, 1],
      ['page:3', 1, 1],
    ]
  );
  // Interleaved: consecutive questions come from different units where possible.
  const runs = quiz.questions.filter((q, i) => i > 0 && q.unitKey === quiz.questions[i - 1].unitKey).length;
  assert.ok(runs <= 1, `too many same-unit runs: ${quiz.questions.map((q) => q.unitKey).join(',')}`);
  assert.deepEqual(quiz.missed, []);
});

test('a failed unit is recorded, the rest still build', async () => {
  const spec = specFor(['page:1', 'page:2', 'page:3']);
  const { generate } = fakeGenerate({ failKeys: new Set(['page:2']) });
  const { emit, donePromise } = collector();

  startQuizJob(spec, emit, { generateQuizQuestions: generate });
  const done = await donePromise;
  const quiz = done.quiz;
  assert.ok(quiz, 'the rest of the quiz should still build');
  assert.equal(quiz.questions.length, 3);
  assert.equal(quiz.missed.length, 1);
  assert.equal(quiz.missed[0].key, 'page:2');
  assert.match(quiz.missed[0].reason, /model refused/);
  assert.equal(quiz.coverage.find((c) => c.key === 'page:2').asked, 0);
});

test('every unit failing reports an error, not a quiz', async () => {
  const spec = specFor(['page:1', 'page:2']);
  const { generate } = fakeGenerate({ failKeys: new Set(['page:1', 'page:2']) });
  const { emit, donePromise } = collector();

  startQuizJob(spec, emit, { generateQuizQuestions: generate });
  const done = await donePromise;
  assert.equal(done.quiz, null);
  assert.match(done.error, /could not be generated/i);
});

test('cancel stops scheduling and never emits done', async () => {
  const spec = specFor(['page:1', 'page:2', 'page:3', 'page:4', 'page:5', 'page:6']);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const generate = async () => {
    await gate; // in-flight requests never settle on their own
    return { model: 'm', dropped: 0, questions: [] };
  };
  const { events, emit } = collector();

  const jobId = startQuizJob(spec, emit, { generateQuizQuestions: generate });
  assert.equal(cancelQuizJob(jobId), true);
  release();
  // Let the in-flight wave settle.
  await new Promise((r) => setTimeout(r, 50));

  assert.ok(
    events.every((e) => e.channel !== 'quiz:done'),
    'a cancelled job must not complete'
  );
  assert.equal(cancelQuizJob(jobId), false, 'the finished job is gone');
});

test('at most three units build at once', async () => {
  const spec = specFor(['page:1', 'page:2', 'page:3', 'page:4', 'page:5', 'page:6']);
  const { generate, stats } = fakeGenerate({ delay: 30 });
  const { emit, donePromise } = collector();

  startQuizJob(spec, emit, { generateQuizQuestions: generate });
  const done = await donePromise;
  assert.ok(done.quiz);
  assert.equal(stats().maxInFlight, 3);
});

test('an empty allocation is rejected up front', () => {
  const spec = { ...specFor(['page:1']), allocation: [] };
  assert.throws(() => startQuizJob(spec, () => {}, { generateQuizQuestions: async () => ({}) }), /Nothing to build/);
});

test('a missing model call is rejected up front', () => {
  assert.throws(() => startQuizJob(specFor(['page:1']), () => {}, {}), /needs generateQuizQuestions/);
});

/* ------------------------------------------------------------------ */
/* Folder quiz jobs                                                    */
/* ------------------------------------------------------------------ */

const { startFolderQuizJob: startFolderJob } = await import('../electron/lib/quizjobs.js');

function folderSpec() {
  const reading = (id, name, pages) => ({
    id,
    name,
    units: pages.map((page) => ({
      key: `page:${page}`,
      label: `p. ${page}`,
      notes: [note(`${id}:${page}:a`, `note A on ${name} p.${page}`)],
    })),
    allocation: pages.map((page, i) => ({ key: `page:${page}`, label: `p. ${page}`, count: i === 0 ? 2 : 1 })),
  });
  const readings = [reading('lib-a', 'alpha.pdf', [1, 2]), reading('lib-b', 'beta.pdf', [5])];
  return {
    folderId: 'folder-1',
    folderName: 'Biology',
    readings,
    requested: 10,
    planned: 5,
    fullCoverage: false,
  };
}

/** Collects folder-channel events; resolves when the folder job is done. */
function folderCollector() {
  const events = [];
  let resolveDone;
  const donePromise = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const emit = (channel, payload) => {
    events.push({ channel, payload });
    if (channel === 'folderquiz:done') resolveDone(payload);
  };
  return { events, emit, donePromise };
}

test('a folder job builds the quiz: progress, namespaced questions, per-reading coverage', async () => {
  const spec = folderSpec();
  const { generate } = fakeGenerate();
  const { events, emit, donePromise } = folderCollector();

  const jobId = startFolderJob(spec, emit, { generateQuizQuestions: generate });
  assert.match(jobId, /^fqj_/);

  const done = await donePromise;
  assert.equal(done.jobId, jobId);
  assert.ok(done.quiz, 'expected a quiz');
  assert.match(done.quiz.id, /^fq_/);
  assert.equal(done.quiz.folderName, 'Biology');

  const progress = events.filter((e) => e.channel === 'folderquiz:progress');
  assert.deepEqual(
    progress.map((e) => e.payload.done),
    [1, 2, 3]
  );
  assert.ok(progress.every((e) => e.payload.total === 3 && e.payload.jobId === jobId));
  assert.equal(
    progress.reduce((sum, e) => sum + e.payload.questions, 0),
    5,
    '2 + 1 + 2 questions across the three slots'
  );

  const quiz = done.quiz;
  assert.equal(quiz.questions.length, 5);
  // Unit keys and ids are namespaced by reading so two readings' page:1
  // never collide.
  assert.ok(quiz.questions.every((q) => q.unitKey.startsWith(`${q.readingId}::`)));
  assert.ok(
    quiz.questions.every((q) => ['lib-a', 'lib-b'].includes(q.readingId) && typeof q.readingName === 'string')
  );
  // onShowSource in the folder quiz tab reads question.readingId.
  assert.ok(quiz.questions.every((q) => Array.isArray(q.sourceIds) && q.sourceIds.length === 1));
  assert.deepEqual(
    quiz.coverage.map((c) => [c.key, c.label, c.planned, c.asked]),
    [
      ['lib-a', 'alpha.pdf', 3, 3],
      ['lib-b', 'beta.pdf', 2, 2],
    ]
  );
  assert.deepEqual(quiz.missed, []);
  assert.deepEqual(quiz.attempts, []);
});

test('a folder job records a failed reading unit and keeps the rest', async () => {
  const spec = folderSpec();
  const { generate } = fakeGenerate({ failKeys: new Set(['lib-b::page:5']) });
  const { emit, donePromise } = folderCollector();

  startFolderJob(spec, emit, { generateQuizQuestions: generate });
  const done = await donePromise;
  const quiz = done.quiz;
  assert.ok(quiz, 'the rest of the quiz should still build');
  assert.equal(quiz.questions.length, 3);
  assert.equal(quiz.missed.length, 1);
  assert.equal(quiz.missed[0].readingId, 'lib-b');
  assert.match(quiz.missed[0].reason, /model refused/);
  assert.equal(quiz.coverage.find((c) => c.key === 'lib-b').asked, 0);
});

test('a folder job with every unit failing reports an error, not a quiz', async () => {
  const spec = folderSpec();
  const { generate } = fakeGenerate({ failKeys: new Set(['lib-a::page:1', 'lib-a::page:2', 'lib-b::page:5']) });
  const { emit, donePromise } = folderCollector();

  startFolderJob(spec, emit, { generateQuizQuestions: generate });
  const done = await donePromise;
  assert.equal(done.quiz, null);
  assert.match(done.error, /could not be generated/i);
});

test('a folder job with no allocation is rejected up front', () => {
  const spec = { ...folderSpec(), readings: [] };
  assert.throws(() => startFolderJob(spec, () => {}, { generateQuizQuestions: async () => ({}) }), /Nothing to build/);
});

test('cancel stops a folder job and it never emits done', async () => {
  const spec = folderSpec();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const generate = async () => {
    await gate;
    return { model: 'm', questions: [] };
  };
  const { events, emit } = folderCollector();

  const jobId = startFolderJob(spec, emit, { generateQuizQuestions: generate });
  assert.equal(cancelQuizJob(jobId), true, 'the shared job map cancels folder jobs too');
  release();
  await new Promise((r) => setTimeout(r, 50));

  assert.ok(
    events.every((e) => e.channel !== 'folderquiz:done'),
    'a cancelled folder job must not complete'
  );
});

/* ------------------------------------------------------------------ */
/* Remakes: avoid the previous quiz's questions                         */
/* ------------------------------------------------------------------ */

test('a remake filters repeats of the old quiz and tops up with fresh questions', async () => {
  const spec = { ...specFor(['page:1', 'page:2']), avoid: ['What is the capital of France?'] };
  // specFor allocates page:1 -> 2 questions, page:2 -> 1.
  const calls = [];
  const generate = async ({ unitKey, count, avoid }) => {
    calls.push({ unitKey, count, avoid: [...avoid] });
    const round = calls.filter((call) => call.unitKey === unitKey).length;
    const questions = [];
    for (let n = 0; n < count; n += 1) {
      // First attempt parrots the old question once per slot; the retry
      // round writes fresh questions.
      const prompt =
        round === 1 && n === 0 ? 'What is the capital of France?' : `Fresh Q${n + 1} on ${unitKey} (try ${round})`;
      questions.push({ prompt, choices: ['a', 'b', 'c', 'd'], answerIndex: 0, explanation: 'because' });
    }
    return { model: 'fake/model', dropped: 0, questions };
  };
  const { emit, donePromise } = collector();

  startQuizJob(spec, emit, { generateQuizQuestions: generate });
  const done = await donePromise;
  const quiz = done.quiz;
  assert.ok(quiz, 'expected a quiz');
  // Round 1 kept 1 fresh + 1 fresh across the two slots (2 repeats filtered);
  // round 2 topped both slots back up to their planned counts.
  assert.equal(quiz.questions.length, 3);
  assert.ok(quiz.questions.every((q) => !/capital of France/.test(q.prompt)), 'no repeats survive');
  assert.equal(new Set(quiz.questions.map((q) => q.id)).size, 3, 'question ids stay unique across rounds');
  assert.deepEqual(
    quiz.coverage.map((c) => [c.key, c.planned, c.asked]),
    [
      ['page:1', 2, 2],
      ['page:2', 1, 1],
    ]
  );
  // The model was told what to avoid on every call...
  assert.ok(calls.every((call) => call.avoid.includes('What is the capital of France?')));
  // ...and the retry round also avoided the fresh questions kept in round 1.
  for (const key of ['page:1', 'page:2']) {
    const second = calls.filter((call) => call.unitKey === key)[1];
    assert.ok(second, `expected a retry call for ${key}`);
    assert.ok(second.avoid.length > 1, 'retry avoids round-1 questions too');
  }
});

test('a remake the material cannot support comes back short, not broken', async () => {
  const spec = { ...specFor(['page:1']), avoid: ['What is the capital of France?'] };
  const calls = [];
  const generate = async ({ unitKey, count, avoid }) => {
    calls.push({ unitKey, avoid: [...avoid] });
    // The model can only parrot the old question, whatever it is told.
    const questions = Array.from({ length: count }, () => ({
      prompt: 'What is the capital of France?',
      choices: ['a', 'b', 'c', 'd'],
      answerIndex: 0,
      explanation: 'because',
    }));
    return { model: 'fake/model', dropped: 0, questions };
  };
  const { emit, donePromise } = collector();

  startQuizJob(spec, emit, { generateQuizQuestions: generate });
  const done = await donePromise;
  // Every question was a repeat, in both rounds: no quiz, and the old quiz
  // is left alone by the renderer (it only replaces on success).
  assert.equal(done.quiz, null);
  assert.match(done.error, /could not be generated/i);
  // Exactly one retry round, then it gives up.
  assert.equal(calls.length, 2);
});

test('ordinary builds keep near-duplicate questions; only remakes filter', async () => {
  const spec = specFor(['page:1']);
  const generate = async ({ count }) => ({
    model: 'fake/model',
    dropped: 0,
    questions: Array.from({ length: count }, () => ({
      prompt: 'What is the capital of France?',
      choices: ['a', 'b', 'c', 'd'],
      answerIndex: 0,
      explanation: 'because',
    })),
  });
  const { emit, donePromise } = collector();

  startQuizJob(spec, emit, { generateQuizQuestions: generate });
  const done = await donePromise;
  assert.equal(done.quiz.questions.length, 2, 'no avoid list, no filtering');
});

test('a folder remake filters repeats and reports the shortfall in coverage', async () => {
  const spec = { ...folderSpec(), avoid: ['Q1 on alpha.pdf — p. 1?'] };
  const calls = [];
  const { generate: base } = fakeGenerate();
  const generate = async (params) => {
    calls.push({ unitKey: params.unitKey, avoid: [...(params.avoid ?? [])] });
    return base(params);
  };
  const { emit, donePromise } = folderCollector();

  startFolderJob(spec, emit, { generateQuizQuestions: generate });
  const done = await donePromise;
  const quiz = done.quiz;
  assert.ok(quiz, 'the rest of the quiz should still build');
  // lib-a page:1 planned 2: the model parrots the avoided question every
  // time, so both rounds filter it and the slot lands one short.
  assert.equal(quiz.questions.length, 4);
  assert.ok(quiz.questions.every((q) => q.prompt !== 'Q1 on alpha.pdf — p. 1?'));
  assert.equal(
    quiz.coverage.find((c) => c.key === 'lib-a').units.find((u) => u.key === 'page:1').asked,
    1
  );
  assert.ok(calls.every((call) => call.avoid.includes('Q1 on alpha.pdf — p. 1?')));
});
