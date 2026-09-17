/**
 * What kind of thing a card is about — its label.
 *
 * Auto-study has always labelled the cards it writes with one of four kinds,
 * which is what the small chip on a card shows and what typing "person" into
 * the card search finds. A card made by hand can carry one too, either one of
 * the same four or a word of the reader's own ("formula", "case", "statute").
 *
 * The label is stored as a tag, so it needs no new field, is searched by the
 * existing card search, and rides along into the Anki export. The other tags
 * auto-study uses to mark its own work — "vocab", "auto" — are not labels and
 * are never shown or overwritten.
 *
 * Pure; unit-tested.
 */

/** The four auto-study uses, which get their own chip colors. */
export const KNOWN_LABELS = ['person', 'event', 'document', 'term'];

/** Tags that say how a card was made, not what it is about. */
const SYSTEM_TAGS = new Set(['auto', 'vocab', 'fact', 'merged', 'card', 'quote']);

/** A chip has to stay a chip: long enough for "amendment", short of an essay. */
export const MAX_LABEL_LENGTH = 24;

export function isKnownLabel(label) {
  return KNOWN_LABELS.includes(String(label ?? '').toLowerCase());
}

/**
 * Fold what the reader typed into a storable label: lower case, single
 * spaces, no punctuation that would confuse a tag. An empty result means "no
 * label", which is how the picker clears one.
 */
export function normalizeLabel(text) {
  const clean = String(text ?? '')
    .toLowerCase()
    .replace(/[#"'`,;!?.:*|/\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  // A word that is one of ours is one of ours, however it was typed.
  if (isKnownLabel(clean)) return clean;
  return clean.slice(0, MAX_LABEL_LENGTH).trim();
}

/**
 * This card's label, or null. A consolidated folder deck carries it on the
 * card itself (it has no tags); everywhere else it is the first tag that says
 * what the card is about rather than where it came from.
 */
export function labelOf(card) {
  if (!card) return null;
  if (typeof card.label === 'string' && card.label.trim()) return normalizeLabel(card.label) || null;
  const tags = Array.isArray(card.tags) ? card.tags : [];
  const known = tags.find((tag) => isKnownLabel(tag));
  if (known) return String(known).toLowerCase();
  const own = tags.find((tag) => typeof tag === 'string' && tag.trim() && !SYSTEM_TAGS.has(tag.toLowerCase()));
  return own ? normalizeLabel(own) || null : null;
}

/**
 * The card's tags with its label set to `label`, or removed when that is
 * empty. Everything else the card is tagged with is kept, in order, so
 * relabelling a card auto-study wrote leaves "vocab" and "auto" alone.
 */
export function withLabel(tags, label) {
  const existing = Array.isArray(tags) ? tags : [];
  const next = normalizeLabel(label);
  const kept = existing.filter((tag) => {
    if (typeof tag !== 'string' || !tag.trim()) return false;
    return SYSTEM_TAGS.has(tag.toLowerCase());
  });
  return next ? [...kept, next] : kept;
}


/* ------------------------------------------------------------------ */
/* The same idea on a highlight, where there can be several            */
/* ------------------------------------------------------------------ */

/**
 * Tags that are not labels at all: they record how the highlight was made,
 * never what it is about, and are neither shown nor editable.
 */
const PROVENANCE_TAGS = new Set(['auto', 'merged']);

/**
 * Every label on a highlight, in the order it carries them.
 *
 * A highlight can hold more than one — auto-study's "vocab" and the kind it
 * found, plus whatever the reader adds — and all of them are editable, so a
 * word auto-study chose can be changed or taken off like any other.
 */
export function highlightLabels(annotation) {
  const tags = Array.isArray(annotation?.tags) ? annotation.tags : [];
  const seen = new Set();
  const labels = [];
  for (const tag of tags) {
    if (typeof tag !== 'string' || !tag.trim()) continue;
    if (PROVENANCE_TAGS.has(tag.toLowerCase())) continue;
    const label = normalizeLabel(tag);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

/** The highlight's tags with `labels` as its labels, provenance untouched. */
export function withHighlightLabels(tags, labels) {
  const existing = Array.isArray(tags) ? tags : [];
  const provenance = existing.filter(
    (tag) => typeof tag === 'string' && PROVENANCE_TAGS.has(tag.toLowerCase())
  );
  const seen = new Set();
  const clean = [];
  for (const label of labels ?? []) {
    const next = normalizeLabel(label);
    if (!next || seen.has(next)) continue;
    seen.add(next);
    clean.push(next);
  }
  return [...provenance, ...clean];
}

/**
 * Change one label into another, keeping its place in the row. An empty
 * replacement removes it, which is how "vocab" comes off.
 */
export function replaceHighlightLabel(tags, previous, next) {
  const was = normalizeLabel(previous);
  const now = normalizeLabel(next);
  const labels = highlightLabels({ tags });
  const at = labels.indexOf(was);
  if (at === -1) return withHighlightLabels(tags, now ? [...labels, now] : labels);
  const updated = now ? [...labels.slice(0, at), now, ...labels.slice(at + 1)] : labels.filter((_, i) => i !== at);
  return withHighlightLabels(tags, updated);
}

/** Add a label, or do nothing when it is already there. */
export function addHighlightLabel(tags, label) {
  return withHighlightLabels(tags, [...highlightLabels({ tags }), label]);
}

/**
 * Labels the reader has used in this reading, most used first — offered as
 * one click each, so a word typed once is never typed twice. Auto-study's own
 * vocabulary is always offered separately, so it is left out here.
 *
 * @param items  annotations and/or cards
 */
export function suggestLabels(items = [], limit = 6) {
  const counts = new Map();
  for (const item of items) {
    const labels = Array.isArray(item?.tags) ? highlightLabels(item) : [];
    const own = labels.filter((label) => !isKnownLabel(label) && label !== 'vocab' && label !== 'fact');
    for (const label of own) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([label]) => label);
}
