/**
 * OpenRouter transport: one place for timeouts, retries, request pacing and
 * the reasoning-budget handling that the rest of the app depends on.
 *
 * Deliberately free of Electron imports and taking `fetchImpl`/`sleepImpl`,
 * so every failure path here can be unit-tested. This is the code that has
 * caused the most trouble in practice, so it is the code most worth testing.
 */

export const OPENROUTER = 'https://openrouter.ai/api/v1';
export const DEFAULT_TIMEOUT_MS = 120000;
export const MAX_ATTEMPTS = 3;
export const MIN_GAP_MS = 400;
export const MAX_OUTPUT_BUDGET = 16000;

const APP_HEADERS = {
  // OpenRouter uses these for attribution on its dashboard; both are optional.
  'HTTP-Referer': 'https://github.com/marginalia-app',
  'X-Title': 'Marginalia',
};

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function backoff(attempt) {
  return Math.min(20000, 1200 * 2 ** (attempt - 1));
}

/** Marks an error whose message is already fit to show the user. */
export class ApiError extends Error {}

/**
 * Build OpenRouter's `reasoning` parameter.
 *
 * This matters more than it looks: on most providers `max_tokens` covers
 * reasoning *and* the visible answer, so a thinking model can spend the whole
 * budget deliberating and return empty content with `finish_reason: "length"`.
 * The study pass wants extraction, not deliberation, so reasoning is off by
 * default. `'default'` means "send nothing and let the model decide".
 */
export function reasoningParam(effort) {
  const value = effort ?? 'none';
  if (value === 'default' || value === null) return null;
  if (value === 'none') return { effort: 'none', exclude: true };
  return { effort: value, exclude: true };
}

/** The budget to retry with after a reply was cut off mid-thought. */
export function nextBudget(maxTokens) {
  return Math.min(MAX_OUTPUT_BUDGET, Math.max(2000, Math.round(maxTokens * 2 + 2000)));
}

/** True when a 400 looks like the provider rejecting the reasoning parameter. */
export function looksLikeReasoningRejection(message) {
  return /reasoning|thinking|\beffort\b/i.test(String(message ?? ''));
}

export async function describeHttpError(res) {
  let detail = '';
  try {
    const body = await res.json();
    detail = body?.error?.message ?? body?.message ?? JSON.stringify(body);
  } catch {
    detail = await res.text().catch(() => '');
  }
  if (res.status === 401) return 'OpenRouter rejected the API key. Check it in Settings (⌘,).';
  if (res.status === 402) return `OpenRouter: insufficient credits. ${detail}`.trim();
  if (res.status === 404) return `OpenRouter: model not found. Pick another in Settings. ${detail}`.trim();
  if (res.status === 429) return 'OpenRouter: rate limited — try again in a moment.';
  return `OpenRouter error ${res.status}: ${detail || res.statusText}`;
}

/**
 * Serialize requests with a small gap between them. Free tiers rate-limit
 * aggressively, and firing page studies alongside a summary is the quickest
 * way to 429 ourselves.
 */
export function createGate({ minGapMs = MIN_GAP_MS, sleepImpl = defaultSleep, now = () => Date.now() } = {}) {
  let chain = Promise.resolve();
  let lastAt = 0;

  return function gate(fn) {
    const run = chain.then(async () => {
      const wait = minGapMs - (now() - lastAt);
      if (wait > 0) await sleepImpl(wait);
      try {
        return await fn();
      } finally {
        lastAt = now();
      }
    });
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };
}

/**
 * Bounded parallelism over the serializing gate above: `concurrency` lanes,
 * dealt round-robin, so up to that many requests run at once while each lane
 * still keeps its minimum gap between starts. For user-initiated,
 * latency-sensitive work (quiz building) that must not queue single-file
 * behind the background study traffic; a 429 still retries as usual.
 */
export function createPool({ concurrency = 3, minGapMs = MIN_GAP_MS, sleepImpl = defaultSleep, now = () => Date.now() } = {}) {
  const lanes = Array.from({ length: Math.max(1, Math.floor(concurrency)) }, () =>
    createGate({ minGapMs, sleepImpl, now })
  );
  let next = 0;
  return function pool(fn) {
    const lane = lanes[next % lanes.length];
    next += 1;
    return lane(fn);
  };
}

/**
 * POST with a hard timeout and bounded retries. A request that never answers
 * is the failure mode that used to wedge the study queue, so there is always
 * an AbortController behind it.
 */
