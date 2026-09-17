/**
 * Background study: study a PDF's pages without opening it.
 *
 * Jobs queue FIFO and run one page at a time. The background run keeps going
 * even while the document is open in the reader: it shares the serial model
 * lane with the foreground, the page being read is always studied first by
 * the foreground, and results merge both ways — the background flush only
 * ever adds what it studied (never a stale whole-sidecar overwrite), and the
 * foreground folds each finished background page into the open document so
 * its highlights show up live.
 *
 * Results land in the document's sidecar through the same pipeline
 * auto-study uses (a background study target), so opening the document later
 * shows the highlights and cards as if they had been studied on screen.
 */
import { createAutoStudy } from './autostudy.js';
import { openHeadlessPdf } from './bgtext.js';
import { buildAnnotation, buildFlashcard } from './store.js';
import { coveredSubjects } from './dedupe.js';
import { uid } from './util.js';
import { createJobQueue, remainingPages, sanitizeJobs } from './bgsched.js';

/**
 * A study target for a document that was never opened. Annotations,
 * flashcards and ledger entries accumulate in the in-memory sidecar and are
 * flushed to disk after every page, so a crash loses at most the page in
 * flight.
 *
 * The flush is a read-modify-write merge: only the annotations, flashcards
 * and ledger entries this job added are applied to the sidecar as it stands
 * on disk. The reader may be open on the same document (its store writes the
 * sidecar too), and a whole-sidecar overwrite would silently drop whatever
 * the reader saved after this job loaded.
 */
