import test from 'node:test';
import assert from 'node:assert/strict';

import {
  chatCompletion,
  reasoningParam,
  nextBudget,
  looksLikeReasoningRejection,
  createGate,
  backoff,
  ApiError,
  MAX_OUTPUT_BUDGET,
} from '../electron/lib/openrouter.js';

const noSleep = async () => {};

/** A fake OpenRouter that replies from a scripted list and records requests. */
function fakeOpenRouter(replies) {
  const calls = [];
  const queue = [...replies];
  const fetchImpl = async (url, init) => {
    const payload = JSON.parse(init.body);
    calls.push(payload);
    const next = queue.shift() ?? replies[replies.length - 1];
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
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => next };
  };
  return { fetchImpl, calls };
}

const answer = (content, extra = {}) => ({
  model: 'test/model',
  choices: [{ message: { content }, finish_reason: 'stop' }],
  ...extra,
});

const base = {
  apiKey: 'sk-test',
  model: 'test/model',
  messages: [{ role: 'user', content: 'hi' }],
  sleepImpl: noSleep,
};

/* ---------------- the reasoning budget ---------------- */

test('reasoning is disabled by default, because it shares the output budget', () => {
  assert.deepEqual(reasoningParam(undefined), { effort: 'none', exclude: true });
  assert.deepEqual(reasoningParam('none'), { effort: 'none', exclude: true });
  assert.deepEqual(reasoningParam('low'), { effort: 'low', exclude: true });
  assert.equal(reasoningParam('default'), null, 'default means: send nothing');
});

test('the request tells OpenRouter not to spend the budget thinking', async () => {
  const { fetchImpl, calls } = fakeOpenRouter([answer('{"ok":true}')]);
  await chatCompletion({ ...base, fetchImpl });
  assert.deepEqual(calls[0].reasoning, { effort: 'none', exclude: true });
  assert.equal(calls[0].max_tokens, 1600);
});

test('"default" sends no reasoning parameter at all', async () => {
  const { fetchImpl, calls } = fakeOpenRouter([answer('hello')]);
  await chatCompletion({ ...base, reasoningEffort: 'default', fetchImpl });
  assert.equal('reasoning' in calls[0], false);
});

test('a reply that spent its whole budget thinking is retried with a bigger one', async () => {
  const exhausted = {
    model: 'deepseek/v4-flash',
    choices: [{ message: { content: '' }, finish_reason: 'length' }],
    usage: { completion_tokens_details: { reasoning_tokens: 2999 } },
  };
  const { fetchImpl, calls } = fakeOpenRouter([exhausted, answer('{"vocabulary":[]}')]);

  const result = await chatCompletion({ ...base, maxTokens: 3000, fetchImpl });

  assert.equal(result.text, '{"vocabulary":[]}');
  assert.equal(calls.length, 2, 'retried rather than failing');
  assert.ok(calls[1].max_tokens > calls[0].max_tokens, `budget grew: ${calls[0].max_tokens} -> ${calls[1].max_tokens}`);
  assert.deepEqual(calls[1].reasoning, { effort: 'none', exclude: true });
});

test('budget growth is bounded and monotonic', () => {
  assert.ok(nextBudget(3000) > 3000);
  assert.equal(nextBudget(MAX_OUTPUT_BUDGET), MAX_OUTPUT_BUDGET);
  assert.ok(nextBudget(100) >= 2000, 'a tiny budget jumps to something usable');
  assert.ok(nextBudget(12000) <= MAX_OUTPUT_BUDGET);
});

test('when even the larger budget is exhausted, the error explains the real cause', async () => {
  const exhausted = {
    model: 'deepseek/v4-flash',
    choices: [{ message: { content: '' }, finish_reason: 'length' }],
    usage: { completion_tokens_details: { reasoning_tokens: 7900 } },
  };
  const { fetchImpl, calls } = fakeOpenRouter([exhausted, exhausted]);

  await assert.rejects(
    () => chatCompletion({ ...base, maxTokens: 3000, fetchImpl }),
    (err) => {
      assert.ok(err instanceof ApiError);
      assert.match(err.message, /reasoning and the answer share one budget/i);
      assert.match(err.message, /7900/, 'says how much went on reasoning');
      assert.match(err.message, /Model thinking.*Off/i, 'points at the setting that fixes it');
      assert.doesNotMatch(err.message, /bigger model|larger model/i, 'never advises upgrading — it does not help');
      return true;
    }
  );
  assert.equal(calls.length, 2, 'tries exactly once more, then stops');
});

test('a provider that rejects the reasoning parameter is retried without it', async () => {
  const { fetchImpl, calls } = fakeOpenRouter([
    { status: 400, message: 'Unsupported parameter: reasoning.effort' },
    answer('fine without it'),
  ]);

  const result = await chatCompletion({ ...base, fetchImpl });

  assert.equal(result.text, 'fine without it');
  assert.equal(calls.length, 2);
  assert.ok(calls[0].reasoning, 'first attempt asked for no thinking');
  assert.equal('reasoning' in calls[1], false, 'second attempt dropped the parameter');
});

test('an unrelated 400 is not retried', async () => {
  const { fetchImpl, calls } = fakeOpenRouter([{ status: 400, message: 'context length exceeded' }]);
  await assert.rejects(() => chatCompletion({ ...base, fetchImpl }), /context length exceeded/);
  assert.equal(calls.length, 1);
});

test('reasoning-rejection detection is narrow', () => {
  assert.ok(looksLikeReasoningRejection('Unsupported parameter: reasoning.effort'));
  assert.ok(looksLikeReasoningRejection('this model does not support thinking'));
  assert.equal(looksLikeReasoningRejection('context length exceeded'), false);
  assert.equal(looksLikeReasoningRejection(''), false);
});