export async function postJson(
  url,
  payload,
  { apiKey, timeoutMs = DEFAULT_TIMEOUT_MS, attempts = MAX_ATTEMPTS, label = 'request', fetchImpl = fetch, sleepImpl = defaultSleep } = {}
) {
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          ...APP_HEADERS,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (res.ok) return await res.json();

      const message = await describeHttpError(res);
      const retryable = res.status === 429 || res.status >= 500;
      const error = new ApiError(message);
      error.status = res.status;
      if (!retryable || attempt === attempts) throw error;

      const retryAfter = Number(res.headers?.get?.('retry-after'));
      lastError = error;
      await sleepImpl(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err?.name === 'AbortError') {
        lastError = new ApiError(
          `The model did not respond within ${Math.round(timeoutMs / 1000)}s (${label}). ` +
            'Try again, or pick a different model in Settings.'
        );
      } else {
        lastError = new ApiError(`Could not reach OpenRouter: ${err?.message ?? err}`);
      }
      if (attempt === attempts) throw lastError;
      await sleepImpl(backoff(attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new ApiError('The request failed.');
}

function extractText(choice) {
  const content = choice?.message?.content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('').trim();
  }
  return String(content ?? '').trim();
}

function reasoningTokens(usage) {
  return (
    usage?.completion_tokens_details?.reasoning_tokens ??
    usage?.reasoning_tokens ??
    null
  );
}

/**
 * One chat completion, with the two recoveries that matter:
 *
 *  1. a provider that rejects the `reasoning` parameter is retried without it;
 *  2. a reply that spent its whole budget thinking (`finish_reason: "length"`
 *     with empty content) is retried once with a bigger budget — rather than
 *     telling the reader to go and change models, which does not help and can
 *     make it worse, since a larger model may think for longer.
 */
export async function chatCompletion({
  apiKey,
  model,
  system,
  messages,
  maxTokens = 1600,
  label = 'request',
  reasoningEffort = 'none',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  attempts = MAX_ATTEMPTS,
  gate = (fn) => fn(),
  fetchImpl = fetch,
  sleepImpl = defaultSleep,
  allowBudgetRetry = true,
  // OpenRouter plugins, e.g. [{ id: 'web' }] for the web-search plugin. Sent
  // as a top-level body field; the router runs them before the model sees the
  // request, so they compose with any model the user has picked.
  plugins = null,
}) {
  if (!apiKey) throw new ApiError('No OpenRouter API key set. Add one in Settings (⌘,).');

  const full = [...(system ? [{ role: 'system', content: system }] : []), ...messages];
  const reasoning = reasoningParam(reasoningEffort);

  const send = (payload) =>
    gate(() =>
      postJson(`${OPENROUTER}/chat/completions`, payload, {
        apiKey,
        timeoutMs,
        attempts,
        label,
        fetchImpl,
        sleepImpl,
      })
    );

  const basePayload = { model, max_tokens: maxTokens, messages: full };
  if (plugins?.length) basePayload.plugins = plugins;

  let body;
  try {
    body = await send(reasoning ? { ...basePayload, reasoning } : basePayload);
  } catch (err) {
    // Not every provider accepts the reasoning parameter; fall back plainly.
    if (reasoning && err?.status === 400 && looksLikeReasoningRejection(err.message)) {
      body = await send(basePayload);
    } else {
      throw err;
    }
  }

  const choice = body.choices?.[0];
  const text = extractText(choice);
  const finishReason = choice?.finish_reason ?? choice?.native_finish_reason ?? null;
  const thought = reasoningTokens(body.usage);
  const servedBy = body.model ?? model;
  // Web-search url_citation annotations (titles + URLs of the results the
  // model drew on). Only present when a search plugin ran.
  const annotations = choice?.message?.annotations ?? null;

  if (!text && finishReason === 'length') {
    if (allowBudgetRetry && maxTokens < MAX_OUTPUT_BUDGET) {
      return chatCompletion({
        apiKey,
        model,
        system,
        messages,
        maxTokens: nextBudget(maxTokens),
        label: `${label} (larger budget)`,
        reasoningEffort: 'none',
        timeoutMs,
        attempts,
        gate,
        fetchImpl,
        sleepImpl,
        allowBudgetRetry: false,
        plugins,
      });
    }
    throw new ApiError(
      `${servedBy} spent its entire ${maxTokens}-token output budget` +
        (thought ? ` (${thought} of it on reasoning)` : '') +
        ' and returned nothing. On OpenRouter, reasoning and the answer share one budget. ' +
        'Set “Model thinking” to Off in Settings, or choose a model without a thinking step.'
    );
  }

  if (!text) {
    throw new ApiError(`The model returned an empty response (${servedBy}, finish_reason: ${finishReason ?? 'unknown'}).`);
  }

  return { text, model: servedBy, usage: body.usage ?? null, finishReason, reasoningTokens: thought, annotations };
}

/**
 * Read a WHATWG byte stream (or any async iterable of Uint8Array/string
 * chunks) as parsed Server-Sent Event payloads. Lines are reassembled across
 * chunk boundaries; `:comments`, `event:`/`id:` lines and empty `data:` lines
 * are ignored; `data: [DONE]` terminates the stream.
 */
async function* ssePayloads(body) {
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatch = function* (line) {
    const trimmed = line.replace(/\r$/, '');
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') return;
    yield JSON.parse(data);
  };

  for await (const chunk of body) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      yield* dispatch(line);
    }
  }
  const tail = buffer.trim();
  if (tail) yield* dispatch(tail);
}

