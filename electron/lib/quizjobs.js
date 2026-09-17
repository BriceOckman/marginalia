/**
 * Background quiz jobs.
 *
 * A quiz build is slow — one model request per unit — and user-initiated, so
 * it runs here in the main process: the reader can switch readings, browse
 * the library, or start the build from a right-click without the build
 * caring. The renderer is told as units finish and when the quiz is
 * assembled; saving stays with the renderer, which owns the open document's
 * sidecar in memory.
 *
 * Jobs live for the session: quitting mid-build drops the job.
 *
 * The quiz object mirrors the shape src/quiz.js's createQuiz produces, so
 * the rest of the app cannot tell which path built it.
 *
 * The model call arrives via `deps` (instead of a static import of ai.js)
 * so this module stays importable in plain node for unit tests.
 */
const CONCURRENCY = 3;

const jobs = new Map();
let seq = 0;

function shuffle(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Round-robin the units so consecutive questions come from different parts of the reading. */
function interleaveByUnit(questions) {
  const groups = new Map();
  for (const question of questions) {
    if (!groups.has(question.unitKey)) groups.set(question.unitKey, []);
    groups.get(question.unitKey).push(question);
  }
  const queues = [...groups.values()].map((group) => shuffle(group));
  const out = [];
  let placed = true;
  while (placed) {
    placed = false;
    for (const queue of queues) {
      const next = queue.shift();
      if (next) {
        out.push(next);
        placed = true;
      }
    }
  }
  return out;
}

/**
 * @param spec { libraryId, docTitle, units:[{key,label,notes:[{id,text,note,kind}]}],
 *               allocation:[{key,label,count}], requested, planned, fullCoverage }
 * @param emit (channel, payload) => void — quiz:progress / quiz:done
 * @param deps { generateQuizQuestions } — the model call
 * @returns the job id; the build runs detached.
 */
export function startQuizJob(spec, emit, deps = {}) {
  const generate = deps.generateQuizQuestions;
  if (typeof generate !== 'function') throw new Error('quizjobs needs generateQuizQuestions.');
  if (!spec || !Array.isArray(spec.allocation) || spec.allocation.length === 0) {
    throw new Error('Nothing to build the quiz from.');
  }
  const jobId = `qj_${Date.now().toString(36)}_${(seq++).toString(36)}`;
  const job = { id: jobId, spec, generate, cancelled: false };
  jobs.set(jobId, job);
  run(job, emit).finally(() => jobs.delete(jobId));
  return jobId;
}

export function cancelQuizJob(jobId) {
  const job = jobs.get(jobId);
  if (job) job.cancelled = true;
  return Boolean(job);
}

/** Bounded worker pool shared by the quiz job kinds; honours job cancellation. */
async function runPool(total, job, fn) {
  let cursor = 0;
  async function worker() {
    while (!job.cancelled) {
      const index = cursor++;
      if (index >= total) return;
      await fn(index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker()));
}

async function run(job, emit) {
  const { spec, generate } = job;
  const byKey = new Map(spec.units.map((unit) => [unit.key, unit]));
  const total = spec.allocation.length;
  const outcomes = new Array(total);
  let finished = 0;

  await runPool(total, job, async (index) => {
    const slot = spec.allocation[index];
    const unit = byKey.get(slot.key);
    try {
      const result = await generate({
        docTitle: spec.docTitle,
        unitKey: unit.key,
        unitLabel: unit.label,
        notes: unit.notes.map((note) => ({ text: note.text, note: note.note, kind: note.kind })),
        count: slot.count,
      });
      outcomes[index] = { slot, unit, result };
    } catch (err) {
      outcomes[index] = { slot, unit, error: err };
    }
    finished += 1;
    const made = outcomes[index].result?.questions?.length ?? 0;
    emit('quiz:progress', { jobId: job.id, done: finished, total, label: slot.label, questions: made });
  });
  // Cancelled: the renderer already reset its UI; a partial quiz is scrapped.
  if (job.cancelled) return;

  const questions = [];
  const missed = [];
  let model = null;
  let dropped = 0;

  for (const outcome of outcomes) {
    if (!outcome) continue;
    const { slot } = outcome;
    if (outcome.error) {
      missed.push({ key: slot.key, label: slot.label, reason: outcome.error.message });
      continue;
    }
    const { unit, result } = outcome;
    model = model ?? result.model;
    dropped += result.dropped ?? 0;
    const usable = result.questions.map((question, n) => ({
      id: `${unit.key}:${n}`,
      unitKey: unit.key,
      unitLabel: unit.label,
      prompt: question.prompt,
      choices: question.choices,
      answerIndex: question.answerIndex,
      explanation: question.explanation,
      sourceIds: unit.notes.map((note) => note.id),
    }));
    if (usable.length === 0) missed.push({ key: unit.key, label: unit.label, reason: 'no usable questions' });
    questions.push(...usable);
  }

  if (questions.length === 0) {
    emit('quiz:done', {
      jobId: job.id,
      quiz: null,
      error: missed[0]?.reason
        ? `The quiz could not be generated. ${missed[0].reason}`
        : 'The quiz could not be generated.',
    });
    return;
  }

  emit('quiz:done', {
    jobId: job.id,
    quiz: {
      id: `qz_${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
      model,
      requested: spec.requested,
      planned: spec.planned,
      fullCoverage: spec.fullCoverage,
      questions: interleaveByUnit(questions),
      coverage: spec.allocation.map((slot) => ({
        key: slot.key,
        label: slot.label,
        planned: slot.count,
        asked: questions.filter((question) => question.unitKey === slot.key).length,
      })),
      missed,
      dropped,
      attempts: [],
    },
  });
}

/**
 * A folder quiz build: one model request per (reading, unit) slot, exactly
 * as the single-document job does. Progress and completion arrive on the
 * folderquiz: channels so the renderer can tell the two job kinds apart.
 *
 * @param spec { folderId, folderName,
 *               readings:[{ id, name,
 *                           units:[{key,label,notes:[{id,text,note,kind}]}],
 *                           allocation:[{key,label,count}] }],
 *               requested, planned, fullCoverage }
 * @param emit (channel, payload) => void — folderquiz:progress / folderquiz:done
 * @param deps { generateQuizQuestions } — the model call
 * @returns the job id; the build runs detached.
 */
export function startFolderQuizJob(spec, emit, deps = {}) {
  const generate = deps.generateQuizQuestions;
  if (typeof generate !== 'function') throw new Error('quizjobs needs generateQuizQuestions.');
  const readings = Array.isArray(spec?.readings) ? spec.readings : [];
  const total = readings.reduce((sum, reading) => sum + (reading.allocation?.length ?? 0), 0);
  if (total === 0) throw new Error('Nothing to build the quiz from.');
  const jobId = `fqj_${Date.now().toString(36)}_${(seq++).toString(36)}`;
  const job = { id: jobId, spec, generate, cancelled: false };
  jobs.set(jobId, job);
  runFolder(job, emit).finally(() => jobs.delete(jobId));
  return jobId;
}

async function runFolder(job, emit) {
  const { spec, generate } = job;
  const slots = [];
  for (const reading of spec.readings) {
    const byKey = new Map((reading.units ?? []).map((unit) => [unit.key, unit]));
    for (const slot of reading.allocation ?? []) {
      slots.push({ reading, slot, unit: byKey.get(slot.key) });
    }
  }
  const total = slots.length;
  const outcomes = new Array(total);
  let finished = 0;

  await runPool(total, job, async (index) => {
    const { reading, slot, unit } = slots[index];
    try {
      const result = await generate({
        docTitle: reading.name,
        unitKey: `${reading.id}::${slot.key}`,
        unitLabel: `${reading.name} — ${slot.label}`,
        notes: (unit?.notes ?? []).map((note) => ({ text: note.text, note: note.note, kind: note.kind })),
        count: slot.count,
      });
      outcomes[index] = { reading, slot, unit, result };
    } catch (err) {
      outcomes[index] = { reading, slot, unit, error: err };
    }
    finished += 1;
    const made = outcomes[index].result?.questions?.length ?? 0;
    emit('folderquiz:progress', {
      jobId: job.id,
      done: finished,
      total,
      label: `${reading.name} — ${slot.label}`,
      questions: made,
    });
  });
  // Cancelled: the renderer already reset its UI; a partial quiz is scrapped.
  if (job.cancelled) return;

  const questions = [];
  const missed = [];
  let model = null;

  for (const outcome of outcomes) {
    if (!outcome) continue;
    const { reading, slot } = outcome;
    if (outcome.error || !outcome.unit) {
      missed.push({
        readingId: reading.id,
        key: slot.key,
        label: `${reading.name} — ${slot.label}`,
        reason: outcome.error?.message ?? 'notes not found',
      });
      continue;
    }
    const { unit, result } = outcome;
    model = model ?? result.model;
    const usable = (result.questions ?? []).map((question, n) => ({
      id: `${reading.id}:${unit.key}:${n}`,
      unitKey: `${reading.id}::${unit.key}`,
      unitLabel: `${reading.name} — ${unit.label}`,
      readingId: reading.id,
      readingName: reading.name,
      prompt: question.prompt,
      choices: question.choices,
      answerIndex: question.answerIndex,
      explanation: question.explanation,
      sourceIds: unit.notes.map((note) => note.id),
    }));
    if (usable.length === 0) {
      missed.push({
        readingId: reading.id,
        key: unit.key,
        label: `${reading.name} — ${unit.label}`,
        reason: 'no usable questions',
      });
    }
    questions.push(...usable);
  }

  if (questions.length === 0) {
    emit('folderquiz:done', {
      jobId: job.id,
      quiz: null,
      error: missed[0]?.reason
        ? `The quiz could not be generated. ${missed[0].reason}`
        : 'The quiz could not be generated.',
    });
    return;
  }

  // The quiz object mirrors src/quiz.js's createFolderQuiz, so the rest of
  // the app cannot tell which path built it.
  emit('folderquiz:done', {
    jobId: job.id,
    quiz: {
      id: `fq_${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
      folderName: spec.folderName,
      model,
      requested: spec.requested,
      planned: spec.planned,
      fullCoverage: spec.fullCoverage,
      questions: interleaveByUnit(questions),
      coverage: spec.readings.map((reading) => ({
        key: reading.id,
        label: reading.name,
        planned: (reading.allocation ?? []).reduce((sum, slot) => sum + slot.count, 0),
        asked: questions.filter((question) => question.readingId === reading.id).length,
        // Per-unit breakdown so the folder can show what each quiz drew on.
        units: (reading.allocation ?? []).map((slot) => ({
          key: slot.key,
          label: slot.label,
          planned: slot.count,
          asked: questions.filter(
            (question) =>
              question.readingId === reading.id &&
              question.unitKey === `${reading.id}::${slot.key}`
          ).length,
        })),
      })),
      missed,
      attempts: [],
    },
  });
}
