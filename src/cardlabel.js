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
