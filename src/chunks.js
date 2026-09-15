/**
 * Chunk planning for the whole-document summary.
 *
 * A single prompt holding an entire document gets skimmed — small models in
 * particular lean on whatever came first — so the summary is built by
 * digesting contiguous chunks and then synthesizing those digests. These
 * helpers decide the chunk boundaries; they are pure so they can be tested.
 */

/** Below this much text, one prompt is fine and map-reduce is wasted effort. */
export const SINGLE_SHOT_MAX_CHARS = 14000;

/**
 * Split a page count into contiguous chunks that cover every page exactly
 * once, aiming for `targetPages` per chunk but never exceeding `maxChunks`
 * requests (a 300-page book must not fire 75 of them).
 */
export function planPageChunks(pageCount, { targetPages = 4, maxChunks = 12 } = {}) {
  const pages = Math.max(0, Math.floor(pageCount));
  if (pages === 0) return [];

  const chunkCount = Math.min(maxChunks, Math.max(1, Math.ceil(pages / targetPages)));
  const size = Math.ceil(pages / chunkCount);

  const chunks = [];
  for (let from = 1; from <= pages; from += size) {
    const to = Math.min(pages, from + size - 1);
    chunks.push({
      from,
      to,
      label: from === to ? `p. ${from}` : `pp. ${from}–${to}`,
    });
  }
  return chunks;
}

/**
 * Group document sections into at most `maxChunks` contiguous runs, so a
 * document with 40 headings doesn't become 40 requests.
 */
export function planSectionChunks(sections, { maxChunks = 12 } = {}) {
  const list = Array.isArray(sections) ? sections.filter(Boolean) : [];
  if (list.length === 0) return [];

  const perChunk = Math.ceil(list.length / Math.min(maxChunks, list.length));
  const chunks = [];
  for (let i = 0; i < list.length; i += perChunk) {
    const run = list.slice(i, i + perChunk);
    chunks.push({
      start: run[0].start,
      end: run[run.length - 1].end,
      label:
        run.length === 1
          ? run[0].title
          : `${run[0].title} → ${run[run.length - 1].title}`,
    });
  }
  return chunks;
}

/** Human summary of what a set of chunks covered, for the summary footer. */
export function describeCoverage(chunks) {
  if (!chunks || chunks.length === 0) return null;
  const first = chunks[0];
  const last = chunks[chunks.length - 1];
  if (first.from !== undefined) {
    return { chunks: chunks.length, range: `pages ${first.from}–${last.to}` };
  }
  return { chunks: chunks.length, range: `${chunks.length} section${chunks.length === 1 ? '' : 's'}` };
}
