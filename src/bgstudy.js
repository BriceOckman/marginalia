/**
 * Background study: study a PDF's pages without opening it.
 *
 * Jobs queue FIFO and run one page at a time. Auto-study always wins: before
 * every page the loop checks whether the foreground auto-study is running or
 * holding queued pages, and if so it pauses — the page in flight always wraps
 * up first — then resumes automatically once auto-study goes idle.
 *
 * Results land in the document's sidecar through the same pipeline
 * auto-study uses (a background study target), so opening the document later
 * shows the highlights and cards as if they had been studied on screen.
 */
import { createAutoStudy } from './autostudy.js';
import { openHeadlessPdf } from './bgtext.js';
import { buildAnnotation, buildFlashcard } from './store.js';
import { resolveCards } from './cardcount.js';
import { coveredSubjects } from './dedupe.js';
import { uid } from './util.js';
import {
  createJobQueue,
  remainingPages,
  shouldYieldToAutoStudy,
  sanitizeJobs,
} from './bgsched.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A study target for a document that was never opened. Annotations,
 * flashcards and ledger entries accumulate in the in-memory sidecar and are
 * flushed to disk through sidecar:write after every page, so a crash loses at
 * most the page in flight.
 */
function backgroundTarget({ libraryId, docName, settings }) {
  let sidecar = null;

  return {
    async load(doc = null) {
      sidecar = await window.api.readSidecar(libraryId);
      sidecar.autoStudy ??= {};
      sidecar.annotations ??= [];
      sidecar.flashcards ??= [];
      if (doc) {
        // Keep the document block honest, the way openDocument does.
        sidecar.document = {
          ...sidecar.document,
          name: doc.name,
          docType: doc.docType,
          contentHash: doc.contentHash,
        };
      }
    },
    // An explicitly queued background job is the user's intent; it needs the
    // API key but doesn't care about the auto-study toggle.
    enabled: () => Boolean(settings().hasApiKey),
    docTitle: () => docName,
    maxCards: () =>
      resolveCards({
        override: sidecar?.studyOptions?.cardsPerPage,
        fallback: settings().autoStudyMaxCards,
      }),
    coverage: () =>
      coveredSubjects([
        ...(sidecar?.flashcards ?? []),
        ...(sidecar?.annotations ?? [])
          .filter((annotation) => annotation.tags?.includes('vocab'))
          .map((annotation) => ({ front: annotation.selector?.exact ?? '' })),
      ]),
    isStudied: (key) => {
      const entry = sidecar?.autoStudy?.[key];
      return Boolean(entry) && !entry.error;
    },
    markStudied: (key, info = {}) => {
      sidecar.autoStudy[key] = { ...info, at: new Date().toISOString() };
    },
    markFailed: (key, { error, label } = {}) => {
      const previous = sidecar.autoStudy[key] ?? {};
      sidecar.autoStudy[key] = {
        label: label ?? previous.label,
        error: String(error ?? 'Unknown error'),
        attempts: (previous.attempts ?? 0) + 1,
        at: new Date().toISOString(),
      };
    },
    annotations: () => sidecar?.annotations ?? [],
    flashcards: () => sidecar?.flashcards ?? [],
    addAnnotation: (fields) => {
      const annotation = buildAnnotation(fields);
      sidecar.annotations.push(annotation);
      return annotation;
    },
    addFlashcard: (fields) => {
      const card = buildFlashcard(fields);
      sidecar.flashcards.push(card);
      return card;
    },
    flush: async () => {
      if (sidecar) await window.api.writeSidecar(libraryId, sidecar);
    },
  };
}