function backgroundTarget({ libraryId, docName, settings, isForegroundStudied }) {
  let sidecar = null;
  // Baselines from load time, so takeDelta only ever returns what this job added.
  const baseAnnotationIds = new Set();
  const baseFlashcardIds = new Set();
  const writtenKeys = new Set(); // autoStudy keys this job recorded since the last flush

  /**
   * What this job added since load (or since the last takeDelta), and reset
   * the baselines so the next call only returns newer items.
   */
  function takeDelta() {
    const annotations = (sidecar?.annotations ?? []).filter(
      (annotation) => !baseAnnotationIds.has(annotation.id)
    );
    const flashcards = (sidecar?.flashcards ?? []).filter((card) => !baseFlashcardIds.has(card.id));
    const studied = {};
    for (const key of writtenKeys) studied[key] = sidecar.autoStudy[key];
    for (const annotation of annotations) baseAnnotationIds.add(annotation.id);
    for (const card of flashcards) baseFlashcardIds.add(card.id);
    writtenKeys.clear();
    return { annotations, flashcards, studied };
  }

  /**
   * Merge this job's additions into the sidecar as it stands on disk, and
   * return them so the caller can forward them (e.g. to the open reader).
   *
   * Flushes run one at a time: onChange is not awaited by the study loop, so
   * two fast pages could otherwise interleave their read-modify-writes and
   * the second write would drop the first page's additions.
   */
  let flushChain = Promise.resolve();
  async function doFlush() {
    if (!sidecar) return { annotations: [], flashcards: [], studied: {} };
    const delta = takeDelta();
    if (!delta.annotations.length && !delta.flashcards.length && !Object.keys(delta.studied).length) {
      return delta;
    }
    const fresh = await window.api.readSidecar(libraryId);
    fresh.autoStudy ??= {};
    fresh.annotations ??= [];
    fresh.flashcards ??= [];
    const haveAnnotations = new Set(fresh.annotations.map((annotation) => annotation.id));
    for (const annotation of delta.annotations) {
      if (haveAnnotations.has(annotation.id)) continue;
      fresh.annotations.push(annotation);
      haveAnnotations.add(annotation.id);
    }
    const haveFlashcards = new Set(fresh.flashcards.map((card) => card.id));
    for (const card of delta.flashcards) {
      if (haveFlashcards.has(card.id)) continue;
      fresh.flashcards.push(card);
      haveFlashcards.add(card.id);
    }
    Object.assign(fresh.autoStudy, delta.studied);
    await window.api.writeSidecar(libraryId, fresh);
    return delta;
  }
  function flush() {
    const run = flushChain.then(doFlush);
    // A failed flush must not wedge the chain for the pages after it.
    flushChain = run.catch(() => {});
    return run;
  }

  return {
    async load(doc = null) {
      sidecar = await window.api.readSidecar(libraryId);
      sidecar.autoStudy ??= {};
      sidecar.annotations ??= [];
      sidecar.flashcards ??= [];
      for (const annotation of sidecar.annotations) baseAnnotationIds.add(annotation.id);
      for (const card of sidecar.flashcards) baseFlashcardIds.add(card.id);
      writtenKeys.clear();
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
    coverage: () =>
      coveredSubjects([
        ...(sidecar?.flashcards ?? []),
        ...(sidecar?.annotations ?? [])
          .filter((annotation) => annotation.tags?.includes('vocab'))
          .map((annotation) => ({ front: annotation.selector?.exact ?? '' })),
      ]),
    isStudied: (key) => {
      const entry = sidecar?.autoStudy?.[key];
      if (entry && !entry.error) return true;
      // The reader may have studied the page after this job loaded: check
      // the live foreground ledger so the same page is never studied twice.
      return Boolean(isForegroundStudied?.(libraryId, key));
    },
    markStudied: (key, info = {}) => {
      sidecar.autoStudy[key] = { ...info, at: new Date().toISOString() };
      writtenKeys.add(key);
    },
    markFailed: (key, { error, label } = {}) => {
      const previous = sidecar.autoStudy[key] ?? {};
      sidecar.autoStudy[key] = {
        label: label ?? previous.label,
        error: String(error ?? 'Unknown error'),
        attempts: (previous.attempts ?? 0) + 1,
        at: new Date().toISOString(),
      };
      writtenKeys.add(key);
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
    /**
     * What this job added since load (or since the last takeDelta). The
     * flush path consumes it; exposed so a future test or caller can
     * inspect the pending delta without writing it.
     */
    takeDelta,
    /** Merge this job's additions into the sidecar on disk; see flush above. */
    flush,
  };
}

export function createBackgroundStudy({ settings, onEvent, openText = openHeadlessPdf, isForegroundStudied = null }) {
  const queue = createJobQueue();
  const cancelled = new Set(); // job ids cancelled while active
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
          .filter((job) => job.status === 'queued' || job.status === 'active')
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
    return cancelled.has(job.id);
  }

  async function runJob(job) {
    const doc = await window.api.loadDocument(job.libraryId);
    if (doc.docType !== 'pdf') throw new Error('Background study only supports PDFs.');
    const target = backgroundTarget({ libraryId: job.libraryId, docName: doc.name, settings, isForegroundStudied });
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
        let delta = null;
        try {
          delta = await target.flush();
        } catch (err) {
          console.error('[bgstudy] sidecar flush failed', err);
        }
        await persist();
        emit({ kind: 'job-progress', job: snapshot(job), delta });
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
        // Nothing to do — or a cancel landed while the document was
        // loading, when stop() would have hit a not-yet-created study and
        // been a silent no-op. Don't enqueue anything: stop() before
        // enqueueAll only stops the first drain pass (a stopped drain resets
        // itself for reuse), so later pages would study anyway. The branch
        // below retires the job from the durable cancelled set.
        outcome = {
          kind: 'study-done',
          totals: { units: 0, vocab: 0, duplicates: 0 },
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

    // Pages the reader studied while the run was in flight count as done:
    // the drain skipped them via the live foreground ledger, but never
    // recorded them on the job.
    for (const page of remainingPages(job)) {
      if (target.isStudied(`page:${page}`) && !job.done.includes(page)) job.done.push(page);
    }

    // A cancel that landed while the document was loading retires the job here:
    // stop() before enqueueAll only stops the first drain pass, so without
    // this branch the pages would study anyway after the cancel.
    if (isGone(job)) {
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
