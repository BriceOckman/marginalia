/**
 * Quiz generation.
 *
 * The quiz is built from the Notes — every highlight and note in the sidecar,
 * whether auto-study made it or you did. Questions are generated one unit at a
 * time (a PDF page, or a heading section of an HTML/DOCX document), which is
 * what makes "never leave out a unit" structurally true rather than a hope:
 * each annotated unit gets its own request and at least one question. The
 * per-unit requests run with bounded parallelism (see buildQuizSlots) so a
 * many-unit quiz does not build single-file; the main process gives quiz
 * traffic its own lane so it never queues behind background study work.
 */
import { state, saveQuiz } from './store.js';
import { planQuiz } from './quizplan.js';
import { shuffle } from './util.js';

function kindOf(annotation) {
  if (annotation.tags?.includes('vocab')) return 'vocabulary';
  return annotation.note ? 'your note' : 'your highlight';
}

/**
 * Group the document's notes into units, in reading order.
 *
 * @param viewer   the mounted viewer (for type and labels)
 * @param sections section list, used to place notes in an HTML/DOCX document
 */
export function buildUnits(viewer, sections = []) {
  const annotations = state.sidecar?.annotations ?? [];
  if (annotations.length === 0) return [];

  const buckets = new Map();

  const push = (key, label, order, annotation) => {
    if (!buckets.has(key)) buckets.set(key, { key, label, order, notes: [] });
    buckets.get(key).notes.push({
      id: annotation.id,
      text: annotation.selector?.exact ?? '',
      note: annotation.note ?? '',
      kind: kindOf(annotation),
      start: annotation.selector?.start ?? 0,
    });
  };

  if (viewer?.type === 'pdf') {
    for (const annotation of annotations) {
      const page = Number(String(annotation.scope).split(':')[1]) || 0;
      push(annotation.scope, annotation.pageLabel || `p. ${page}`, page, annotation);
    }
  } else {
    // One scope for the whole body, so notes are placed by their offset.
    const ordered = [...sections].sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
    for (const annotation of annotations) {
      const at = annotation.selector?.start ?? 0;
      const section =
        ordered.find((candidate) => at >= (candidate.start ?? 0) && at < (candidate.end ?? Infinity)) ?? null;
      const key = section ? `section:${section.id}` : 'section:unplaced';
      const label = section ? section.title : 'Elsewhere in the document';
      push(key, label, section?.start ?? Number.MAX_SAFE_INTEGER, annotation);
    }
  }

  return [...buckets.values()]
    .sort((a, b) => a.order - b.order)
    .map((unit) => ({
      ...unit,
      notes: unit.notes.sort((a, b) => a.start - b.start),
      noteCount: unit.notes.length,
    }));
}

/**
 * Units from annotations alone, for readings that are not open in the viewer
 * (a folder aggregates several at once). PDFs group by page; a single-scope
 * document becomes one unit.
 */
export function unitsFromAnnotations(annotations) {
  const buckets = new Map();
  for (const annotation of annotations ?? []) {
    const scope = annotation.scope ?? 'body';
    const page = Number(String(scope).split(':')[1]);
    const key = scope;
    const label = annotation.pageLabel || (Number.isFinite(page) ? `p. ${page}` : 'The document');
    if (!buckets.has(key)) {
      buckets.set(key, { key, label, order: Number.isFinite(page) ? page : 0, notes: [] });
    }
    buckets.get(key).notes.push({
      id: annotation.id,
      text: annotation.selector?.exact ?? '',
      note: annotation.note ?? '',
      kind: kindOf(annotation),
      start: annotation.selector?.start ?? 0,
    });
  }

  return [...buckets.values()]
    .sort((a, b) => a.order - b.order)
    .map((unit) => ({
      ...unit,
      notes: unit.notes.sort((a, b) => a.start - b.start),
      noteCount: unit.notes.length,
    }));
}

/**
 * Generate a folder quiz from a pre-computed folder plan. One request per
 * (reading, unit) slot, exactly as the single-document quiz does.
 */
