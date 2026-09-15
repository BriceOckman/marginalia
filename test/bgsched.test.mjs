import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createJobQueue,
  clampPageRange,
  remainingPages,
  shouldYieldToAutoStudy,
  firstUnstudiedPage,
  lastUnstudiedPage,
  sanitizeJobs,
} from '../src/bgsched.js';

function job(overrides = {}) {
  return {
    id: 'job-1',
    libraryId: 'lib-1',
    name: 'paper.pdf',
    from: 1,
    to: 10,
    done: [],
    status: 'queued',
    createdAt: '2026-09-15T00:00:00.000Z',
    ...overrides,
  };
}

test('jobs run in the order they were queued', () => {
  const queue = createJobQueue();
  queue.add(job({ id: 'a' }));
  queue.add(job({ id: 'b' }));
  queue.add(job({ id: 'c' }));
  assert.equal(queue.nextQueued().id, 'a');
  queue.get('a').status = 'active';
  assert.equal(queue.nextQueued().id, 'b');
  queue.remove('a');
  queue.remove('b');
  assert.equal(queue.nextQueued().id, 'c');
});

test('liveFor finds queued/active/paused jobs but not finished ones', () => {
  const queue = createJobQueue();
  queue.add(job({ id: 'a', libraryId: 'x', status: 'done' }));
  assert.equal(queue.liveFor('x'), null);
  const live = job({ id: 'b', libraryId: 'x', status: 'paused' });
  queue.add(live);
  assert.equal(queue.liveFor('x'), live);
  assert.equal(queue.liveFor('other'), null);
});

test('clampPageRange accepts a valid range and clamps the end', () => {
  assert.deepEqual(clampPageRange(3, 8, 20), { from: 3, to: 8 });
  assert.deepEqual(clampPageRange(3, 99, 20), { from: 3, to: 20 });
  assert.deepEqual(clampPageRange('2', '5', 20), { from: 2, to: 5 });
});

test('clampPageRange rejects nonsense with a readable message', () => {
  assert.throws(() => clampPageRange(8, 3, 20), /first page must come before/);
  assert.throws(() => clampPageRange(0, 5, 20), /start at 1/);
  assert.throws(() => clampPageRange(25, 30, 20), /only 20 pages/);
  assert.throws(() => clampPageRange('a', 5, 20), /two numbers/);
});

test('remainingPages skips finished pages, in order', () => {
  assert.deepEqual(remainingPages(job({ from: 1, to: 4, done: [2, 4] })), [1, 3]);
  assert.deepEqual(remainingPages(job({ from: 1, to: 2, done: [1, 2] })), []);
});

test('background yields whenever auto-study is running or holding pages', () => {
  assert.equal(shouldYieldToAutoStudy({ running: true, pending: 0 }), true);
  assert.equal(shouldYieldToAutoStudy({ running: false, pending: 3 }), true);
  assert.equal(shouldYieldToAutoStudy({ running: false, pending: 0 }), false);
});

test('first/last unstudied page bound the dialog default', () => {
  const studied = new Set(['page:1', 'page:2', 'page:5']);
  const isStudied = (key) => studied.has(key);
  assert.equal(firstUnstudiedPage(1, 5, isStudied), 3);
  assert.equal(lastUnstudiedPage(1, 5, isStudied), 4);
  assert.equal(firstUnstudiedPage(1, 2, isStudied), null);
  assert.equal(lastUnstudiedPage(1, 2, isStudied), null);
});

test('sanitizeJobs keeps only well-formed live jobs, reset to queued', () => {
  const restored = sanitizeJobs([
    job({ id: 'ok', status: 'active', done: [1, 99, 'x'] }),
    job({ id: 'bad-range', from: 9, to: 3 }),
    { id: 42, libraryId: 'x' },
    null,
    'nope',
  ]);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, 'ok');
  assert.equal(restored[0].status, 'queued');
  assert.deepEqual(restored[0].done, [1]);
  assert.deepEqual(sanitizeJobs(null), []);
  assert.deepEqual(sanitizeJobs({}), []);
});
