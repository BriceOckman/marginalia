/**
 * Text anchoring shared by every document type.
 *
 * An anchor is stored as character offsets into a container's text, plus a
 * text-quote selector (the exact text with a little context on each side).
 * Offsets make re-anchoring fast; the quote makes it survive re-rendering,
 * pagination changes, and small edits upstream.
 *
 * Nothing here stores pixel coordinates: rectangles are recomputed from the
 * live DOM at paint time, so highlights follow zoom and window resizing for
 * free.
 */

export const CONTEXT_LENGTH = 48;

/* ------------------------------------------------------------------ */
/* Pure matching logic (no DOM; unit-tested directly)                  */
/* ------------------------------------------------------------------ */

/** Collapse runs of whitespace so DOM quirks don't defeat a match. */
export function normalizeWhitespace(text) {
  return String(text ?? '').replace(/\s+/g, ' ');
}

function overlapLength(a, b) {
  const max = Math.min(a.length, b.length);
  let count = 0;
  for (let i = 1; i <= max; i += 1) {
    if (a[a.length - i] === b[b.length - i]) count += 1;
    else break;
  }
  return count;
}

function prefixOverlap(a, b) {
  const max = Math.min(a.length, b.length);
  let count = 0;
  for (let i = 0; i < max; i += 1) {
    if (a[i] === b[i]) count += 1;
    else break;
  }
  return count;
}

/**
 * Locate a quote selector inside `text`.
 *
 * Strategy, in order:
 *   1. the stored offset still holds the exact text — accept immediately;
 *   2. otherwise score every occurrence of the exact text by how much of the
 *      recorded prefix/suffix it reproduces, tie-broken by distance from the
 *      stored offset;
 *   3. if the exact text is gone, retry once on whitespace-normalized text.
 *
 * @returns {{start:number,end:number,confidence:'exact'|'quote'|'fuzzy'}|null}
 */
export function findQuote(text, selector) {
  if (!selector || !selector.exact) return null;
  const { exact, prefix = '', suffix = '', start = null } = selector;

  if (start !== null && text.slice(start, start + exact.length) === exact) {
    return { start, end: start + exact.length, confidence: 'exact' };
  }

  const candidates = [];
  let index = text.indexOf(exact);
  while (index !== -1) {
    candidates.push(index);
    if (candidates.length > 500) break;
    index = text.indexOf(exact, index + 1);
  }

  if (candidates.length > 0) {
    let best = null;
    for (const candidate of candidates) {
      const before = text.slice(Math.max(0, candidate - prefix.length), candidate);
      const after = text.slice(candidate + exact.length, candidate + exact.length + suffix.length);
      const score = overlapLength(before, prefix) + prefixOverlap(after, suffix);
      const distance = start === null ? 0 : Math.abs(candidate - start);
      if (
        best === null ||
        score > best.score ||
        (score === best.score && distance < best.distance)
      ) {
        best = { candidate, score, distance };
      }
    }
    return {
      start: best.candidate,
      end: best.candidate + exact.length,
      confidence: candidates.length === 1 || best.score > 0 ? 'quote' : 'fuzzy',
    };
  }

  // Last resort: the text is there but whitespace was re-flowed.
  const flatExact = normalizeWhitespace(exact).trim();
  if (!flatExact) return null;
  const flatText = normalizeWhitespace(text);
  const flatIndex = flatText.indexOf(flatExact);
  if (flatIndex === -1) return null;

  // Map the flattened index back onto the original string.
  let original = 0;
  let flat = 0;
  while (flat < flatIndex && original < text.length) {
    if (/\s/.test(text[original])) {
      original += 1;
      while (original < text.length && /\s/.test(text[original])) original += 1;
      flat += 1;
    } else {
      original += 1;
      flat += 1;
    }
  }
  let end = original;
  let remaining = flatExact.length;
  while (remaining > 0 && end < text.length) {
    if (/\s/.test(text[end])) {
      while (end < text.length && /\s/.test(text[end])) end += 1;
      remaining -= 1;
    } else {
      end += 1;
      remaining -= 1;
    }
  }
  return { start: original, end, confidence: 'fuzzy' };
}

/**
 * Build a selector straight from a text string (no DOM), for anchors created
 * programmatically. Resolution later goes through findQuote like any other.
 */
