/**
 * Keeping study items on the subject of the reading.
 *
 * Every page of a textbook carries text that is not the reading: the
 * publisher's imprint and copyright line, the series editor, the permissions
 * notice, the running head. And every chapter reaches for an illustration
 * from outside its field — a film, a novel, a TV show — that the course will
 * never test you on. Both kinds turn into confident, useless flashcards:
 * "Sage" as a key term in a political science chapter, "The Big Short" as
 * vocabulary in one on campaign finance.
 *
 * The model is told to skip them (see prompts/anki.js). This is the net
 * underneath: pure string checks, no model call, applied to the reply.
 */

/** Imprints and front-matter words that are never the subject of a reading. */
const PUBLISHING = [
  // Imprints. Deliberately matched as whole words so "Sage" the herb, or a
  // person called Wiley, is not caught by the bare name alone.
  /^(sage|sage publications|sage publishing)$/i,
  /^(routledge|pearson|wiley|blackwell|springer|elsevier|palgrave|macmillan|bloomsbury|prentice hall|mcgraw[- ]hill|cengage|w\.? ?w\.? norton|norton & company|penguin( books)?|random house|vintage|harpercollins|simon & schuster|little, brown)$/i,
  /^(oxford|cambridge|harvard|princeton|yale|columbia|stanford|chicago|california|michigan|cornell)? ?university press$/i,
  /^university of [a-z ]+ press$/i,
  /^(thousand oaks|newbury park)$/i,
  // Front and back matter.
  /^(isbn|issn|doi|copyright|all rights reserved|library of congress|cataloging[- ]in[- ]publication)$/i,
  /^(acknowledg(e)?ments?|preface|foreword|table of contents|contents|index|glossary|bibliography|references|works cited|further reading|about the authors?|editor(-| )in(-| )chief|permissions?|credits?)$/i,
  /^(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) (edition|printing)$/i,
  /^(printed in|reprinted with permission|used with permission)$/i,
];

/** A definition that describes the item as a work of entertainment. */
const ENTERTAINMENT =
  /\b(film|movie|documentary|television series|tv series|tv show|sitcom|miniseries|novel|video game|album|song|podcast|comic (book|strip)|graphic novel)\b/i;

/** Subjects for which a film or a novel IS the subject matter. */
const MEDIA_SUBJECT =
  /\b(film|cinema|movie|media|literature|literary|fiction|novel|drama|theatre|theater|art|music|culture|cultural studies|journalism|communication)\b/i;

/** A definition that describes the item as part of the book's apparatus. */
const APPARATUS =
  /\b(publisher|publishing (house|company)|imprint|copyright holder|the press that|series editor|typesetter|printing house)\b/i;

const clean = (text) =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/** An imprint, a copyright line, a heading from the front matter. */
export function isPublishingNoise(term, definition = '') {
  const name = clean(term).replace(/[.,;:]+$/, '');
  if (!name) return true;
  if (PUBLISHING.some((pattern) => pattern.test(name))) return true;
  if (APPARATUS.test(clean(definition))) return true;
  // "© 2019 SAGE Publications, Inc." as a highlighted "term".
  if (/©|\ball rights reserved\b|\bisbn\b/i.test(name)) return true;
  return false;
}

/**
 * A film or novel named in passing to illustrate a point, in a reading that
 * is not about films or novels. The model tells us what the document is
 * about; when it does not, nothing is dropped on this rule.
 */
export function isOffSubject({ definition = '', subject = '' } = {}) {
  if (!subject) return false;
  if (MEDIA_SUBJECT.test(subject)) return false;
  return ENTERTAINMENT.test(clean(definition));
}

/**
 * Filter a page's vocabulary.
 *
 * @returns {{kept: Array, dropped: Array<{term, reason}>}}
 */
export function filterVocabulary(items = [], { subject = '' } = {}) {
  const kept = [];
  const dropped = [];
  for (const item of items) {
    if (isPublishingNoise(item.term, item.definition)) {
      dropped.push({ term: item.term, reason: 'publishing' });
      continue;
    }
    if (isOffSubject({ definition: item.definition, subject })) {
      dropped.push({ term: item.term, reason: 'off-subject' });
      continue;
    }
    kept.push(item);
  }
  return { kept, dropped };
}

/** The same net for the quoted claims: a copyright line is not a key fact. */
export function isNoiseQuote(quote) {
  const text = clean(quote);
  if (!text) return true;
  if (/©|\ball rights reserved\b|\bisbn\b|\bissn\b|cataloging-in-publication/i.test(text)) return true;
  if (/^(printed|published|reprinted|typeset|distributed) (in|by|with)\b/i.test(text)) return true;
  if (/\b(sage|routledge|pearson|wiley|springer|elsevier|palgrave|macmillan|cengage) publi(cations|shing)\b/i.test(text)) {
    return true;
  }
  return false;
}

/** Filter a page's facts, keeping each one's cards with it. */
export function filterFacts(facts = []) {
  const kept = [];
  const dropped = [];
  for (const fact of facts) {
    if (isNoiseQuote(fact.quote)) dropped.push({ quote: fact.quote, reason: 'publishing' });
    else kept.push(fact);
  }
  return { kept, dropped };
}
