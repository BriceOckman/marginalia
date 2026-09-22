import test from 'node:test';
import assert from 'node:assert/strict';

import {
  streamChatCompletion,
  ApiError,
  MAX_OUTPUT_BUDGET,
} from '../electron/lib/openrouter.js';

const noSleep = async () => {};
const noGate = (fn) => fn();

const base = {
  apiKey: 'k',
  model: 'test/model',
  messages: [{ role: 'user', content: 'hi' }],
  sleepImpl: noSleep,
  gate: noGate,
};

/** SSE body as an async iterable of chunks, like fetch's res.body. */
async function* chunks(list) {
  for (const chunk of list) yield chunk;
}

const sseEvent = (payload) => `data: ${JSON.stringify(payload)}\n\n`;

/** A fake fetch whose scripted replies are either SSE chunk lists or errors. */
function fakeStreamFetch(replies) {
  const calls = [];
  const queue = [...replies];
  const fetchImpl = async (url, init) => {
    calls.push(JSON.parse(init.body));
    const next = queue.shift() ?? replies[replies.length - 1];
    if (next instanceof Error) throw next;
    if (next.status && next.status >= 400) {
      return {
        ok: false,
        status: next.status,
        statusText: 'error',
        headers: { get: () => null },
        json: async () => ({ error: { message: next.message ?? 'boom' } }),
        text: async () => next.message ?? 'boom',
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: chunks(next),
    };
  };
  return { fetchImpl, calls };
}

async function collect(gen) {
  const tokens = [];
  let done = null;
  for await (const event of gen) {
    if (event.type === 'token') tokens.push(event.text);
    else if (event.type === 'done') done = event;
  }
  return { tokens, done };
}

const tokenEvent = (content, extra = {}) =>
  sseEvent({ choices: [{ delta: { content }, finish_reason: null }], ...extra });

/* ---------------- token streaming ---------------- */

test('streams content deltas live and assembles the full text', async () => {
  // Chunks split mid-line and mid-JSON, the way TCP does.
  const raw = [
    tokenEvent('Hello'),
    tokenEvent(' world'),
    sseEvent({ model: 'test/model-served', choices: [{ delta: {}, finish_reason: 'stop' }] }),
    'data: [DONE]\n\n',
  ];
  const splitAt = [raw[0].slice(0, 17), raw[0].slice(17) + raw[1].slice(0, 9), raw[1].slice(9) + raw[2], raw[3]];
  const { fetchImpl, calls } = fakeStreamFetch([splitAt]);

  const { tokens, done } = await collect(streamChatCompletion({ ...base, fetchImpl }));

  assert.deepEqual(tokens, ['Hello', ' world']);
  assert.equal(done.text, 'Hello world');
  assert.equal(done.model, 'test/model-served');
  assert.equal(done.finishReason, 'stop');
  assert.equal(calls[0].stream, true, 'asks OpenRouter for SSE');
  assert.deepEqual(calls[0].stream_options, { include_usage: true });
  assert.deepEqual(calls[0].reasoning, { effort: 'none', exclude: true });
});

test('a trailing usage event lands on the done event', async () => {
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  const { fetchImpl } = fakeStreamFetch([
    [tokenEvent('Hi'), sseEvent({ usage, choices: [] }), 'data: [DONE]\n\n'],
  ]);
  const { done } = await collect(streamChatCompletion({ ...base, fetchImpl }));
  assert.equal(done.text, 'Hi');
  assert.deepEqual(done.usage, usage);
});

test('reasoning deltas are dropped, never yielded as tokens', async () => {
  const { fetchImpl } = fakeStreamFetch([
    [
      sseEvent({ choices: [{ delta: { reasoning: 'hmm, thinking' } }] }),
      tokenEvent('answer'),
      'data: [DONE]\n\n',
    ],
  ]);
  const { tokens, done } = await collect(streamChatCompletion({ ...base, fetchImpl }));
  assert.deepEqual(tokens, ['answer']);
  assert.equal(done.text, 'answer');
});

test('missing API key fails before any request', async () => {
  const { fetchImpl, calls } = fakeStreamFetch([[]]);
  await assert.rejects(
    collect(streamChatCompletion({ ...base, apiKey: '', fetchImpl })),
    (err) => err instanceof ApiError && /API key/.test(err.message)
  );
  assert.equal(calls.length, 0);
});

/* ---------------- retries before the first token ---------------- */

test('a 429 before streaming retries and then streams', async () => {
  const { fetchImpl, calls } = fakeStreamFetch([
    { status: 429, message: 'rate limited' },
    [tokenEvent('recovered'), 'data: [DONE]\n\n'],
  ]);
  const { done } = await collect(streamChatCompletion({ ...base, fetchImpl }));
  assert.equal(done.text, 'recovered');
  assert.equal(calls.length, 2);
});

test('a 401 before streaming throws the friendly key message', async () => {
  const { fetchImpl } = fakeStreamFetch([{ status: 401, message: 'bad key' }]);
  await assert.rejects(
    collect(streamChatCompletion({ ...base, fetchImpl })),
    (err) => err instanceof ApiError && /rejected the API key/.test(err.message)
  );
});

test('a provider rejecting the reasoning parameter is retried without it', async () => {
  const { fetchImpl, calls } = fakeStreamFetch([
    { status: 400, message: 'reasoning.effort is not supported' },
    [tokenEvent('plain'), 'data: [DONE]\n\n'],
  ]);
  const { done } = await collect(streamChatCompletion({ ...base, fetchImpl }));
  assert.equal(done.text, 'plain');
  assert.equal(calls.length, 2);
  assert.ok('reasoning' in calls[0], 'first attempt carries reasoning');
  assert.ok(!('reasoning' in calls[1]), 'retry drops the reasoning parameter');
});

test('a network failure before streaming retries, then gives up with the last error', async () => {
  const { fetchImpl, calls } = fakeStreamFetch([
    new Error('socket hang up'),
    new Error('socket hang up'),
    new Error('socket hang up'),
  ]);
  await assert.rejects(
    collect(streamChatCompletion({ ...base, fetchImpl })),
    (err) => err instanceof ApiError && /Could not reach OpenRouter/.test(err.message)
  );
  assert.equal(calls.length, 3, 'bounded attempts');
});

/* ---------------- mid-stream failures ---------------- */

test('a mid-stream failure throws with the partial text attached', async () => {
  async function* flaky() {
    yield tokenEvent('He');
    yield tokenEvent('llo');
    throw new Error('connection reset');
  }
  const fetchImpl = async () => ({ ok: true, status: 200, headers: { get: () => null }, body: flaky() });
  const gen = streamChatCompletion({ ...base, fetchImpl });
  const tokens = [];
  const err = await (async () => {
    try {
      for await (const event of gen) {
        if (event.type === 'token') tokens.push(event.text);
      }
      return null;
    } catch (e) {
      return e;
    }
  })();
  assert.deepEqual(tokens, ['He', 'llo'], 'tokens before the break still arrive');
  assert.ok(err instanceof ApiError);
  assert.equal(err.partial, 'Hello', 'caller can keep the partial answer');
});

test('a timeout aborts the stream and reports the timeout, not a network error', async () => {
  // Hangs like a stalled provider, but honors the abort signal like fetch.
  const fetchImpl = (url, init) =>
    new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () =>
        reject(new DOMException('The operation was aborted.', 'AbortError'))
      );
    });
  await assert.rejects(
    collect(streamChatCompletion({ ...base, fetchImpl, timeoutMs: 50 })),
    (err) => err instanceof ApiError && /did not respond within/.test(err.message)
  );
});