export function selectorFromText(text, start, end) {
  return {
    start,
    end,
    exact: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - CONTEXT_LENGTH), start),
    suffix: text.slice(end, end + CONTEXT_LENGTH),
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Fold typographic confusables to a canonical form so a model's quote still
 * matches the document's typography: curly quotes → straight, en/em dashes
 * → hyphen, ellipsis → ..., ligatures → their letters, invisible joiners
 * removed. Returns { folded, map } where map[i] is the original offset of
 * folded[i]; expansions (… → ...) map every emitted char to the same
 * original offset, so hits map back onto the original text exactly. Offsets
 * are UTF-16 code units, matching RegExp match indices.
 */
const FOLD_REPLACEMENTS = new Map([
  ['\u2018', "'"],
  ['\u2019', "'"],
  ['\u201a', "'"],
  ['\u201b', "'"],
  ['\u201c', '"'],
  ['\u201d', '"'],
  ['\u201e', '"'],
  ['\u201f', '"'],
  ['\u00ab', '"'],
  ['\u00bb', '"'],
  ['\u2010', '-'],
  ['\u2011', '-'],
  ['\u2012', '-'],
  ['\u2013', '-'],
  ['\u2014', '-'],
  ['\u2015', '-'],
  ['\u2026', '...'],
  ['\u00a0', ' '],
  ['\u2007', ' '],
  ['\u202f', ' '],
  ['\u200b', ''],
  ['\ufeff', ''],
  ['\u00ad', ''],
  ['\ufb00', 'ff'],
  ['\ufb01', 'fi'],
  ['\ufb02', 'fl'],
  ['\ufb03', 'ffi'],
  ['\ufb04', 'ffl'],
  ['\ufb05', 'st'],
  ['\ufb06', 'st'],
]);

export function foldConfusables(text) {
  const source = String(text ?? '');
  let folded = '';
  const map = [];
  const isWordChar = (ch) => /[\p{L}\p{N}]/u.test(ch);
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    // A hyphen joining a word broken across a line break ("trans-\nportation")
    // is dropped along with the break itself, so the model's "transportation"
    // still matches. Only when the hyphen sits between word characters — a
    // spaced dash ("well - known") is left alone.
    if (
      (ch === '-' || ch === '\u2010' || ch === '\u2011' || ch === '\u00ad') &&
      i > 0 &&
      isWordChar(source[i - 1])
    ) {
      let j = i + 1;
      while (j < source.length && /\s/.test(source[j])) j += 1;
      if (j > i + 1 && j < source.length && isWordChar(source[j])) {
        i = j;
        continue;
      }
    }
    const replacement = FOLD_REPLACEMENTS.get(ch);
    if (replacement === undefined) {
      folded += ch;
      map.push(i);
    } else {
      folded += replacement;
      for (let k = 0; k < replacement.length; k += 1) map.push(i);
    }
    i += 1;
  }
  return { folded, map };
}

/**
 * Blank out the "[page N]" markers getFullText() interleaves, replacing each
 * with spaces of equal length. A quote spanning a page break has no marker
 * in it, so searching the raw text can never match across the break; with
 * the markers blanked the phrase matches, and because the replacement is
 * length-preserving the hit offsets still line up with the original text for
 * page-number lookup.
 */
export function blankPageMarkers(fullText) {
  return String(fullText ?? '').replace(/\[page \d+\]/g, (marker) => ' '.repeat(marker.length));
}

/**
 * Locate a phrase the model claims is verbatim. Tries, in order: exact;
 * case-insensitive at a word boundary; whitespace-tolerant; and finally a
 * long-enough leading fragment (models sometimes trim a closing clause).
 * Both sides are folded through confusable normalization first, so curly
 * quotes, dashes, ellipses, and ligatures can't defeat a match.
 * Returns {start,end} in `text`, or null.
 */
/**
 * The pattern for a phrase: whitespace-tolerant, and pinned to word
 * boundaries when the phrase starts/ends on a word character, so "load" never
 * matches inside "Workload".
 */
/**
 * One whitespace-separated token of the needle as a regex. An ellipsis
 * ("..." or "…") is the model's "some text omitted here": it becomes a
 * non-greedy wildcard so the match — and the highlight — covers the whole
 * passage instead of stopping at the elision.
 */
function phraseWordPattern(word) {
  return word
    .split(/(\.{3,}|\u2026)/)
    .map((part) => {
      if (/^(\.{3,}|\u2026)$/.test(part)) return '[\\s\\S]{0,200}?';
      // A hyphen inside a word is optional: the document may hyphenate the
      // word across a line break ("trans-portation") or not ("transportation").
      return escapeRegExp(part).replace(/-(?=[\p{L}\p{N}])/gu, '-?');
    })
    .join('');
}

