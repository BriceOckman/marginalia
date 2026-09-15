/**
 * Parsing the two consolidation replies: term groupings and a merged card.
 * Same forgiveness as the other passes; pure, so it is unit-tested.
 */
import { stripReasoning, repairTruncatedJson } from './studyjson.js';

function candidates(raw) {
  const out = [];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) out.push(fenced[1]);
  out.push(raw);
  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) out.push(raw.slice(firstBrace, lastBrace + 1));
  const firstBracket = raw.indexOf('[');
  const lastBracket = raw.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) out.push(raw.slice(firstBracket, lastBracket + 1));
  return out;
}

function tryParse(raw) {
  for (const candidate of candidates(raw)) {
    try {
      return JSON.parse(candidate.trim());
    } catch {
      /* next */
    }
  }
  const brace = raw.indexOf('{');
  if (brace !== -1) {
    const patched = repairTruncatedJson(raw.slice(brace));
    if (patched) {
      try {
        return JSON.parse(patched);
      } catch {
        /* fall through */
      }
    }
  }
  return null;
}

/**
 * Groups of ids that mean the same thing.
 *
 * A model that finds nothing to merge is a normal, common outcome, so an
 * unparseable or empty reply yields `[]` rather than throwing — failing to
 * merge is not an error, it just leaves the cards as they are.
 */
export function parseGroupsJson(text) {
  const raw = stripReasoning(text);
  if (!raw) return [];

  const parsed = tryParse(raw);
  if (!parsed) return [];

  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.groups) ? parsed.groups : [];

  return list
    .map((group) => {
      const ids = Array.isArray(group)
        ? group
        : Array.isArray(group?.ids)
          ? group.ids
          : Array.isArray(group?.cards)
            ? group.cards
            : [];
      return ids.map((id) => String(id ?? '').trim()).filter(Boolean);
    })
    .filter((group) => group.length >= 2);
}

/** The merged card. Missing pieces come back empty so the caller can fall back. */
export function parseMergedCard(text) {
  const raw = stripReasoning(text);
  const parsed = raw ? tryParse(raw) : null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { front: '', back: '' };

  const pick = (...keys) => {
    for (const key of keys) {
      const value = parsed[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  };

  return { front: pick('front', 'term', 'question'), back: pick('back', 'definition', 'answer') };
}