export function createBackgroundStudy({ autoStudy, settings, onEvent, openText = openHeadlessPdf, idlePollMs = 1200 }) {
  const queue = createJobQueue();
  const cancelled = new Set(); // job ids cancelled while active
  const takenOver = new Set(); // job ids handed to the foreground on open
  let pumping = false;
  let activeJob = null;
  let activeStudy = null;

  const emit = (event) => {
    try {
      onEvent?.(event);
    } catch (err) {
      console.error('[bgstudy] onEvent failed', err);
    }
  };

  /** What gets persisted and handed to the UI: no runtime handles. */
  function snapshot(job) {
    return {
      id: job.id,
      libraryId: job.libraryId,
      name: job.name,
      from: job.from,
      to: job.to,
      done: [...job.done],
      status: job.status,
      createdAt: job.createdAt,
      currentPage: job.currentPage ?? null,
      ocrPage: job.ocrPage ?? null,
      error: job.error ?? null,
    };
  }

  async function persist() {
    try {
      await window.api.bgJobs.write(
        queue
          .all()
          .filter((job) => job.status === 'queued' || job.status === 'active' || job.status === 'paused')
          .map((job) => ({
            id: job.id,
            libraryId: job.libraryId,
            name: job.name,
            from: job.from,
            to: job.to,
            done: [...job.done],
            status: 'queued',
            createdAt: job.createdAt,
          }))
      );
    } catch (err) {
      console.error('[bgstudy] could not persist the job queue', err);
    }
  }

  function isGone(job) {
    return cancelled.has(job.id) || takenOver.has(job.id);
  }

  /** Wait until the foreground auto-study is idle, pausing the job meanwhile. */
  async function waitForForegroundIdle(job) {
    let paused = false;
    for (;;) {
      if (isGone(job)) return;
      const busy = shouldYieldToAutoStudy({
        running: autoStudy.isRunning(),
        pending: autoStudy.pending(),
      });
      if (!busy) break;
      if (!paused) {
        paused = true;
        job.status = 'paused';
        emit({ kind: 'job-paused', job: snapshot(job) });
        await persist();
      }
      await sleep(idlePollMs);
    }
    if (paused && !isGone(job)) {
      job.status = 'active';
      emit({ kind: 'job-resumed', job: snapshot(job) });
    }
  }

  async function runJob(job) {
    const doc = await window.api.loadDocument(job.libraryId);
    if (doc.docType !== 'pdf') throw new Error('Background study only supports PDFs.');
    const target = backgroundTarget({ libraryId: job.libraryId, docName: doc.name, settings });
    await target.load(doc);

    const text = await openText(doc, {
      onOcrStatus: (status) => {
        job.ocrPage = status.kind === 'ocr' ? status.page : null;
        emit({ kind: 'job-progress', job: snapshot(job) });
      },
    });

    // Pages the sidecar already records as studied are done before we start.
    for (const page of remainingPages(job)) {
      if (target.isStudied(`page:${page}`) && !job.done.includes(page)) job.done.push(page);
    }

    let resolveDone = null;
    const drained = new Promise((resolve) => {
      resolveDone = resolve;
    });

    const study = createAutoStudy({
      target,
      beforeUnit: () => waitForForegroundIdle(job),
      onStatus: (status) => {
        if (status.kind === 'study') {
          job.currentPage = Number(String(status.key).split(':')[1]) || null;
          job.ocrPage = null;
          emit({ kind: 'job-progress', job: snapshot(job) });
        } else if (status.kind === 'study-done') {
          resolveDone(status);
        }
      },
      onChange: async (scope) => {
        const page = Number(String(scope).split(':')[1]);
        if (Number.isInteger(page) && !job.done.includes(page)) job.done.push(page);
        try {
          await target.flush();
        } catch (err) {
          console.error('[bgstudy] sidecar flush failed', err);
        }
        await persist();
        emit({ kind: 'job-progress', job: snapshot(job) });
      },
    });
    activeStudy = study;

    let outcome = null;
    try {
      // The key may have been removed after the job was queued; without it
      // the enqueue below would silently drop every unit and hang the job.
      if (!target.enabled()) throw new Error('Add an OpenRouter API key in Settings first.');
      const units = remainingPages(job).map((page) => ({
        key: `page:${page}`,
        scope: `page:${page}`,
        label: `p. ${page}`,
        getText: () => text.pageText(page),
      }));
      if (units.length === 0 || isGone(job)) {
        // Nothing to do — or a cancel/takeover landed while the document was
        // loading, when stop() would have hit a not-yet-created study and
        // been a silent no-op. Don't enqueue anything: stop() before
        // enqueueAll only stops the first drain pass (a stopped drain resets
        // itself for reuse), so later pages would study anyway. The branches
        // below retire the job from the durable cancelled/takenOver sets.
        outcome = {
          kind: 'study-done',
          totals: { units: 0, vocab: 0, facts: 0, cards: 0, duplicates: 0 },
          failed: 0,
          stoppedBy: null,
        };
      } else {
        study.enqueueAll(units);
        outcome = await drained;
      }
    } finally {
      activeStudy = null;
      text.destroy();
      try {
        await target.flush();
      } catch {
        /* best effort */
      }
    }

    // Handed to the foreground while running: the open document owns the
    // rest now; stay quiet.
    if (takenOver.has(job.id)) {
      takenOver.delete(job.id);
      return;
    }
    if (cancelled.has(job.id)) {
      cancelled.delete(job.id);
      job.status = 'cancelled';
      queue.remove(job.id);
      await persist();
      emit({ kind: 'job-cancelled', job: snapshot(job) });
      return;
    }

    queue.remove(job.id);
    await persist();
    if (outcome?.stoppedBy) {
      job.status = 'failed';
      job.error = outcome.stoppedBy;
      emit({ kind: 'job-failed', job: snapshot(job) });
    } else {
      job.status = 'done';
      emit({ kind: 'job-done', job: snapshot(job), totals: outcome?.totals ?? {}, failed: outcome?.failed ?? 0 });
    }
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      for (;;) {
        const job = queue.nextQueued();
        if (!job) return;
        activeJob = job;
        job.status = 'active';
        emit({ kind: 'job-started', job: snapshot(job) });
        await persist();
        try {
          await runJob(job);
        } catch (err) {
          console.error('[bgstudy] job failed', job.id, err);
          queue.remove(job.id);
          await persist();
          emit({ kind: 'job-failed', job: { ...snapshot(job), status: 'failed', error: err.message } });
        } finally {
          activeJob = null;
        }
      }
    } finally {
      pumping = false;
    }
  }

  return {
    /**
     * Queue a background study. Throws when the document already has a live
     * job — the caller surfaces that before offering the dialog.
     */
    async addJob({ libraryId, name, from, to }) {
      if (!settings().hasApiKey) throw new Error('Add an OpenRouter API key in Settings first.');
      if (queue.liveFor(libraryId)) {
        throw new Error('This document already has a background study queued.');
      }
      const job = {
        id: uid('bg'),
        libraryId,
        name,
        from,
        to,
        done: [],
        status: 'queued',
        createdAt: new Date().toISOString(),
        currentPage: null,
        ocrPage: null,
        error: null,
      };
      queue.add(job);
      await persist();
      emit({ kind: 'job-queued', job: snapshot(job) });
      pump().catch((err) => console.error('[bgstudy] pump failed', err));
      return snapshot(job);
    },

    /** The live job for a document, if any. */
    liveJobFor(libraryId) {
      const job = queue.liveFor(libraryId);
      return job ? snapshot(job) : null;
    },

    /** Cancel by job id. The page in flight wraps up first. */
    cancelJob(id) {
      const job = queue.get(id);
      if (!job) return false;
      if (job === activeJob) {
        cancelled.add(id);
        activeStudy?.stop();
      } else {
        queue.remove(id);
        emit({ kind: 'job-cancelled', job: snapshot(job) });
      }
      persist().catch((err) => console.error('[bgstudy] persist failed', err));
      return true;
    },

    /** Cancel whatever live job a document has, if any. */
    cancelForLibrary(libraryId) {
      const job = queue.liveFor(libraryId);
      return job ? this.cancelJob(job.id) : false;
    },

    /**
     * Hand a document's remaining pages to the caller (the foreground is
     * about to open it). The active run, if any, finishes its current page
     * and stops; the job is retired. Returns the remaining page numbers.
     */
    async takeoverFor(libraryId) {
      const job = queue.liveFor(libraryId);
      if (!job) return null;
      takenOver.add(job.id);
      if (job === activeJob) activeStudy?.stop();
      for (let waited = 0; waited < 30000 && activeJob === job; waited += 120) {
        // eslint-disable-next-line no-await-in-loop
        await sleep(120);
      }
      queue.remove(job.id);
      await persist();
      emit({ kind: 'job-takeover', job: snapshot(job) });
      return remainingPages(job);
    },

    /** Restore persisted jobs for documents still in the library, then resume. */
    async restore() {
      let raw = [];
      try {
        raw = await window.api.bgJobs.read();
      } catch (err) {
        console.error('[bgstudy] could not restore the job queue', err);
      }
      let entries = [];
      try {
        entries = await window.api.listLibrary();
      } catch {
        entries = [];
      }
      const known = new Set(entries.map((entry) => entry.id));
      const jobs = sanitizeJobs(raw)
        .filter((job) => known.has(job.libraryId))
        .map((job) => {
          const entry = entries.find((e) => e.id === job.libraryId);
          return { ...job, name: entry?.name ?? job.name, currentPage: null, ocrPage: null, error: null };
        });
      queue.replaceAll(jobs);
      await persist();
      for (const job of jobs) emit({ kind: 'job-queued', job: snapshot(job) });
      pump().catch((err) => console.error('[bgstudy] pump failed', err));
      return jobs.length;
    },

    /** For tests and debugging. */
    _queue: queue,
  };
}
