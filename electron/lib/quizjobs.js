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

/** Repeat detection for remakes: near-verbatim repeats of an earlier quiz's questions. */
function normPrompt(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isRepeat(prompt, avoidList) {
  const current = normPrompt(prompt);
  if (current.length < 12) return false;
  return (avoidList ?? []).some((old) => {
    const previous = normPrompt(old);
    if (previous.length < 12) return false;
    if (current === previous) return true;
    // One phrasing contains the other and they are close in length: the
    // model reworded slightly rather than writing a new question.
    const [shorter, longer] =
      current.length < previous.length ? [current, previous] : [previous, current];
    return longer.includes(shorter) && shorter.length / longer.length > 0.6;
  });
}

function cleanAvoid(avoid) {
  if (!Array.isArray(avoid)) return [];
  return avoid.map((item) => String(item ?? '').trim()).filter(Boolean);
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
 *               allocation:[{key,label,count}], requested, planned, fullCoverage,
 *               avoid?:[prompt] — earlier-quiz questions a remake must steer clear of }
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
  // A remake passes the previous quiz's questions: the prompt steers clear
  // of them and anything that still slips through is filtered below. Newly
  // kept questions join the list so a retry round avoids those too.
  // Ordinary builds skip all of this and behave exactly as before.
  const avoid = cleanAvoid(spec.avoid);
  const filtering = avoid.length > 0;
  const seen = [...avoid];

  let finished = 0;
  let totalSlots = spec.allocation.length;
  const questions = [];
  const missed = [];
  const keptCount = new Map();
  const seqByUnit = new Map();
  let model = null;
  let dropped = 0;

  /** One pool pass over work items; returns repeat shortfalls for a retry round. */
  async function pass(work) {
    const outcomes = new Array(work.length);
    await runPool(work.length, job, async (index) => {
      const { slot, unit, count } = work[index];
      try {
        const result = await generate({
          docTitle: spec.docTitle,
          unitKey: unit.key,
          unitLabel: unit.label,
          notes: unit.notes.map((note) => ({ text: note.text, note: note.note, kind: note.kind })),
          count,
          avoid: seen,
        });
        outcomes[index] = { slot, unit, count, result };
      } catch (err) {
        outcomes[index] = { slot, unit, count, error: err };
      }
      finished += 1;
      const made = outcomes[index].result?.questions?.length ?? 0;
      emit('quiz:progress', { jobId: job.id, done: finished, total: totalSlots, label: slot.label, questions: made });
    });

    const shortfalls = [];
    for (const outcome of outcomes) {
      if (!outcome) continue;
      const { slot, unit, count, error, result } = outcome;
      if (error || !unit) {
        missed.push({ key: slot.key, label: slot.label, reason: error?.message ?? 'notes not found' });
        continue;
      }
      model = model ?? result.model;
      dropped += result.dropped ?? 0;
      let kept = 0;
      for (const question of result.questions ?? []) {
        const seq = seqByUnit.get(unit.key) ?? 0;
        seqByUnit.set(unit.key, seq + 1);
        const usable = {
          id: `${unit.key}:${seq}`,
          unitKey: unit.key,
          unitLabel: unit.label,
          prompt: question.prompt,
          choices: question.choices,
          answerIndex: question.answerIndex,
          explanation: question.explanation,
          sourceIds: unit.notes.map((note) => note.id),
        };
        if (filtering && isRepeat(usable.prompt, seen)) {
          dropped += 1;
          continue;
        }
        seen.push(usable.prompt);
        kept += 1;
        questions.push(usable);
      }
      keptCount.set(slot.key, (keptCount.get(slot.key) ?? 0) + kept);
      if (kept < count) shortfalls.push({ slot, unit, count: count - kept });
    }
    return shortfalls;
  }

  let shortfalls = await pass(
    spec.allocation.map((slot) => ({ slot, unit: byKey.get(slot.key), count: slot.count }))
  );
  // Cancelled: the renderer already reset its UI; a partial quiz is scrapped.
  if (job.cancelled) return;

  // A remake aims for mostly-fresh questions: one more round covers whatever
  // the repeat filter removed, so the quiz still lands near its planned size.
  // When the material genuinely cannot support it, the shortfall stands —
  // the 75% target is best effort.
  if (filtering && shortfalls.length > 0 && !job.cancelled) {
    totalSlots += shortfalls.length;
    await pass(shortfalls);
  }
  if (job.cancelled) return;

  for (const slot of spec.allocation) {
    if ((keptCount.get(slot.key) ?? 0) === 0 && !missed.some((entry) => entry.key === slot.key)) {
      missed.push({ key: slot.key, label: slot.label, reason: 'no usable questions' });
    }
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
      slots.push({ reading, slot, unit: byKey.get(slot.key), count: slot.count });
    }
  }
  // Same remake mechanics as the single-reading path: filter repeats of the
  // previous quiz's questions, then one retry round for the shortfall.
  const avoid = cleanAvoid(spec.avoid);
  const filtering = avoid.length > 0;
  const seen = [...avoid];

  let finished = 0;
  let totalSlots = slots.length;
  const questions = [];
  const missed = [];
  const keptCount = new Map();
  const seqBySlot = new Map();
  let model = null;

  /** One pool pass over work items; returns repeat shortfalls for a retry round. */
  async function pass(work) {
    const outcomes = new Array(work.length);
    await runPool(work.length, job, async (index) => {
      const { reading, slot, unit, count } = work[index];
      try {
        const result = await generate({
          docTitle: reading.name,
          unitKey: `${reading.id}::${slot.key}`,
          unitLabel: `${reading.name} — ${slot.label}`,
          notes: (unit?.notes ?? []).map((note) => ({ text: note.text, note: note.note, kind: note.kind })),
          count,
          avoid: seen,
        });
        outcomes[index] = { reading, slot, unit, count, result };
      } catch (err) {
        outcomes[index] = { reading, slot, unit, count, error: err };
      }
      finished += 1;
      const made = outcomes[index].result?.questions?.length ?? 0;
      emit('folderquiz:progress', {
        jobId: job.id,
        done: finished,
        total: totalSlots,
        label: `${reading.name} — ${slot.label}`,
        questions: made,
      });
    });

    const shortfalls = [];
    const slotKey = (reading, slot) => `${reading.id}::${slot.key}`;
    for (const outcome of outcomes) {
      if (!outcome) continue;
      const { reading, slot, unit, count, error, result } = outcome;
      const key = slotKey(reading, slot);
      const label = `${reading.name} — ${slot.label}`;
      if (error || !unit) {
        missed.push({ readingId: reading.id, key: slot.key, label, reason: error?.message ?? 'notes not found' });
        continue;
      }
      model = model ?? result.model;
      let kept = 0;
      for (const question of result.questions ?? []) {
        const seq = seqBySlot.get(key) ?? 0;
        seqBySlot.set(key, seq + 1);
        const usable = {
          id: `${reading.id}:${unit.key}:${seq}`,
          unitKey: `${reading.id}::${unit.key}`,
          unitLabel: `${reading.name} — ${unit.label}`,
          readingId: reading.id,
          readingName: reading.name,
          prompt: question.prompt,
          choices: question.choices,
          answerIndex: question.answerIndex,
          explanation: question.explanation,
          sourceIds: unit.notes.map((note) => note.id),
        };
        if (filtering && isRepeat(usable.prompt, seen)) continue;
        seen.push(usable.prompt);
        kept += 1;
        questions.push(usable);
      }
      keptCount.set(key, (keptCount.get(key) ?? 0) + kept);
      if (kept < count) shortfalls.push({ reading, slot, unit, count: count - kept });
    }
    return shortfalls;
  }

  let shortfalls = await pass(slots);
  // Cancelled: the renderer already reset its UI; a partial quiz is scrapped.
  if (job.cancelled) return;

  if (filtering && shortfalls.length > 0 && !job.cancelled) {
    totalSlots += shortfalls.length;
    await pass(shortfalls);
  }
  if (job.cancelled) return;

  for (const { reading, slot } of slots) {
    const key = `${reading.id}::${slot.key}`;
    if (
      (keptCount.get(key) ?? 0) === 0 &&
      !missed.some((entry) => entry.readingId === reading.id && entry.key === slot.key)
    ) {
      missed.push({
        readingId: reading.id,
        key: slot.key,
        label: `${reading.name} — ${slot.label}`,
        reason: 'no usable questions',
      });
    }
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
