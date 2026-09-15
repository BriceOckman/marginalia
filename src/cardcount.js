/**
 * How many question cards auto-study should write for one page.
 *
 * Two places can say: the Settings default, which applies to every reading,
 * and a per-reading override stored in that reading's sidecar. The override
 * wins when it is set, so raising it for a dense chapter does not change what
 * the next document does.
 *
 * Pure, so the resolution and its edges are unit-tested.
 */

export const MIN_CARDS = 0;
export const MAX_CARDS = 10;
export const DEFAULT_CARDS = 3;

/** The choices the picker offers. */
export const CARD_CHOICES = Array.from({ length: MAX_CARDS - MIN_CARDS + 1 }, (_, n) => MIN_CARDS + n);

/** A number in range, or null when there is nothing usable to read. */
export function clampCards(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return null;
  return Math.min(MAX_CARDS, Math.max(MIN_CARDS, number));
}

/**
 * The count to send with a study request.
 *
 * @param opts.override  the open reading's own setting, if it has one
 * @param opts.fallback  the Settings default
 */
export function resolveCards({ override, fallback } = {}) {
  return clampCards(override) ?? clampCards(fallback) ?? DEFAULT_CARDS;
}

/** True when this reading is deliberately set apart from the default. */
export function isOverridden({ override, fallback } = {}) {
  const own = clampCards(override);
  return own !== null && own !== (clampCards(fallback) ?? DEFAULT_CARDS);
}

/** The label for one choice in the picker. */
export function labelForCards(count) {
  if (count === 0) return 'No cards';
  return `${count} card${count === 1 ? '' : 's'}`;
}

/** One line under the picker saying what the current choice means. */
export function describeCards({ override, fallback } = {}) {
  const count = resolveCards({ override, fallback });
  const scope = clampCards(override) === null ? 'the default for every reading' : 'this reading only';

  if (count === 0) {
    return `No question cards — key claims are still highlighted (${scope}).`;
  }
  return `At most ${count} question card${count === 1 ? '' : 's'} per page, on what the page most wants you to understand (${scope}).`;
}
