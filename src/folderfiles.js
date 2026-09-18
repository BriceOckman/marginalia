/**
 * Adding files from disk to an open folder.
 *
 * Every file is imported into the library first (the same
 * `library:import` flow the library screen uses, which dedups by content
 * hash), then attached to the folder via `folders:setReadings`. The folder
 * view is never left: nothing opens.
 *
 * This module holds the pure, testable bits; the async flow lives in
 * main.js so it can call `window.api`.
 */

/** File name out of a full path, tolerant of either separator. */
export function basename(filePath) {
  return String(filePath ?? '').split(/[\\/]/).pop() ?? '';
}

/** Merge new entry ids after the existing ones, dropping duplicates. */
export function dedupAppend(existingIds, newIds) {
  const seen = new Set(existingIds);
  const out = [...existingIds];
  for (const id of newIds) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * One toast for the whole batch: what landed, what was already in the
 * library, and what failed with its reason. Returns { text, kind, ms } for
 * `toast(message, kind, ms)`.
 */
/**
 * One toast for a front-page batch: what landed in the library, what was
 * already there, and what failed with its reason. Returns { text, kind, ms }
 * for `toast(message, kind, ms)`.
 */
export function summarizeLibraryAdd({ added, alreadyImported, failed }) {
  const total = added + alreadyImported + failed.length;
  if (total === 0) return { text: 'No files to add.', kind: 'info', ms: 3400 };
  const bits = [];
  if (added > 0) bits.push(`${added} added to the library`);
  if (alreadyImported > 0) bits.push(`${alreadyImported} already in the library`);
  let text = bits.join(' · ') || 'no new files';
  if (failed.length > 0) {
    const reasons = failed.map((f) => `${basename(f.path)}${f.error ? `: ${f.error}` : ''}`);
    text += ` — ${failed.length} could not be added (${reasons.join('; ')})`;
    return { text, kind: 'error', ms: 8000 };
  }
  return { text, kind: 'info', ms: 3400 };
}
export function summarizeFolderAdd({ appended, alreadyImported, failed }, folderName) {
  const total = appended + alreadyImported + failed.length;
  if (total === 0) return { text: 'No files to add.', kind: 'info', ms: 3400 };
  const bits = [];
  if (appended > 0) bits.push(`${appended} added`);
  if (alreadyImported > 0) bits.push(`${alreadyImported} already in the library`);
  let text = `\u201c${folderName}\u201d: ${bits.join(' \u00b7 ') || 'no new files'}`;
  if (failed.length > 0) {
    const reasons = failed.map((f) => `${basename(f.path)}${f.error ? `: ${f.error}` : ''}`);
    text += ` \u2014 ${failed.length} could not be added (${reasons.join('; ')})`;
    return { text, kind: 'error', ms: 8000 };
  }
  return { text, kind: 'info', ms: 3400 };
}