function phrasePattern(needle) {
  const boundary = /^[\p{L}\p{N}]/u.test(needle) ? '(?<![\\p{L}\\p{N}])' : '';
  const tail = /[\p{L}\p{N}]$/u.test(needle) ? '(?![\\p{L}\\p{N}])' : '';
  const flexible = needle
    .split(/\s+/)
    .map(phraseWordPattern)
    .join('[\\s\\u00a0]+');
  return `${boundary}${flexible}${tail}`;
}

export function findPhrase(text, phrase) {
  const needle = String(phrase ?? '').trim();
  if (!needle) return null;

  // Fold once: the haystack keeps an offset map so hits translate back to
  // the original text; the needle only needs its folded form.
  const hay = foldConfusables(text);
  const foldedNeedle = foldConfusables(needle).folded;
  // A needle of nothing but ellipses/whitespace has no anchor text.
  if (!foldedNeedle.replace(/(\.{3,}|\s)+/g, '')) return null;

  const tryPattern = (fragment) => {
    for (const flags of ['u', 'iu']) {
      try {
        const match = new RegExp(phrasePattern(fragment), flags).exec(hay.folded);
        if (match) {
          const start = hay.map[match.index];
          const last = match.index + match[0].length - 1;
          const end = (hay.map[last] ?? hay.map[match.index]) + 1;
          return { start, end };
        }
      } catch {
        /* an unusual fragment broke the regex; fall through */
      }
    }
    return null;
  };

  // Backtracking risk lives in the ellipsis wildcards, not in length
  // itself: a long *verbatim* quote must still match in full, or an
  // earlier passage sharing its first 200 chars wins and Ask navigates
  // to the wrong passage (Codex review, PR #34). So: the full needle is
  // always tried when it has no ellipsis (a literal phrase pattern is
  // linear in practice), and with ellipses it is tried up to 600 chars
  // with each wildcard bounded in phraseWordPattern. Beyond that, the
  // fragment fallback below — capped at 200 chars per fragment — is the
  // only path.
  const MAX_PATTERN_NEEDLE = 200;
  const hasEllipsis = /(\.{3,}|\u2026)/.test(foldedNeedle);
  const fullLimit = hasEllipsis ? 600 : 5000;
  if (foldedNeedle.length <= fullLimit) {
    const full = tryPattern(foldedNeedle);
    if (full) return full;
  }

  // A model quote sometimes trims a closing clause, so fall back to
  // progressively shorter leading fragments, longest first. Iterative, not
  // recursive: every fragment length is scanned exactly once, so even a very
  // long quote stays linear in its word count. (The old recursion re-ran the
  // whole fallback for every shorter prefix of every prefix — quadratic —
  // which froze the app when a long quote didn't match.)
  if (needle.length > 40) {
    const words = foldedNeedle.split(/\s+/);
    for (let count = words.length - 1; count >= 4; count -= 1) {
      const fragment = words.slice(0, count).join(' ');
      if (fragment.length > MAX_PATTERN_NEEDLE) continue;
      if (fragment.length < 24) break;
      const hit = tryPattern(fragment);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Every occurrence of a phrase, case-insensitive, on word boundaries. Used to
 * mark later mentions of a term that already has a flashcard. No fragment
 * fallback here: a term either appears or it doesn't.
 *
 * @returns {Array<{start:number,end:number}>} in text order
 */
/**
 * Compiled patterns, kept because the term overlay asks for the same handful
 * of phrases on every page of a document. Bounded so a long session cannot
 * grow it without limit.
 */
const PATTERN_CACHE = new Map();
const PATTERN_CACHE_MAX = 500;

function allPattern(needle) {
  const hit = PATTERN_CACHE.get(needle);
  if (hit !== undefined) return hit;

  let regex = null;
  try {
    regex = new RegExp(phrasePattern(needle), 'giu');
  } catch {
    regex = null; // an unusual needle; remembered as unusable
  }
  if (PATTERN_CACHE.size >= PATTERN_CACHE_MAX) PATTERN_CACHE.clear();
  PATTERN_CACHE.set(needle, regex);
  return regex;
}

export function findAllPhrases(text, phrase, { limit = 50 } = {}) {
  const needle = String(phrase ?? '').trim();
  if (!needle) return [];
  const regex = allPattern(needle);
  if (!regex) return [];
  regex.lastIndex = 0;
  const hits = [];
  let match;
  while ((match = regex.exec(text)) && hits.length < limit) {
    hits.push({ start: match.index, end: match.index + match[0].length });
    if (match[0].length === 0) regex.lastIndex += 1;
  }
  return hits;
}

/* ------------------------------------------------------------------ */
/* DOM index                                                           */
/* ------------------------------------------------------------------ */

const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

/**
 * Walk a container and build a flat string plus a map back to text nodes.
 * Elements marked `data-anchor-skip` (the highlight overlay itself) are ignored.
 */
export function buildIndex(root) {
  const parts = [];
  const nodes = [];
  let offset = 0;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      let parent = node.parentElement;
      while (parent && parent !== root) {
        if (SKIPPED_TAGS.has(parent.tagName) || parent.hasAttribute('data-anchor-skip')) {
          return NodeFilter.FILTER_REJECT;
        }
        parent = parent.parentElement;
      }
      return node.nodeValue.length > 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });

  let node = walker.nextNode();
  while (node) {
    const value = node.nodeValue;
    nodes.push({ node, start: offset, end: offset + value.length });
    parts.push(value);
    offset += value.length;
    node = walker.nextNode();
  }

  return { root, text: parts.join(''), nodes };
}

function locateOffset(index, offset) {
  let low = 0;
  let high = index.nodes.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const entry = index.nodes[mid];
    if (offset < entry.start) high = mid - 1;
    else if (offset > entry.end) low = mid + 1;
    else return { node: entry.node, offset: offset - entry.start };
  }
  const last = index.nodes[index.nodes.length - 1];
  return last ? { node: last.node, offset: last.node.nodeValue.length } : null;
}

