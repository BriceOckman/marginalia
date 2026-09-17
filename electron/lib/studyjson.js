/**
 * Turning a model's reply into study items.
 *
 * Small and reasoning-tuned models make this messy in specific ways: they wrap
 * the JSON in prose or code fences, emit `<think>` blocks before it, or run out
 * of output tokens mid-object. Each of those is recoverable, and recovering is
 * much better than losing a page of highlights, so this is deliberately
 * forgiving — but never invents content that wasn't in the reply.
 *
 * Pure, so it can be unit-tested without Electron.
 */

/** Reasoning models emit their scratchpad in tags before the answer. */
export function stripReasoning(text) {
  return String(text ?? '')
    .replace(/<(think|thinking|reasoning|thought|scratchpad)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    // An unclosed opening tag means the reply was cut off inside the scratchpad.
    .replace(/<(think|thinking|reasoning|thought|scratchpad)\b[^>]*>[\s\S]*$/i, '')
    .trim();
}

/**
 * Close a JSON object that was truncated by an output-token limit, keeping
 * whatever complete entries it already contains.
 */
export function repairTruncatedJson(source) {
  let text = String(source ?? '').trim();
  if (!text.startsWith('{')) return null;

  // Drop a trailing partial token: an unterminated string, or a dangling comma.
  let quotes = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '"' && text[i - 1] !== '\\') quotes += 1;
  }
  if (quotes % 2 === 1) {
    text = text.slice(0, text.lastIndexOf('"'));
  }

  // Walk back to the last structurally complete element.
  const lastComplete = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (lastComplete === -1) return null;
  text = text.slice(0, lastComplete + 1);

  // Re-balance whatever is still open.
  const stack = [];
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' && text[i - 1] !== '\\') inString = !inString;
    if (inString) continue;
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  const closers = stack
    .reverse()
    .map((open) => (open === '{' ? '}' : ']'))
    .join('');

  return `${text.replace(/,\s*$/, '')}${closers}`;
}

function shape(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    subject: typeof parsed.subject === 'string' ? parsed.subject.trim() : '',
    vocabulary: Array.isArray(parsed.vocabulary) ? parsed.vocabulary : [],
  };
}

/**
 * Pull the study object out of a model reply.
 *
 * @param {string} text        the raw reply
 * @param {object} [options]
 * @param {boolean} [options.allowRepair]  attempt to salvage a truncated object
 * @returns {{subject: string, vocabulary: Array, repaired?: boolean}}
 */
export function parseStudyJson(text, { allowRepair = true } = {}) {
  const raw = stripReasoning(text);
  if (!raw) throw new Error('The model returned an empty reply for the study pass.');

  const candidates = [];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1]);
  candidates.push(raw);

  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(raw.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const result = shape(JSON.parse(candidate.trim()));
      if (result) return result;
    } catch {
      /* try the next shape */
    }
  }

  // Nothing parsed cleanly. If it looks like a JSON object that got cut off
  // mid-flight, salvage the complete entries rather than losing the page.
  if (allowRepair && first !== -1) {
    const repaired = repairTruncatedJson(raw.slice(first));
    if (repaired) {
      try {
        const result = shape(JSON.parse(repaired));
        if (result && result.vocabulary.length) {
          return { ...result, repaired: true };
        }
      } catch {
        /* fall through to the error below */
      }
    }
  }

  const preview = raw.replace(/\s+/g, ' ').slice(0, 140);
  throw new Error(`The model did not return valid JSON for the study pass. It replied: "${preview}…"`);
}