test('an already-aborted signal fails fast with AbortError', async () => {
  const controller = new AbortController();
  controller.abort();
  const { fetchImpl, calls } = fakeStreamFetch([[tokenEvent('nope')]]);
  await assert.rejects(
    collect(streamChatCompletion({ ...base, fetchImpl, signal: controller.signal })),
    (err) => err?.name === 'AbortError'
  );
  assert.equal(calls.length, 0, 'no request is started');
});

test('an empty non-length reply surfaces an error instead of an empty answer', async () => {
  const { fetchImpl } = fakeStreamFetch([
    [sseEvent({ choices: [{ delta: {}, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'],
  ]);
  await assert.rejects(
    collect(streamChatCompletion({ ...base, fetchImpl })),
    (err) => err instanceof ApiError && /empty response/.test(err.message)
  );
});

test('an empty length-cutoff reply retries once with a bigger budget', async () => {
  const { fetchImpl, calls } = fakeStreamFetch([
    [sseEvent({ choices: [{ delta: {}, finish_reason: 'length' }] }), 'data: [DONE]\n\n'],
    [tokenEvent('second try'), 'data: [DONE]\n\n'],
  ]);
  const { tokens, done } = await collect(
    streamChatCompletion({ ...base, fetchImpl, maxTokens: 1600 })
  );
  assert.deepEqual(tokens, ['second try'], 'the empty attempt yields nothing');
  assert.equal(done.text, 'second try');
  assert.equal(calls.length, 2);
  assert.ok(calls[1].max_tokens > calls[0].max_tokens, 'budget grows');
  assert.ok(calls[1].max_tokens <= MAX_OUTPUT_BUDGET, 'budget stays capped');
});
