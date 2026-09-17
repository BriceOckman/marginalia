/**
 * Consolidating a folder's flashcards.
 *
 * Non-destructive: this produces a folder-level deck. Each reading keeps its
 * own cards exactly as they were, so nothing you wrote can be lost and the
 * deck can be rebuilt at any time.
 *
 * Cost discipline matters here — a class folder can hold hundreds of cards.
 * So overlap is found in two stages:
 *
 *   1. locally and for free, by normalizing the fronts (case, punctuation,
 *      articles, simple plurals, acronym brackets). Exact matches after that
 *      are certainly duplicates.
 *   2. only the *remaining, undecided* fronts go to the model, batched, to
 *      catch duplicates worded differently.
 *
 * And a group is only sent to the model to be rewritten when its backs
 * actually differ — identical backs merge locally, for nothing.
 *
 * The planning half of this file is pure and unit-tested.
 */
import { normalizeFront } from './textkey.js';
import { labelOf } from './cardlabel.js';

// Re-exported: the folder deck and the page-level duplicate check must agree
// on what "the same card" means.
export { normalizeFront };

const flattenBack = (back) =>
  String(back ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Group cards whose normalized fronts match exactly.
 *
 * @param cards [{ id, front, back, readingId, readingName }]
 * @returns {{groups: Array<{key, cards}>, singles: Array}}
 */
export function groupExact(cards) {
  const buckets = new Map();
  for (const card of cards) {
    const key = normalizeFront(card.front);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(card);
  }

  const groups = [];
  const singles = [];
  for (const [key, bucket] of buckets) {
    if (bucket.length > 1) groups.push({ key, cards: bucket });
    else singles.push(bucket[0]);
  }
  return { groups, singles };
}

/**
 * Does this group need the model to rewrite it? Only when the backs carry
 * different substance — identical or contained backs merge for free.
 */
export function needsModelMerge(group) {
  const backs = group.cards.map((card) => flattenBack(card.back)).filter(Boolean);
  if (backs.length <= 1) return false;

  const longest = backs.reduce((top, back) => (back.length >= top.length ? back : top), '');
  // If every other back is already a substring of the longest, nothing is lost
  // by keeping the longest.
  return !backs.every((back) => longest.includes(back));
}

/**
 * The label for a merged card: the first one its sources carry. Cards that
 * merge are about the same thing, so they rarely disagree; when they do, the
 * earliest reading's word wins rather than the card losing its label entirely.
 */
export function labelForGroup(cards = []) {
  for (const card of cards) {
    const label = labelOf(card);
    if (label) return label;
  }
  return null;
}

/** Merge a group without a model call: shortest front, fullest back. */
export function mergeLocally(group) {
  const fronts = [...group.cards].sort((a, b) => a.front.length - b.front.length);
  const backs = [...group.cards].sort((a, b) => (b.back ?? '').length - (a.back ?? '').length);
  return {
    front: fronts[0].front,
    back: backs[0].back ?? '',
    label: labelForGroup(group.cards),
    mergedFrom: group.cards.map((card) => ({
      id: card.id,
      readingId: card.readingId,
      readingName: card.readingName,
      front: card.front,
    })),
    method: 'local',
  };
}

/**
 * Decide the work before any model call is made, so the UI can say what it is
 * about to spend.
 *
 * @returns {{
 *   exactGroups: Array, localMerges: Array, modelMerges: Array,
 *   singles: Array, candidates: Array, estimate: {groupingBatches, mergeCalls}
 * }}
 */
export function planConsolidation(cards, { batchSize = 60 } = {}) {
  const usable = (cards ?? []).filter((card) => card && String(card.front ?? '').trim());
  const { groups, singles } = groupExact(usable);

  const localMerges = groups.filter((group) => !needsModelMerge(group));
  const modelMerges = groups.filter((group) => needsModelMerge(group));

  return {
    exactGroups: groups,
    localMerges,
    modelMerges,
    singles,
    // Only the cards no local rule could pair up are worth asking about.
    candidates: singles,
    estimate: {
      groupingBatches: Math.ceil(singles.length / batchSize),
      mergeCalls: modelMerges.length,
    },
  };
}

/** Split ids into request-sized batches. */
export function batch(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Turn model-proposed id groups into card groups, ignoring anything already
 * merged locally and any id the model invented.
 */
export function applyModelGroups(candidates, idGroups) {
  const byId = new Map(candidates.map((card) => [card.id, card]));
  const claimed = new Set();
  const groups = [];

  for (const ids of idGroups ?? []) {
    const picked = ids.map((id) => byId.get(id)).filter((card) => card && !claimed.has(card.id));
    if (picked.length < 2) continue;
    for (const card of picked) claimed.add(card.id);
    groups.push({ key: normalizeFront(picked[0].front), cards: picked });
  }

  const leftovers = candidates.filter((card) => !claimed.has(card.id));
  return { groups, leftovers };
}

/**
 * Build the final deck from merged groups and untouched singles, in a stable
 * alphabetical order.
 */
export function assembleDeck({ merged, singles }) {
  const cards = [
    ...merged,
    ...singles.map((card) => ({
      front: card.front,
      back: card.back ?? '',
      label: labelOf(card),
      mergedFrom: [
        { id: card.id, readingId: card.readingId, readingName: card.readingName, front: card.front },
      ],
      method: 'kept',
    })),
  ];

  return cards.sort((a, b) => a.front.localeCompare(b.front, undefined, { sensitivity: 'base' }));
}

/**
 * Run the whole consolidation. `callGroup` and `callMerge` are injected so the
 * flow can be exercised without a model.
 */
export async function consolidate({
  cards,
  subject,
  callGroup,
  callMerge,
  onProgress,
  batchSize = 60,
} = {}) {
  const plan = planConsolidation(cards, { batchSize });
  const merged = [];
  let model = null;

  // Free merges first: identical or contained backs.
  for (const group of plan.localMerges) merged.push(mergeLocally(group));

  const steps =
    plan.modelMerges.length + plan.estimate.groupingBatches + 0; // merges from grouping are added later
  let done = 0;
  const step = (label) => {
    done += 1;
    onProgress?.({ done, total: Math.max(steps, done), label });
  };

  // Ask the model to group only the cards nothing local could pair.
  let discovered = { groups: [], leftovers: plan.candidates };
  if (callGroup && plan.candidates.length > 1) {
    const idGroups = [];
    for (const chunk of batch(plan.candidates, batchSize)) {
      step(`Comparing ${chunk.length} cards`);
      // eslint-disable-next-line no-await-in-loop
      const result = await callGroup({
        terms: chunk.map((card) => ({ id: card.id, front: card.front, hint: card.back })),
        subject,
      });
      model = model ?? result.model;
      idGroups.push(...(result.groups ?? []));
    }
    discovered = applyModelGroups(plan.candidates, idGroups);
  }

  // Rewrite every group whose backs actually differ.
  const toRewrite = [...plan.modelMerges, ...discovered.groups.filter((group) => needsModelMerge(group))];
  const freeFromDiscovered = discovered.groups.filter((group) => !needsModelMerge(group));
  for (const group of freeFromDiscovered) merged.push(mergeLocally(group));

  for (const group of toRewrite) {
    step(`Merging “${group.cards[0].front}”`);
    if (!callMerge) {
      merged.push(mergeLocally(group));
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await callMerge({ cards: group.cards, subject });
      model = model ?? result.model;
      merged.push({
        front: result.front,
        back: result.back,
        label: labelForGroup(group.cards),
        mergedFrom: group.cards.map((card) => ({
          id: card.id,
          readingId: card.readingId,
          readingName: card.readingName,
          front: card.front,
        })),
        method: 'model',
      });
    } catch {
      merged.push(mergeLocally(group)); // a failed rewrite still merges
    }
  }

  const deck = assembleDeck({ merged, singles: discovered.leftovers });
  const groupsMerged = merged.filter((card) => card.mergedFrom.length > 1);

  return {
    cards: deck,
    model,
    stats: {
      input: (cards ?? []).length,
      output: deck.length,
      groups: groupsMerged.length,
      absorbed: groupsMerged.reduce((sum, card) => sum + card.mergedFrom.length, 0) - groupsMerged.length,
      localMerges: merged.filter((card) => card.method === 'local').length,
      modelMerges: merged.filter((card) => card.method === 'model').length,
    },
  };
}