function throwIfAborted(signal) {
  if (!signal) return;
  if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
  else if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
}

/**
 * A single streaming attempt: opens the SSE stream (the part that may retry)
 * and yields `{ type: 'token', text }` for every content delta. Returns the
 * assembled answer and its metadata. Throws `ApiError` for HTTP/network
 * failures, and an `AbortError`-named error when the caller's `signal` fired
 * or the timeout elapsed mid-stream.
 */
async function* attemptStream({
  url,
  payload,
  apiKey,
  label,
  timeoutMs,
  attempts,
  gate,
  fetchImpl,
  sleepImpl,
  signal,
}) {
  if (!apiKey) throw new ApiError('No OpenRouter API key set. Add one in Settings (⌘,).');
  throwIfAborted(signal);

  let res = null;
  let reasoningStripped = false;

  for (let attempt = 1; ; attempt += 1) {
    throwIfAborted(signal);
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener?.('abort', onExternalAbort);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      res = await gate(() =>
        fetchImpl(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            ...APP_HEADERS,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        })
      );
    } catch (err) {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onExternalAbort);
      if (timedOut) {
        const error = new ApiError(
          `The model did not respond within ${Math.round(timeoutMs / 1000)}s (${label}). ` +
            'Try again, or pick a different model in Settings.'
        );
        if (attempt < attempts) {
          await sleepImpl(backoff(attempt));
          continue;
        }
        throw error;
      }
      // A deliberate stop is never retried.
      if (signal?.aborted || err?.name === 'AbortError') throw err;
      const error = new ApiError(`Could not reach OpenRouter: ${err?.message ?? err}`);
      if (attempt < attempts) {
        await sleepImpl(backoff(attempt));
        continue;
      }
      throw error;
    }
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onExternalAbort);

    if (res.ok) break;

    const message = await describeHttpError(res);
    const error = new ApiError(message);
    error.status = res.status;
    // Not every provider accepts the reasoning parameter; fall back plainly.
    if (!reasoningStripped && payload.reasoning && res.status === 400 && looksLikeReasoningRejection(message)) {
      reasoningStripped = true;
      const { reasoning: _dropped, ...plain } = payload;
      payload = plain;
      continue;
    }
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= attempts) throw error;
    const retryAfter = Number(res.headers?.get?.('retry-after'));
    await sleepImpl(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
  }

  let text = '';
  let finishReason = null;
  let usage = null;
  let servedBy = payload.model;
  // Web-search url_citation annotations (titles + URLs) arrive in the
  // message deltas when the web plugin is active; the final message may
  // carry them too. Collected so the caller can build a Sources list.
  let annotations = null;

  try {
    for await (const event of ssePayloads(res.body)) {
      throwIfAborted(signal);
      const choice = event?.choices?.[0];
      const delta = choice?.delta?.content;
      // Reasoning deltas (delta.reasoning) are dropped on purpose: reasoning
      // is excluded from the payload, and thinking out loud is never the answer.
      if (typeof delta === 'string' && delta) {
        text += delta;
        yield { type: 'token', text: delta };
      }
      const deltaAnnotations = choice?.delta?.annotations ?? choice?.message?.annotations;
      if (deltaAnnotations?.length) annotations = deltaAnnotations;
      finishReason = choice?.finish_reason ?? choice?.native_finish_reason ?? finishReason;
      if (event?.usage) usage = event.usage;
      if (event?.model) servedBy = event.model;
    }
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw err;
    // The caller keeps the partial text (attached here) and shows the error.
    const error = new ApiError(`The answer stopped arriving mid-stream: ${err?.message ?? err}`);
    error.partial = text;
    throw error;
  }

  return { text, model: servedBy, usage, finishReason, annotations };
}