export async function createFolderQuiz({ plan, readings, folderName, onProgress }) {
  const byId = new Map(readings.map((reading) => [reading.id, reading]));
  const slots = [];
  for (const reading of plan.readings) {
    for (const unit of reading.units) slots.push({ reading, unit });
  }

  const outcomes = await buildQuizSlots(
    slots,
    async (slot) => {
      const source = byId.get(slot.reading.id);
      const unit = (source?.units ?? []).find((candidate) => candidate.key === slot.unit.key);
      if (!unit) throw new Error('notes not found');
      const result = await window.api.ai.quiz({
        docTitle: source.name,
        unitKey: `${slot.reading.id}::${unit.key}`,
        unitLabel: `${source.name} — ${unit.label}`,
        notes: unit.notes.map((note) => ({ text: note.text, note: note.note, kind: note.kind })),
        count: slot.unit.count,
      });
      return { slot, source, unit, result };
    },
    { onProgress }
  );

  const questions = [];
  const missed = [];
  let model = null;

  for (const outcome of outcomes) {
    if (!outcome) continue;
    const { slot } = outcome;
    if (outcome.error) {
      missed.push({ readingId: slot.reading.id, key: slot.unit.key, label: slot.unit.label, reason: outcome.error.message });
      continue;
    }
    const { source, unit, result } = outcome;
    model = model ?? result.model;
    questions.push(
      ...result.questions.map((question, n) => ({
        id: `${slot.reading.id}:${unit.key}:${n}`,
        unitKey: `${slot.reading.id}::${unit.key}`,
        unitLabel: `${source.name} — ${unit.label}`,
        readingId: slot.reading.id,
        readingName: source.name,
        prompt: question.prompt,
        choices: question.choices,
        answerIndex: question.answerIndex,
        explanation: question.explanation,
        sourceIds: unit.notes.map((note) => note.id),
      }))
    );
  }

  onProgress?.({ done: slots.length, total: slots.length, label: null });
  if (questions.length === 0) {
    throw new Error(missed[0]?.reason ? `The quiz could not be generated. ${missed[0].reason}` : 'The quiz could not be generated.');
  }

  return {
    id: `fq_${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    folderName,
    model,
    requested: plan.requested,
    planned: plan.total,
    fullCoverage: plan.fullCoverage,
    questions: interleaveByUnit(questions),
    coverage: plan.readings.map((reading) => ({
      key: reading.id,
      label: reading.name,
      planned: reading.count,
      asked: questions.filter((question) => question.readingId === reading.id).length,
    })),
    missed,
    attempts: [],
  };
}

/**
 * Unit keys the reader left out of the quiz, as a plain object or an array.
 * Null or empty means everything is in, so newly annotated parts join the
 * quiz without any bookkeeping.
 */
function excludedUnitKeys(excludedKeys) {
  if (!excludedKeys) return null;
  const keys = Array.isArray(excludedKeys) ? excludedKeys : Object.keys(excludedKeys);
  return keys.length > 0 ? new Set(keys) : null;
}

export function applyExclusions(units, excludedKeys) {
  const banned = excludedUnitKeys(excludedKeys);
  return banned ? units.filter((unit) => !banned.has(unit.key)) : units;
}

/** What the setup screen needs to show before anything is generated. */
export function previewQuiz(viewer, sections, requested, excludedKeys = null) {
  const units = buildUnits(viewer, sections);
  return { units, plan: planQuiz(applyExclusions(units, excludedKeys), requested) };
}

/**
 * How many quiz units build at once. Every unit still gets its own model
 * request — the "never leave out a unit" invariant is untouched — but the
 * requests fly in parallel instead of single file.
 */
const QUIZ_CONCURRENCY = 3;

/**
 * Run one model request per slot with bounded parallelism, reporting
 * ({done,total,label}) as each slot *finishes*. Outcomes come back in slot
 * order: { slot, ...buildOne's result }, or { slot, error } for a failed
 * slot. A slot the pool never reached (aborted mid-build) leaves its outcome
 * empty.
 */
async function buildQuizSlots(slots, buildOne, { onProgress, signal } = {}) {
  const outcomes = new Array(slots.length);
  let cursor = 0;
  let finished = 0;

  // Folders shape their slots as { reading, unit }; documents as plan slots.
  const slotLabel = (slot) =>
    slot.label ?? (slot.unit ? `${slot.reading.name} · ${slot.unit.label}` : null);

  async function worker() {
    while (true) {
      if (signal?.aborted) return;
      const index = cursor++;
      if (index >= slots.length) return;
      const slot = slots[index];
      try {
        outcomes[index] = await buildOne(slot);
      } catch (err) {
        console.error('[quiz] slot failed', err);
        outcomes[index] = { slot, error: err };
      }
      finished += 1;
      onProgress?.({ done: finished, total: slots.length, label: slotLabel(slot) });
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(QUIZ_CONCURRENCY, slots.length) }, () => worker())
  );
  return outcomes;
}

/**
 * Generate a quiz and save it to the sidecar.
 *
 * @param opts.onProgress ({done,total,label}) => void
 * @returns the saved quiz, or null if there was nothing to quiz on
 */
export async function createQuiz({ viewer, sections, requested, excludedKeys = null, onProgress, signal } = {}) {
  const included = applyExclusions(buildUnits(viewer, sections), excludedKeys);
  const plan = planQuiz(included, requested);
  // Units the plan skipped (fewer questions asked than units) are not built.
  const allocation = plan.allocation.filter((slot) => slot.count > 0);
  if (allocation.length === 0) return null;

  const byKey = new Map(included.map((unit) => [unit.key, unit]));

  const outcomes = await buildQuizSlots(
    allocation,
    async (slot) => {
      const unit = byKey.get(slot.key);
      const result = await window.api.ai.quiz({
        docTitle: state.doc.name,
        unitKey: unit.key,
        unitLabel: unit.label,
        notes: unit.notes.map((note) => ({ text: note.text, note: note.note, kind: note.kind })),
        count: slot.count,
      });
      return { slot, unit, result };
    },
    { onProgress, signal }
  );

  const questions = [];
  const missed = [];
  let model = null;
  let dropped = 0;

  for (const outcome of outcomes) {
    if (!outcome) continue; // aborted before this slot started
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

  onProgress?.({ done: allocation.length, total: allocation.length, label: null });
  if (signal?.aborted) {
    // Stopped mid-build: a partial quiz is worse than none, so it is scrapped
    // before anything is saved.
    throw new DOMException('Quiz generation stopped.', 'AbortError');
  }
  if (questions.length === 0) {
    throw new Error(
      missed[0]?.reason
        ? `The quiz could not be generated. ${missed[0].reason}`
        : 'The quiz could not be generated.'
    );
  }

  // Interleave units so the quiz doesn't march page by page, but keep one
  // question from each unit up front so early answers still span the reading.
  const quiz = {
    id: `qz_${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    model,
    requested: plan.requested,
    planned: plan.total,
    questions: interleaveByUnit(questions),
    coverage: allocation.map((slot) => ({
      key: slot.key,
      label: slot.label,
      planned: slot.count,
      asked: questions.filter((question) => question.unitKey === slot.key).length,
    })),
    missed,
    dropped,
    attempts: [],
  };

  saveQuiz(quiz);
  return quiz;
}

/**
 * Round-robin the units so consecutive questions come from different parts of
 * the reading; within a unit the order is shuffled.
 */
export function interleaveByUnit(questions) {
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

/** Score an attempt: answers is a map of questionId -> chosen index. */
export function scoreAttempt(quiz, answers) {
  const results = quiz.questions.map((question) => {
    const chosen = answers[question.id];
    return {
      questionId: question.id,
      unitKey: question.unitKey,
      unitLabel: question.unitLabel,
      chosen: Number.isInteger(chosen) ? chosen : null,
      correct: chosen === question.answerIndex,
    };
  });

  const byUnit = new Map();
  for (const result of results) {
    const entry = byUnit.get(result.unitKey) ?? { label: result.unitLabel, right: 0, total: 0 };
    entry.total += 1;
    if (result.correct) entry.right += 1;
    byUnit.set(result.unitKey, entry);
  }

  const right = results.filter((result) => result.correct).length;
  return {
    at: new Date().toISOString(),
    right,
    total: results.length,
    results,
    byUnit: [...byUnit.entries()].map(([key, entry]) => ({ key, ...entry })),
  };
}
