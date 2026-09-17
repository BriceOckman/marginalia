/**
 * What a highlight IS, and therefore what color it is on the page.
 *
 * A highlight carries one type. The type is the color: vocabulary is green,
 * a key point is yellow, a quote is purple, and anything you name yourself is
 * pink. Choosing a type when you highlight is choosing the color, and changing
 * a highlight's type later repaints it — so the page never shows a color whose
 * meaning you have to remember separately.
 *
 * Pure; unit-tested.
 */
import { normalizeLabel } from './cardlabel.js';

/** The types the app knows, in the order they are offered. */
export const HIGHLIGHT_TYPES = [
  { label: 'vocab', color: 'green', hint: 'A term worth learning' },
  { label: 'key point', color: 'yellow', hint: 'The claim the passage rests on' },
  { label: 'quote', color: 'purple', hint: 'Words worth keeping verbatim' },
];

/** Anything you name yourself paints in one color, so your own words read as one kind. */
export const CUSTOM_COLOR = 'pink';

/** What a plain highlight is, when nothing else is chosen. */
export const DEFAULT_TYPE = 'key point';

/**
 * Tags that are not the type: how the highlight was made, and the kind
 * auto-study noted for the card it wrote. Neither is shown on the highlight.
 */
const NOT_A_TYPE = new Set(['auto', 'merged', 'fact', 'person', 'event', 'document', 'term']);

export function isBuiltInType(label) {
  const clean = normalizeLabel(label);
  return HIGHLIGHT_TYPES.some((type) => type.label === clean);
}

/** The color a type paints in. An unnamed type has no color of its own. */
export function colorForType(label) {
  const clean = normalizeLabel(label);
  if (!clean) return null;
  return HIGHLIGHT_TYPES.find((type) => type.label === clean)?.color ?? CUSTOM_COLOR;
}

/** This highlight's type, or null when it has none. */
export function typeOf(annotation) {
  const tags = Array.isArray(annotation?.tags) ? annotation.tags : [];
  for (const tag of tags) {
    if (typeof tag !== 'string' || !tag.trim()) continue;
    if (NOT_A_TYPE.has(tag.toLowerCase())) continue;
    const label = normalizeLabel(tag);
    if (label) return label;
  }
  return null;
}

/**
 * The highlight's tags with `label` as its one type — or with no type at all
 * when that is empty. Auto-study's own record of how it found the passage is
 * kept, so removing a type does not erase where the highlight came from.
 */
export function withType(tags, label) {
  const existing = Array.isArray(tags) ? tags : [];
  const kept = existing.filter((tag) => typeof tag === 'string' && NOT_A_TYPE.has(tag.toLowerCase()));
  const next = normalizeLabel(label);
  return next ? [...kept, next] : kept;
}

/** Type and color together, for writing a highlight in one go. */
export function typePatch(tags, label) {
  const type = normalizeLabel(label);
  return { tags: withType(tags, type), ...(type ? { color: colorForType(type) } : {}) };
}

/**
 * Types of your own already used in this reading, most used first, offered as
 * one click each. The built-in three are always offered, so they are left out.
 */
export function customTypesUsed(annotations = [], limit = 6) {
  const counts = new Map();
  for (const annotation of annotations) {
    const type = typeOf(annotation);
    if (!type || isBuiltInType(type)) continue;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([type]) => type);
}
