/**
 * Pure background-study scheduling: the job queue, page-range math, and the
 * preemption predicate. No DOM, no IPC, no pdf.js — unit-testable with
 * node:test. The orchestrator in bgstudy.js owns the runtime state and calls
 * into these helpers.
 *
 * A job: {
 *   id, libraryId, name,
 *   from, to,            // 1-based inclusive page range
 *   done: number[],      // pages finished (persisted)
 *   status,              // queued | active | paused | done | failed | cancelled
 *   createdAt, error?,
 * }
 */

export function createJobQueue() {
  const jobs = [];
  return {
    add(job) {
      jobs.push(job);
      return job;
    },
    all() {
      return [...jobs];
    },
    get(id) {
      return jobs.find((job) => job.id === id) ?? null;
    },
    remove(id) {
      const at = jobs.findIndex((job) => job.id === id);
      if (at < 0) return null;
      return jobs.splice(at, 1)[0];
    },
    /** The next job to work, in the order jobs were queued. */
    nextQueued() {
      return jobs.find((job) => job.status === 'queued') ?? null;
    },
    /** A live (queued/active/paused) job for this document, if any. */
    liveFor(libraryId) {
      return (
        jobs.find(
          (job) =>
            job.libraryId === libraryId &&
            (job.status === 'queued' || job.status === 'active' || job.status === 'paused')
        ) ?? null
      );
    },
    replaceAll(next) {
      jobs.length = 0;
      jobs.push(...next);
    },
  };
}

/**
 * Clamp a requested page range to [1, pageCount]. Throws with a
 * human-readable message when the request makes no sense.
 */
export function clampPageRange(from, to, pageCount) {
  const first = Math.floor(Number(from));
  const last = Math.floor(Number(to));
  if (!Number.isFinite(first) || !Number.isFinite(last)) {
    throw new Error('The page range must be two numbers.');
  }
  if (first < 1 || last < 1) throw new Error('Pages start at 1.');
  if (first > last) throw new Error('The first page must come before the last page.');
  if (first > pageCount) throw new Error(`This document has only ${pageCount} pages.`);
  return { from: first, to: Math.min(last, pageCount) };
}

/** Pages in the job's range that aren't finished yet, in order. */
export function remainingPages(job) {
  const done = new Set(job.done ?? []);
  const out = [];
  for (let page = job.from; page <= job.to; page += 1) {
    if (!done.has(page)) out.push(page);
  }
  return out;
}

/**
 * Background work yields whenever auto-study is doing anything at all —
 * running a page or holding queued pages. The background loop checks this
 * between pages, so the page in flight always wraps up before yielding.
 */
export function shouldYieldToAutoStudy({ running, pending }) {
  return Boolean(running) || Number(pending) > 0;
}

/** First page in [from, to] not in the studied set, or null when all are done. */
export function firstUnstudiedPage(from, to, isStudiedKey) {
  for (let page = from; page <= to; page += 1) {
    if (!isStudiedKey(`page:${page}`)) return page;
  }
  return null;
}

/** Last page in [from, to] not in the studied set, or null when all are done. */
export function lastUnstudiedPage(from, to, isStudiedKey) {
  for (let page = to; page >= from; page -= 1) {
    if (!isStudiedKey(`page:${page}`)) return page;
  }
  return null;
}

/** Keep only well-formed jobs when restoring from disk. */
export function sanitizeJobs(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const job of raw) {
    if (!job || typeof job !== 'object') continue;
    const { id, libraryId, name, from, to, done, status, createdAt, error } = job;
    if (typeof id !== 'string' || typeof libraryId !== 'string') continue;
    const f = Math.floor(Number(from));
    const t = Math.floor(Number(to));
    if (!Number.isFinite(f) || !Number.isFinite(t) || f < 1 || f > t) continue;
    if (!['queued', 'active', 'paused'].includes(status)) continue;
    out.push({
      id,
      libraryId,
      name: typeof name === 'string' ? name : 'Untitled',
      from: f,
      to: t,
      done: Array.isArray(done) ? done.filter((p) => Number.isInteger(p) && p >= f && p <= t) : [],
      status: 'queued', // a restored job always restarts as queued
      createdAt: typeof createdAt === 'string' ? createdAt : new Date().toISOString(),
      error: typeof error === 'string' ? error : undefined,
    });
  }
  return out;
}