/** Convert a live selection Range into offsets within the index. */
export function rangeToOffsets(index, range) {
  const toOffset = (node, nodeOffset) => {
    const entry = index.nodes.find((candidate) => candidate.node === node);
    if (entry) return entry.start + nodeOffset;
    // The boundary landed on an element; fall back to the nearest text node.
    for (const candidate of index.nodes) {
      const position = node.compareDocumentPosition(candidate.node);
      if (position & Node.DOCUMENT_POSITION_FOLLOWING) return candidate.start;
    }
    return index.text.length;
  };

  const start = toOffset(range.startContainer, range.startOffset);
  const end = toOffset(range.endContainer, range.endOffset);
  return start <= end ? { start, end } : { start: end, end: start };
}

/** Convert offsets back into a live DOM Range. */
export function offsetsToRange(index, start, end) {
  const from = locateOffset(index, start);
  const to = locateOffset(index, end);
  if (!from || !to) return null;
  const range = document.createRange();
  range.setStart(from.node, Math.min(from.offset, from.node.nodeValue.length));
  range.setEnd(to.node, Math.min(to.offset, to.node.nodeValue.length));
  return range;
}

/** Build the stored selector for a selection. */
export function describeRange(index, range) {
  const { start, end } = rangeToOffsets(index, range);
  return {
    start,
    end,
    exact: index.text.slice(start, end),
    prefix: index.text.slice(Math.max(0, start - CONTEXT_LENGTH), start),
    suffix: index.text.slice(end, end + CONTEXT_LENGTH),
  };
}

/** Resolve a stored selector against a freshly built index. */
export function resolveSelector(index, selector) {
  const hit = findQuote(index.text, selector);
  if (!hit) return null;
  const range = offsetsToRange(index, hit.start, hit.end);
  if (!range) return null;
  return { range, ...hit };
}

/**
 * Client rectangles for a range, expressed relative to `origin` and merged so
 * a multi-line selection paints as one band per line rather than one per span.
 */
export function rectsForRange(range, originEl) {
  const origin = originEl.getBoundingClientRect();
  const raw = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);

  const rows = [];
  for (const rect of raw) {
    const row = rows.find(
      (candidate) => Math.abs(candidate.top - rect.top) < 4 && Math.abs(candidate.bottom - rect.bottom) < 6
    );
    if (row) {
      row.left = Math.min(row.left, rect.left);
      row.right = Math.max(row.right, rect.right);
      row.top = Math.min(row.top, rect.top);
      row.bottom = Math.max(row.bottom, rect.bottom);
    } else {
      rows.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
    }
  }

  return rows.map((row) => ({
    left: row.left - origin.left,
    top: row.top - origin.top,
    width: row.right - row.left,
    height: row.bottom - row.top,
  }));
}
