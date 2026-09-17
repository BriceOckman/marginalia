/**
 * The prompt behind auto-study.
 *
 * Auto-study reads a page and returns **vocabulary**: the people, events,
 * documents and terms a student has to recognize later, each with a back that
 * identifies it and says why it matters. Every term is highlighted in the text
 * where it appears and carries a flashcard.
 *
 * It used to do a second thing — pull out the page's key claims, highlight the
 * sentences they rest on, and write question cards about them. That half is
 * gone: a page marked up with both left the reading hard to read, and the
 * question cards asked about understanding, which is the part a reader is
 * better off writing themselves in their notes. What remains is the part a
 * machine is genuinely better at than a tired reader at midnight: never
 * missing a name.
 *
 * The guide, the worked examples and the kind vocabulary (`person`, `event`,
 * `document`, `term`) live in ./vocab.js, kept as text so they can be read,
 * argued with, and unit-tested for the guarantees they make.
 */

import { VOCAB_GUIDE, vocabRule, vocabExampleBlock } from './vocab.js';

/**
 * The system prompt for the auto-study pass.
 *
 * Extraction, not deliberation: the spans it quotes have to be verbatim, or
 * the renderer cannot anchor a highlight to them.
 */
export const STUDY_SYSTEM = [
  'You identify the vocabulary of a reading — the people, events, documents and terms the ' +
    'student must recognize later — each with a back that identifies it and says why it matters.',
  '',
  'Infer the subject of the document from its title and text, and select what belongs to that ' +
    'subject: an imprint, a series editor and a film named in passing are not vocabulary in a ' +
    'politics chapter.',
  '',
  'You output strictly valid JSON when asked to. Quoted spans must be verbatim substrings of ' +
    'the input. Do not think out loud, do not explain, do not use code fences: emit the JSON ' +
    'object and nothing else.',
].join('\n');

/**
 * The user prompt for one unit (a page or a section).
 *
 * @param opts.docTitle
 * @param opts.unitLabel
 * @param opts.text      the unit's text, already clamped by the caller
 * @param opts.maxVocab  vocabulary items at most (null = as many as the text needs)
 * @param opts.covered   terms earlier pages already spent, so this page spends
 *                       itself on what is new
 */
export function studyPrompt({ docTitle, unitLabel, text, maxVocab = null, covered = [] }) {
  const alreadyCovered =
    covered.length > 0
      ? [
          '',
          'Already covered by earlier pages of this document — do NOT propose any of these again, ' +
            'and do not offer one that means the same thing in different words. Spend this ' +
            'page on what is new:',
          covered.map((subject) => `- ${subject}`).join('\n'),
        ].join('\n')
      : '';

  return [
    `Document: ${docTitle}`,
    `Unit: ${unitLabel}`,
    '',
    'Read the text below and return ONLY a JSON object with this exact shape:',
    '',
    '{',
    '  "subject": "...",',
    '  "vocabulary": [ { "term": "...", "kind": "person|event|document|term", "definition": "..." } ]',
    '}',
    '',
    'Vocabulary guide:',
    VOCAB_GUIDE,
    '',
    'Rules:',
    '- subject: two to five words naming the field this document belongs to, inferred from its title and text ("American political science", "cardiac physiology", "early modern European history"). Everything you select must belong to that subject.',
    vocabRule(maxVocab),
    '- "term" must be a verbatim, contiguous span copied exactly from the text, so it can be found and highlighted there. Never paraphrase it, never join separate mentions, and never propose a term that does not appear in the text.',
    '- Skip headings, page numbers, figure captions, references, and everything that is the book rather than the reading: the publisher or imprint, the copyright line, ISBN, series editors, acknowledgements, permissions.',
    '- Skip anything named only as a passing illustration from outside the subject — a film, a novel, a TV show — unless the passage actually analyses it.',
    '- If the unit has nothing worth studying, return an empty array.',
    '- No markdown, no commentary, no code fences: the JSON object only.',
    '',
    alreadyCovered,
    '',
    vocabExampleBlock(),
    '',
    '---',
    '',
    text,
  ].join('\n');
}
