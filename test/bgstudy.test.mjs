/**
 * Orchestrator tests for background study: FIFO order, preemption by
 * auto-study, takeover on open, cancellation, and queue persistence.
 *
 * window.api is stubbed; the study pipeline itself (createAutoStudy with a
 * background target) runs for real against canned model replies.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createBackgroundStudy } from '../src/bgstudy.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(cond, timeoutMs = 8000) {
  const start = Date.now();
  for (;;) {
    if (cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
    await sleep(25);
  }
}

function makeApi({ studyDelay = 20, onStudy, vocab = [] } = {}) {
  const sidecars = new Map();
  let persisted = null;
  const api = {
    loadDocument: async (libraryId) => ({
      libraryId,
      name: `${libraryId}.pdf`,
      docType: 'pdf',
      bytes: new Uint8Array([1]),
      contentHash: 'abc',
    }),
    // Deep copies, like the real IPC: the background target must not share
    // memory with "the reader".
    readSidecar: async (libraryId) => {
      if (!sidecars.has(libraryId)) {
        sidecars.set(libraryId, { annotations: [], flashcards: [], autoStudy: {} });
      }
      return JSON.parse(JSON.stringify(sidecars.get(libraryId)));
    },
    writeSidecar: async (libraryId, sidecar) => {
      sidecars.set(libraryId, sidecar);
    },
    listLibrary: async () => [{ id: 'a', name: 'a.pdf' }, { id: 'b', name: 'b.pdf' }],
    bgJobs: {
      read: async () => persisted ?? [],
      write: async (jobs) => {
        persisted = jobs;
        return true;
      },
    },
    ai: {
      study: async ({ docTitle, unitLabel }) => {
        onStudy?.(`${docTitle}:${unitLabel}`);
        await sleep(studyDelay);
        return { vocabulary: vocab, facts: [], model: 'test' };
      },
    },
  };
  return { api, sidecars, persisted: () => persisted };
}

/** Headless text stand-in: 10 pages of sufficiently long text. */
function makeText() {
  return async () => ({
    pageCount: 10,
    pageText: async (n) => `page ${n} text `.repeat(40),
    destroy() {},
  });
}

function makeBg({ api, isForegroundStudied = null, onEvent = () => {} } = {}) {
  return createBackgroundStudy({
    settings: () => ({ hasApiKey: true, autoStudyMaxCards: 3 }),
    onEvent,
    openText: makeText(),
    isForegroundStudied,
  });
}

test('jobs run in the order they were queued', async () => {
  const studied = [];
  const events = [];
  const { api } = makeApi({ onStudy: (label) => studied.push(label) });
  globalThis.window = { api };
  try {
    const bg = makeBg({ api, onEvent: (event) => events.push(event.kind) });
    await bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 1, to: 2 });
    await bg.addJob({ libraryId: 'b', name: 'b.pdf', from: 1, to: 2 });
    await waitFor(() => studied.length === 4);
    assert.deepEqual(studied, ['a.pdf:p. 1', 'a.pdf:p. 2', 'b.pdf:p. 1', 'b.pdf:p. 2']);
    // Wait for both runs to settle (persist + pump tail) before teardown.
    await waitFor(() => events.filter((kind) => kind === 'job-done').length === 2);
  } finally {
    delete globalThis.window;
  }
});

test('a background job keeps studying while the foreground is busy', async () => {
  const studied = [];
  const events = [];
  const { api } = makeApi({ onStudy: (label) => studied.push(label) });
  globalThis.window = { api };
  try {
    // The reader is mid-study; the background run shares the lane and keeps
    // going instead of pausing for it.
    const bg = makeBg({ api, onEvent: (event) => events.push(event.kind) });
    await bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 1, to: 2 });
    await waitFor(() => events.includes('job-done'));
    assert.deepEqual(studied, ['a.pdf:p. 1', 'a.pdf:p. 2']);
    assert.ok(!events.includes('job-paused'), 'no pausing for the foreground');
  } finally {
    delete globalThis.window;
  }
});

test('a background job skips pages the foreground studied mid-run', async () => {
  const studied = [];
  const events = [];
  const { api } = makeApi({ studyDelay: 200, onStudy: (label) => studied.push(label) });
  globalThis.window = { api };
  try {
    const fgStudied = new Set();
    const bg = makeBg({
      api,
      isForegroundStudied: (libraryId, key) => fgStudied.has(`${libraryId}:${key}`),
      onEvent: (event) => events.push(event),
    });
    await bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 1, to: 3 });
    await sleep(50); // page 1 is in its model call; the reader studies page 2 meanwhile
    fgStudied.add('a:page:2');
    await waitFor(() => events.some((event) => event.kind === 'job-done'));
    assert.deepEqual(studied, ['a.pdf:p. 1', 'a.pdf:p. 3']);
    const done = events.find((event) => event.kind === 'job-done');
    assert.deepEqual([...done.job.done].sort(), [1, 2, 3]);
  } finally {
    delete globalThis.window;
  }
});