/**
 * Streaming twin of chatCompletion: real token streaming over OpenRouter's
 * SSE endpoint. An async generator yielding `{ type: 'token', text }` for each
 * content delta as it arrives, and finally `{ type: 'done', text, model,
 * usage, finishReason, reasoningTokens }` with the assembled answer.
 *
 * Retries (429/5xx, reasoning-parameter rejection) happen before the first
 * token, where restarting is invisible. Once tokens have flowed, a failure
 * surfaces immediately with the partial text attached, so the caller can keep
 * it. Pass `signal` (an AbortController's signal) to cancel mid-stream.
 */
export async function* streamChatCompletion({
  apiKey,
  model,
  system,
  messages,
  maxTokens = 1600,
  label = 'request',
  reasoningEffort = 'none',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  attempts = MAX_ATTEMPTS,
  gate = (fn) => fn(),
  fetchImpl = fetch,
  sleepImpl = defaultSleep,
  signal = null,
  allowBudgetRetry = true,
  plugins = null,
} = {}) {
  if (!apiKey) throw new ApiError('No OpenRouter API key set. Add one in Settings (⌘,).');

  const full = [...(system ? [{ role: 'system', content: system }] : []), ...messages];
  const reasoning = reasoningParam(reasoningEffort);
  const basePayload = {
    model,
    max_tokens: maxTokens,
    messages: full,
    stream: true,
    // Without this OpenRouter omits the trailing usage event.
    stream_options: { include_usage: true },
  };
  if (plugins?.length) basePayload.plugins = plugins;

  let budget = maxTokens;
  let budgetRetried = false;
  for (;;) {
    const payload = reasoning ? { ...basePayload, reasoning, max_tokens: budget } : { ...basePayload, max_tokens: budget };
    const final = yield* attemptStream({
      url: `${OPENROUTER}/chat/completions`,
      payload,
      apiKey,
      label,
      timeoutMs,
      attempts,
      gate,
      fetchImpl,
      sleepImpl,
      signal,
    });
    // A reply that spent its whole budget thinking arrives with empty content
    // and finish_reason "length". Nothing was yielded, so restarting with a
    // bigger budget is invisible to the caller.
    if (!final.text && final.finishReason === 'length' && allowBudgetRetry && !budgetRetried && budget < MAX_OUTPUT_BUDGET) {
      budgetRetried = true;
      budget = nextBudget(budget);
      continue;
    }
    if (!final.text && final.finishReason === 'length') {
      throw new ApiError(
        `${final.model} spent its entire ${budget}-token output budget and returned nothing. ` +
          'On OpenRouter, reasoning and the answer share one budget. ' +
          'Set “Model thinking” to Off in Settings, or choose a model without a thinking step.'
      );
    }
    if (!final.text) {
      throw new ApiError(
        `The model returned an empty response (${final.model}, finish_reason: ${final.finishReason ?? 'unknown'}).`
      );
    }
    yield {
      type: 'done',
      text: final.text,
      model: final.model,
      usage: final.usage,
      finishReason: final.finishReason,
      reasoningTokens: reasoningTokens(final.usage),
      annotations: final.annotations ?? null,
    };
    return;
  }
}

export async function fetchModels({ apiKey, fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(`${OPENROUTER}/models`, {
      headers: { ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), ...APP_HEADERS },
      signal: controller.signal,
    });
  } catch (err) {
    throw new ApiError(
      err?.name === 'AbortError' ? 'Timed out loading the model catalogue.' : `Could not reach OpenRouter: ${err?.message}`
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new ApiError(await describeHttpError(res));

  const body = await res.json();
  return (body.data ?? [])
    .filter((m) => !/embed|whisper|tts|image|vision-only/i.test(m.id))
    .map((m) => ({
      id: m.id,
      name: m.name ?? m.id,
      contextLength: m.context_length ?? null,
      pricing: m.pricing ?? null,
      // OpenRouter marks free-tier variants with ":free"; zero pricing is the
      // belt to that suspender.
      free:
        /:free$/.test(m.id) ||
        (Number(m.pricing?.prompt ?? 1) === 0 && Number(m.pricing?.completion ?? 1) === 0),
    }))
    .sort((a, b) => Number(b.free) - Number(a.free) || a.id.localeCompare(b.id));
}
