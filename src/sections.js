/**
 * User-editable section headers for the Summary tab.
 *
 * Sections are normally derived from the document (PDF outline bookmarks, or
 * heading chunks for HTML/DOCX). This module layers the user's own edits on
 * top without ever touching the file itself: overrides live in
 * `sidecar.document.customSections` and are resolved over the derived
 * sections by `applyCustomSections`.
 *
 * A stored edit entry looks like:
 *   { id, title, fromPage?, toPage?, removed? }
 * - `id` matches a derived section id for rename / re-range / remove edits.
 * - `id` starts with `custom:` for sections the user added; those are
 *   synthesized into the resolved list.
 * - `fromPage`/`toPage` only apply to PDFs. HTML/DOCX sections are
 *   text-offset based, so only the title can be edited there.
 * - `removed: true` drops a derived section from the resolved list.
 *
 * Like the cached outline, edits are only trusted while the file's content
 * hash matches the hash they were saved under.
 */

export const CUSTOM_ID_PREFIX = 'custom:';

/** Freshness-checked custom edits from the sidecar document slot. */
export function freshCustomSections(document) {
  const customs = document?.customSections;
  if (!Array.isArray(customs) || customs.length === 0) return [];
  const fresh = (document?.customSectionsHash ?? null) === (document?.contentHash ?? null);
  return fresh ? customs : [];
}

/**
 * Resolve user edits over derived sections. Returns the sections the Summary
 * tab (and section summarization) should use. Added sections keep reading
 * order by start page for PDFs; everything else keeps derived order.
 */
export function applyCustomSections(sections, document) {
  const customs = freshCustomSections(document);
  if (customs.length === 0) return sections;

  const isPdf = document?.docType === 'pdf';
  const base = sections ?? [];
  const byId = new Map(customs.map((entry) => [entry.id, entry]));
  const out = [];

  for (const section of base) {
    const custom = byId.get(section.id);
    if (custom?.removed) continue;
    if (!custom) {
      out.push(section);
      continue;
    }
    const merged = { ...section, title: custom.title ?? section.title };
    if (
      isPdf &&
      Number.isInteger(custom.fromPage) &&
      Number.isInteger(custom.toPage)
    ) {
      merged.fromPage = custom.fromPage;
      merged.toPage = custom.toPage;
      merged.scope = `page:${custom.fromPage}`;
    }
    out.push(merged);
  }

  for (const custom of customs) {
    if (!custom.id?.startsWith(CUSTOM_ID_PREFIX) || custom.removed) continue;
    if (base.some((section) => section.id === custom.id)) continue;
    const added = { id: custom.id, title: custom.title };
    if (isPdf) {
      added.fromPage = custom.fromPage;
      added.toPage = custom.toPage;
      added.scope = `page:${custom.fromPage}`;
    }
    out.push(added);
  }

  if (isPdf) out.sort((a, b) => (a.fromPage ?? 0) - (b.fromPage ?? 0));
  return out;
}

/**
 * Validate one edited section. Returns an error string, or null when valid.
 * `numPages` is null for HTML/DOCX, where only the title is editable.
 */
export function validateCustomSection(entry, { numPages = null } = {}) {
  if (!entry.title || !String(entry.title).trim()) {
    return 'Section title cannot be empty.';
  }
  if (numPages == null) return null;
  const { fromPage, toPage } = entry;
  if (!Number.isInteger(fromPage) || !Number.isInteger(toPage)) {
    return 'Page numbers must be whole numbers.';
  }
  if (fromPage < 1 || toPage > numPages) {
    return `Pages must be between 1 and ${numPages}.`;
  }
  if (fromPage > toPage) {
    return 'The first page cannot be after the last page.';
  }
  return null;
}

/** Next stable id for a user-added section, e.g. "custom:3". */
export function nextCustomId(existing) {
  let max = 0;
  for (const entry of existing ?? []) {
    const match = /^custom:(\d+)$/.exec(entry.id ?? '');
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${CUSTOM_ID_PREFIX}${max + 1}`;
}

/**
 * Build the customSections entries to save from an edit session. `removedIds`
 * are derived-section ids dropped in this session *plus* removals committed
 * by earlier sessions: entries are the whole saved slot, so committing a
 * session that shows no rows (everything was deleted before) must not wipe
 * prior removals — otherwise deleting every section and hitting Done twice
 * resurrects them all. A removed id that also appears in `rows` is dropped
 * (a visible row wins over a stale removal).
 *
 * Rows mirror the editor's working rows: { id, title, fromPage, toPage,
 * isCustom }. Unchanged derived rows produce no entry; added (custom) rows
 * always produce one.
 */
export function buildSectionEntries({ removedIds = [], rows = [], baseSections = [], isPdf = false }) {
  const rowIds = new Set(rows.map((row) => row.id));
  const baseById = new Map(baseSections.map((section) => [section.id, section]));
  const entries = [];
  for (const id of new Set(removedIds)) {
    if (typeof id === 'string' && !rowIds.has(id)) entries.push({ id, removed: true });
  }
  for (const row of rows) {
    const title = String(row.title).trim();
    if (row.isCustom) {
      entries.push(
        isPdf ? { id: row.id, title, fromPage: row.fromPage, toPage: row.toPage } : { id: row.id, title }
      );
      continue;
    }
    const original = baseById.get(row.id);
    if (!original) continue;
    const titleChanged = title !== original.title;
    const pagesChanged = isPdf && (row.fromPage !== original.fromPage || row.toPage !== original.toPage);
    if (!titleChanged && !pagesChanged) continue;
    entries.push(
      isPdf ? { id: row.id, title, fromPage: row.fromPage, toPage: row.toPage } : { id: row.id, title }
    );
  }
  return entries;
}

/**
 * Diff saved edits against the derived sections so callers know which stored
 * section summaries are stale. Added sections have no summary to invalidate.
 * Returns { rangeChanged, removed, titleChanged } as arrays of section ids.
 */
export function diffSectionEdits(baseSections, customEntries) {
  const rangeChanged = [];
  const removed = [];
  const titleChanged = [];
  const baseById = new Map((baseSections ?? []).map((section) => [section.id, section]));

  for (const entry of customEntries ?? []) {
    const base = baseById.get(entry.id);
    if (!base) continue;
    if (entry.removed) {
      removed.push(entry.id);
      continue;
    }
    const pagesChanged =
      Number.isInteger(entry.fromPage) &&
      Number.isInteger(entry.toPage) &&
      (entry.fromPage !== base.fromPage || entry.toPage !== base.toPage);
    if (pagesChanged) {
      rangeChanged.push(entry.id);
    } else if (entry.title != null && entry.title !== base.title) {
      titleChanged.push(entry.id);
    }
  }
  return { rangeChanged, removed, titleChanged };
}