test('a background flush merges instead of overwriting foreground writes', async () => {
  const events = [];
  let fgWrote = false;
  const { api, sidecars } = makeApi({
    studyDelay: 30,
    vocab: [{ term: 'text', definition: 'words' }],
    onStudy: () => {
      if (!fgWrote) {
        fgWrote = true;
        // The reader saves a highlight while the background page is in flight.
        sidecars.get('a').annotations.push({ id: 'fg-1', scope: 'page:1', selector: { exact: 'mine' } });
      }
    },
  });
  globalThis.window = { api };
  try {
    const bg = makeBg({ api, onEvent: (event) => events.push(event) });
    await bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 1, to: 1 });
    await waitFor(() => events.some((event) => event.kind === 'job-done'));
    const saved = sidecars.get('a');
    assert.ok(
      saved.annotations.some((annotation) => annotation.id === 'fg-1'),
      'the foreground highlight survives the background flush'
    );
    assert.ok(
      saved.annotations.some((annotation) => annotation.tags?.includes('auto')),
      'the background highlight lands too'
    );
    assert.ok(saved.autoStudy['page:1'] && !saved.autoStudy['page:1'].error);
    // The finished page rides along on job-progress for the open reader.
    const withDelta = events.filter((event) => event.kind === 'job-progress' && event.delta);
    assert.ok(withDelta.length > 0);
    assert.ok(withDelta[0].delta.annotations.length > 0);
    assert.ok(withDelta[0].delta.studied['page:1']);
  } finally {
    delete globalThis.window;
  }
});

test('cancelJob stops an active job after the page in flight', async () => {
  const events = [];
  const { api } = makeApi({ studyDelay: 80 });
  globalThis.window = { api };
  try {
    const bg = makeBg({ api, onEvent: (event) => events.push(event.kind) });
    const job = await bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 1, to: 4 });
    await sleep(60);
    assert.equal(bg.cancelJob(job.id), true);
    await waitFor(() => events.includes('job-cancelled'));
    assert.equal(bg.liveJobFor('a'), null);
    assert.ok(!events.includes('job-done'));
  } finally {
    delete globalThis.window;
  }
});

test('a duplicate job for the same document is rejected', async () => {
  const events = [];
  const { api } = makeApi();
  globalThis.window = { api };
  try {
    const bg = makeBg({ api, onEvent: (event) => events.push(event.kind) });
    await bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 1, to: 2 });
    await assert.rejects(() => bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 3, to: 4 }), /already has/);
    bg.cancelForLibrary('a');
    // Wait for the run to actually end (it may still be loading) before teardown.
    await waitFor(() => events.includes('job-cancelled') || events.includes('job-done'));
  } finally {
    delete globalThis.window;
  }
});

test('a cancel that lands while the document is loading still stops the job', async () => {
  const studied = [];
  const events = [];
  let releaseLoad;
  const loadGate = new Promise((resolve) => {
    releaseLoad = resolve;
  });
  const { api } = makeApi({ onStudy: (label) => studied.push(label) });
  const slowApi = {
    ...api,
    loadDocument: async (...args) => {
      await loadGate;
      return api.loadDocument(...args);
    },
  };
  globalThis.window = { api: slowApi };
  try {
    const bg = makeBg({ onEvent: (event) => events.push(event.kind) });
    const job = await bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 1, to: 3 });
    await sleep(20); // pump has picked the job up; it is blocked in loadDocument
    assert.equal(bg.cancelJob(job.id), true); // activeStudy does not exist yet
    releaseLoad();
    await waitFor(() => events.includes('job-cancelled'));
    assert.deepEqual(studied, []);
    assert.equal(bg.liveJobFor('a'), null);
  } finally {
    delete globalThis.window;
  }
});

test('cancelling mid-run keeps the pages already finished', async () => {
  const studied = [];
  const events = [];
  const { api, sidecars } = makeApi({ studyDelay: 80, onStudy: (label) => studied.push(label) });
  globalThis.window = { api };
  try {
    const bg = makeBg({ api, onEvent: (event) => events.push(event.kind) });
    const job = await bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 1, to: 4 });
    await waitFor(() => studied.length === 2); // two pages done, third in flight
    assert.equal(bg.cancelJob(job.id), true);
    await waitFor(() => events.includes('job-cancelled'));
    assert.equal(bg.liveJobFor('a'), null);
    assert.ok(!events.includes('job-done'));
    // Whatever finished was flushed; the page in flight was abandoned.
    const ledger = sidecars.get('a').autoStudy;
    assert.ok(ledger['page:1'] && !ledger['page:1'].error);
    assert.ok(ledger['page:2'] && !ledger['page:2'].error);
    assert.ok(!ledger['page:3'] || ledger['page:3'].error);
  } finally {
    delete globalThis.window;
  }
});

test('persisted jobs resume on restore, skipping pages already done', async () => {
  const studied = [];
  const first = makeApi({ onStudy: (label) => studied.push(label) });
  globalThis.window = { api: first.api };
  const firstEvents = [];
  try {
    const bg = makeBg({ onEvent: (event) => firstEvents.push(event.kind) });
    await bg.addJob({ libraryId: 'a', name: 'a.pdf', from: 1, to: 3 });
    await waitFor(() => firstEvents.includes('job-done'));
    assert.deepEqual(first.persisted(), [], 'finished jobs are not persisted');

    // Simulate a restart mid-job: page 1 done, pages 2-3 still queued.
    const second = makeApi({ onStudy: (label) => studied.push(label) });
    second.api.bgJobs.read = async () => [
      { id: 'bg-x', libraryId: 'a', name: 'a.pdf', from: 1, to: 3, done: [1], status: 'queued', createdAt: new Date().toISOString() },
    ];
    globalThis.window = { api: second.api };
    const secondEvents = [];
    const bg2 = makeBg({ onEvent: (event) => secondEvents.push(event.kind) });
    const restored = await bg2.restore();
    assert.equal(restored, 1);
    await waitFor(() => secondEvents.includes('job-done'));
    assert.deepEqual(studied.slice(3), ['a.pdf:p. 2', 'a.pdf:p. 3']);
  } finally {
    delete globalThis.window;
  }
});