/* ---------------- transport behaviour ---------------- */

test('429 and 5xx are retried, 4xx is not', async () => {
  const rateLimited = fakeOpenRouter([{ status: 429 }, { status: 503 }, answer('made it')]);
  const result = await chatCompletion({ ...base, fetchImpl: rateLimited.fetchImpl });
  assert.equal(result.text, 'made it');
  assert.equal(rateLimited.calls.length, 3);

  const unauthorized = fakeOpenRouter([{ status: 401 }]);
  await assert.rejects(
    () => chatCompletion({ ...base, fetchImpl: unauthorized.fetchImpl }),
    /rejected the API key/
  );
  assert.equal(unauthorized.calls.length, 1);
});

test('retries give up rather than looping forever', async () => {
  const { fetchImpl, calls } = fakeOpenRouter([{ status: 500 }]);
  await assert.rejects(() => chatCompletion({ ...base, fetchImpl }), /OpenRouter error 500/);
  assert.equal(calls.length, 3, 'MAX_ATTEMPTS, then stop');
});

test('a request that never answers is aborted, not awaited forever', async () => {
  const fetchImpl = (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });

  const started = Date.now();
  await assert.rejects(
    () => chatCompletion({ ...base, timeoutMs: 40, attempts: 1, fetchImpl, sleepImpl: noSleep }),
    /did not respond within/
  );
  assert.ok(Date.now() - started < 3000, 'returned promptly');
});

test('an empty answer that is not a budget problem says so plainly', async () => {
  const { fetchImpl } = fakeOpenRouter([
    { model: 'test/model', choices: [{ message: { content: '' }, finish_reason: 'stop' }] },
  ]);
  await assert.rejects(() => chatCompletion({ ...base, fetchImpl }), /empty response.*finish_reason: stop/);
});

test('a missing API key fails before any request is made', async () => {
  const { fetchImpl, calls } = fakeOpenRouter([answer('x')]);
  await assert.rejects(() => chatCompletion({ ...base, apiKey: '', fetchImpl }), /No OpenRouter API key/);
  assert.equal(calls.length, 0);
});

test('array-shaped content is joined', async () => {
  const { fetchImpl } = fakeOpenRouter([
    {
      model: 'test/model',
      choices: [{ message: { content: [{ text: 'part one ' }, { text: 'part two' }] }, finish_reason: 'stop' }],
    },
  ]);
  const result = await chatCompletion({ ...base, fetchImpl });
  assert.equal(result.text, 'part one part two');
});

/* ---------------- pacing ---------------- */

test('the gate runs requests one at a time, in order', async () => {
  const gate = createGate({ minGapMs: 0, sleepImpl: noSleep });
  const events = [];
  const task = (name, ms) => () =>
    new Promise((resolve) => {
      events.push(`start:${name}`);
      setTimeout(() => {
        events.push(`end:${name}`);
        resolve(name);
      }, ms);
    });

  const all = Promise.all([gate(task('a', 30)), gate(task('b', 5)), gate(task('c', 1))]);
  assert.deepEqual(await all, ['a', 'b', 'c']);
  assert.deepEqual(events, ['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
});

test('a failed request does not poison the gate', async () => {
  const gate = createGate({ minGapMs: 0, sleepImpl: noSleep });
  await assert.rejects(() => gate(async () => { throw new Error('nope'); }));
  assert.equal(await gate(async () => 'still works'), 'still works');
});

test('backoff grows and is capped', () => {
  assert.ok(backoff(1) < backoff(2));
  assert.ok(backoff(2) < backoff(3));
  assert.ok(backoff(99) <= 20000);
});

/* ---------------- web-search plugin ---------------- */

test('plugins are sent as a top-level body field when provided', async () => {
  const { fetchImpl, calls } = fakeOpenRouter([answer('hello')]);
  await chatCompletion({ ...base, fetchImpl, plugins: [{ id: 'web', max_results: 5 }] });
  assert.deepEqual(calls[0].plugins, [{ id: 'web', max_results: 5 }]);
});

test('no plugins field is sent by default', async () => {
  const { fetchImpl, calls } = fakeOpenRouter([answer('hello')]);
  await chatCompletion({ ...base, fetchImpl });
  assert.equal('plugins' in calls[0], false);
});

test('the budget retry keeps the plugins on the second attempt', async () => {
  const exhausted = {
    model: 'test/model',
    choices: [{ message: { content: '' }, finish_reason: 'length' }],
  };
  const { fetchImpl, calls } = fakeOpenRouter([exhausted, answer('ok')]);
  await chatCompletion({ ...base, maxTokens: 3000, fetchImpl, plugins: [{ id: 'web' }] });
  assert.deepEqual(calls[1].plugins, [{ id: 'web' }]);
});

test('url_citation annotations are returned for the caller to link', async () => {
  const annotations = [
    { type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Example A' } },
  ];
  const { fetchImpl } = fakeOpenRouter([
    {
      model: 'test/model',
      choices: [{ message: { content: 'see [Example](https://example.com/a)', annotations }, finish_reason: 'stop' }],
    },
  ]);
  const result = await chatCompletion({ ...base, fetchImpl });
  assert.deepEqual(result.annotations, annotations);
});

test('annotations are null when the response carries none', async () => {
  const { fetchImpl } = fakeOpenRouter([answer('plain')]);
  const result = await chatCompletion({ ...base, fetchImpl });
  assert.equal(result.annotations, null);
});
