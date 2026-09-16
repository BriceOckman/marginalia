/**
 * Auto-study: as each unit of a document (a PDF page, or a section of an
 * HTML/DOCX document) becomes available, ask the model for the vocabulary
 * worth learning and the facts worth remembering, then:
 *
 *   - vocabulary  → green highlight at its first occurrence + a flashcard
 *                   (term on the front, definition on the back)
 *   - facts       → yellow highlight of the verbatim span
 *
 * Units are processed one at a time (free models are rate-limited), each is
 * recorded in the sidecar so it's never re-studied, and terms are deduped
 * across the whole document so a word gets one card, not one per page.
 *
 * The study loop is decoupled from the open document through a "target":
 * the default target is the document on screen, and background-study supplies
 * a target for a document that was never opened. Each `createAutoStudy`
 * instance owns its own queue and its own attempt tokens, so a foreground
 * run and a background run can never write over each other.
 */
import {
  state,
  addAnnotation,
  addFlashcard,
  markStudied,
  markFailed,
  isStudied,
  persistNow,
} from './store.js';
import { findPhrase, selectorFromText } from './anchor/text.js';
import { resolveCards } from './cardcount.js';
import { createDuplicateIndex, coveredSubjects } from './dedupe.js';

export const VOCAB_COLOR = 'green';
export const FACT_COLOR = 'yellow';

/**
 * Hard ceiling per unit, covering OCR plus the model round trip. The model
 * call has its own timeout in the main process; this is the backstop that
 * guarantees the queue always advances even if something upstream hangs.
 */
const UNIT_TIMEOUT_MS = 240000;

/** Give up on the document after this many units fail back-to-back. */
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * A study target answers "where do results go and what counts as done".
 * The open-document target below preserves the historical behavior; see
 * bgstudy.js for the background target.
 */
export function openDocumentTarget() {
  return {
    enabled: () => Boolean(state.doc && state.settings?.autoStudy && state.settings?.hasApiKey),
    docTitle: () => state.doc.name,
    maxCards: () =>
      resolveCards({
        override: state.sidecar?.studyOptions?.cardsPerPage,
        fallback: state.settings?.autoStudyMaxCards,
      }),
    coverage: () =>
      coveredSubjects([
        ...(state.sidecar?.flashcards ?? []),
        ...(state.sidecar?.annotations ?? [])
          .filter((annotation) => annotation.tags?.includes('vocab'))
          .map((annotation) => ({ front: annotation.selector?.exact ?? '' })),
      ]),
    isStudied: (key) => isStudied(key),
    markStudied: (key, info) => markStudied(key, info),
    markFailed: (key, info) => markFailed(key, info),
    annotations: () => state.sidecar?.annotations ?? [],
    flashcards: () => state.sidecar?.flashcards ?? [],
    addAnnotation: (fields) => addAnnotation(fields),
    addFlashcard: (fields) => addFlashcard(fields),
    flush: () => persistNow(),
  };
}

export function createAutoStudy({ onStatus, onChange, unitTimeoutMs = UNIT_TIMEOUT_MS, target = null, beforeUnit = null } = {}) {
  const studyTarget = target ?? openDocumentTarget();
  const queue = [];
  const queued = new Set();
  let running = false;
  let cancelled = false;
  let deferred = []; // units left over when a run stopped early
  let current = null; // the unit in flight, so the UI can mark that page busy
  let session = 0; // bumps on reset so a stale run can't write into a new document
  /**
   * unit key -> the number of the attempt currently entitled to write.
   *
   * A unit that times out is abandoned by the queue, but its request is still
   * in flight and will answer eventually. Letting that answer apply its
   * highlights, or record a verdict, is how a page ended up marked "auto-study
   * failed" while visibly carrying its notes. Only the newest attempt for a
   * unit may write anything.
   */
  const attempts = new Map();

  /**
   * Everything the deck already covers, as one index: the cards, plus the
   * vocabulary highlights (whose term is the card front) and the fact
   * highlights (whose quote is the claim). Built fresh for each page, so a
   * card written two pages ago is already in it.
   */
  function existingIndex() {
    const cards = [];
    for (const card of studyTarget.flashcards()) {
      if (card.front) {
        cards.push({
          id: card.id,
          front: card.front,
          back: card.back ?? '',
          kind: card.tags?.includes('vocab') ? 'term' : 'card',
        });
      }
    }
    for (const annotation of studyTarget.annotations()) {
      const exact = annotation.selector?.exact ?? '';
      if (!exact) continue;
      if (annotation.tags?.includes('vocab')) {
        cards.push({ id: annotation.id, front: exact, back: annotation.note ?? '', kind: 'term' });
      } else if (annotation.tags?.includes('fact')) {
        // A fact highlight has no front; its quote is the claim.
        cards.push({ id: annotation.id, front: '', back: exact, kind: 'quote' });
      }
    }
    return createDuplicateIndex(cards);
  }

  function existingQuotes() {
    const quotes = new Set();
    for (const annotation of studyTarget.annotations()) {
      quotes.add(annotation.selector.exact.replace(/\s+/g, ' ').trim().toLowerCase());
    }
    return quotes;
  }

  /**
   * Apply one unit's results. `window` restricts the search to a slice of the
   * scope's text (HTML sections share the single 'body' scope).
   */
  function apply(unit, items, text) {
    const index = existingIndex();
    const quotes = existingQuotes();
    const windowStart = unit.window?.start ?? 0;
    const windowEnd = unit.window?.end ?? text.length;
    const slice = text.slice(windowStart, windowEnd);
    let vocab = 0;
    let facts = 0;
    let cards = 0;
    let duplicates = 0;

    for (const { term, definition, kind = 'term' } of items.vocabulary) {
      // "Super PACs" must not join "Super PAC"; nor a second card for a term
      // whose definition the deck already carries under another wording.
      if (index.has({ front: term, back: definition }, { kinds: ['term', 'card'] })) {
        duplicates += 1;
        continue;
      }
      const hit = findPhrase(slice, term);
      if (!hit) continue;
      const start = windowStart + hit.start;
      const end = windowStart + hit.end;
      const selector = selectorFromText(text, start, end);
      const annotation = studyTarget.addAnnotation({
        scope: unit.scope,
        selector,
        color: VOCAB_COLOR,
        note: definition,
        pageLabel: unit.label,
        tags: ['vocab', kind, 'auto'],
      });
      // The kind rides along as a tag, so "person" or "event" in the card
      // search finds every card of that kind.
      studyTarget.addFlashcard({
        front: selector.exact,
        back: definition,
        annotationId: annotation.id,
        source: unit.label ?? '',
        tags: ['vocab', kind, 'auto'],
      });
      index.add({ id: annotation.id, front: selector.exact, back: definition, kind: 'term' });
      vocab += 1;
    }

    for (const { quote, cards: factCards = [] } of items.facts) {
      const hit = findPhrase(slice, quote);
      if (!hit) continue; // a sentence that isn't in the text takes its cards with it
      const start = windowStart + hit.start;
      const end = windowStart + hit.end;
      const selector = selectorFromText(text, start, end);
      const key = selector.exact.replace(/\s+/g, ' ').trim().toLowerCase();
      if (quotes.has(key)) continue;
      // A sentence on this page that makes the same claim as one already
      // highlighted elsewhere: skip it, and its cards with it.
      if (index.has({ front: '', back: selector.exact }, { kinds: ['quote'] })) {
        duplicates += 1;
        continue;
      }
      const annotation = studyTarget.addAnnotation({
        scope: unit.scope,
        selector,
        color: FACT_COLOR,
        note: '',
        pageLabel: unit.label,
        tags: ['fact', 'auto'],
      });
      quotes.add(key);
      index.add({ id: annotation.id, front: '', back: selector.exact, kind: 'quote' });
      facts += 1;

      // The fact's Q/A cards, each linked to the sentence it came from.
      for (const card of factCards) {
        const front = String(card.front ?? '').trim();
        const back = String(card.back ?? '').trim();
        if (!front || !back) continue;
        // The four-cards-about-one-projection case: a different question
        // resting on the same claim is still the same card.
        // Compared against cards and terms only: a card is nearly always
        // contained in the sentence it was written from.
        if (index.has({ front, back }, { kinds: ['card', 'term'] })) {
          duplicates += 1;
          continue;
        }
        studyTarget.addFlashcard({
          front,
          back,
          annotationId: annotation.id,
          source: unit.label ?? '',
          tags: ['fact', 'auto'],
        });
        index.add({ front, back, kind: 'card' });
        cards += 1;
      }
    }

    return {
      vocab,
      facts,
      cards,
      duplicates,
      missedVocab: items.vocabulary.length - vocab,
      missedFacts: items.facts.length - facts,
    };
  }

  /** Is this attempt still the one allowed to write for its unit? */
  function isCurrentAttempt(unit, token, mySession) {
    return mySession === session && attempts.get(unit.key) === token;
  }

  async function studyOne(unit, mySession, token) {
    const text = await unit.getText();
    if (!isCurrentAttempt(unit, token, mySession)) return null;
    if (!text || text.replace(/\s+/g, '').length < 80) {
      studyTarget.markStudied(unit.key, { skipped: 'too short' });
      return { vocab: 0, facts: 0, cards: 0, duplicates: 0 };
    }

    const windowStart = unit.window?.start ?? 0;
    const windowEnd = unit.window?.end ?? text.length;
    const unitText = text.slice(windowStart, windowEnd);

    const items = await window.api.ai.study({
      docTitle: studyTarget.docTitle(),
      unitLabel: unit.label ?? unit.key,
      text: unitText,
      // This reading's own choice when it has one, else the Settings default.
      maxCards: studyTarget.maxCards(),
      // Cheapest deduplication of all: tell the model what the deck already
      // covers so it proposes something new instead of repeats we discard.
      covered: studyTarget.coverage(),
    });
    // The request may have outlived its attempt: the queue timed it out and
    // moved on, and the page may since have been studied by a newer one.
    if (!isCurrentAttempt(unit, token, mySession)) return null;

    const result = apply(unit, items, text);
    studyTarget.markStudied(unit.key, {
      label: unit.label,
      model: items.model,
      vocab: result.vocab,
      facts: result.facts,
      cards: result.cards,
      duplicates: result.duplicates || undefined,
      subject: items.subject || undefined,
      proposed: {
        vocab: items.vocabulary.length,
        facts: items.facts.length,
        cards: items.facts.reduce((sum, fact) => sum + (fact.cards?.length ?? 0), 0),
      },
      offSubject: items.offSubject?.length || undefined,
      droppedCards: items.droppedCards || undefined,
      truncated: items.truncated || undefined,
      retried: items.retried || undefined,
    });
    return result;
  }

  /** Never await an unbounded promise: a stalled unit must not wedge the queue. */
  function withTimeout(promise, unit) {
    let timer = null;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out after ${Math.round(unitTimeoutMs / 1000)}s on ${unit.label ?? unit.key}.`)),
          unitTimeoutMs
        );
      }),
    ]).finally(() => clearTimeout(timer));
  }

  async function drain() {
    if (running) return;
    running = true;
    const mySession = session;
    const totals = { vocab: 0, facts: 0, cards: 0, duplicates: 0, units: 0 };
    let failed = 0;
    let consecutiveFailures = 0;
    let stoppedBy = null;

    try {
      while (queue.length > 0 && !cancelled && mySession === session) {
        // Background runs wait here until the foreground is idle: the page
        // in flight always wraps up before yielding. A stop() that lands
        // mid-wait is honored on the way out.
        await beforeUnit?.();
        if (cancelled || mySession !== session) break;

        const unit = queue.shift();
        queued.delete(unit.key);
        if (studyTarget.isStudied(unit.key) && !unit.force) continue;

        current = unit;
        const token = (attempts.get(unit.key) ?? 0) + 1;
        attempts.set(unit.key, token);
        onStatus?.({
          kind: 'study',
          label: unit.label ?? unit.key,
          key: unit.key,
          scope: unit.scope,
          pending: queue.length,
        });
        try {
          const result = await withTimeout(studyOne(unit, mySession, token), unit);
          if (result) {
            totals.vocab += result.vocab;
            totals.facts += result.facts;
            totals.cards += result.cards ?? 0;
            totals.duplicates += result.duplicates ?? 0;
            totals.units += 1;
            consecutiveFailures = 0;
            onChange?.(unit.scope);
          }
        } catch (err) {
          consecutiveFailures += 1;
          console.error('[autostudy]', unit.key, err);
          // Recorded, so the sidebar can show it and offer a retry. Not marked
          // studied, so it comes back on the next pass. But a verdict from an
          // attempt that has been superseded — or on a page a later attempt
          // has already studied — must not overwrite the good result.
          const superseded = attempts.get(unit.key) !== token;
          if (!superseded) {
            // Give up on this attempt for good: its request may still be in
            // flight, and whatever it eventually answers is no longer wanted.
            attempts.set(unit.key, token + 1);
            // A page a newer attempt has already studied keeps its result;
            // recording the stale verdict is what left "auto-study failed"
            // sitting on top of a page that plainly had its notes.
            if (!studyTarget.isStudied(unit.key)) {
              studyTarget.markFailed(unit.key, { error: err.message, label: unit.label });
              failed += 1; // only what is actually recorded, so the toast and the ledger agree
            }
          }
          onChange?.(unit.scope); // the page chrome must stop saying "Studying…" either way

          // Configuration problems will fail on every remaining unit too.
          if (/API key|rejected|credits|model not found/i.test(err.message)) {
            stoppedBy = err.message;
            break;
          }
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            stoppedBy = `Auto-study paused after ${consecutiveFailures} failures in a row. Last error: ${err.message}`;
            break;
          }
        }
      }
    } finally {
      // Whatever is left is deferred, never dropped: a stop or a breaker trip
      // used to silently discard every page the reader had scrolled past.
      const remaining = queue.splice(0, queue.length);
      queued.clear();
      deferred = cancelled ? [] : [...deferred, ...remaining];

      running = false;
      current = null;
      onStatus?.({
        kind: 'study-done',
        totals,
        failed,
        stoppedBy,
        cancelled,
        deferred: deferred.length,
      });
      cancelled = false;
    }
  }

  return {
    /**
     * @param unit {key, scope, label, getText():Promise<string>, window?:{start,end}}
     * @param opts {front?: boolean, force?: boolean}  front jumps the queue
     *   (the page in view); force re-studies even if already recorded
     */
    enqueue(unit, { front = false, force = false } = {}) {
      if (!studyTarget.enabled()) return;
      if (!force && studyTarget.isStudied(unit.key)) return;

      if (queued.has(unit.key)) {
        if (!front) return;
        // Already waiting: promote it so the page being read is studied next.
        const at = queue.findIndex((item) => item.key === unit.key);
        if (at > 0) queue.unshift(...queue.splice(at, 1));
        return;
      }

      queued.add(unit.key);
      const entry = force ? { ...unit, force: true } : unit;
      if (front) queue.unshift(entry);
      else queue.push(entry);
      drain().catch(console.error);
    },
    enqueueAll(units, opts) {
      for (const unit of units) this.enqueue(unit, opts);
    },
    /** Put back whatever a stop or a breaker trip left over. */
    resume() {
      const pending = deferred;
      deferred = [];
      this.enqueueAll(pending);
      return pending.length;
    },
    deferredCount: () => deferred.length,
    /** Force a re-run even if a unit was already studied (used by "Study again"). */
    forceAll(units) {
      for (const unit of units) {
        if (queued.has(unit.key)) continue;
        queued.add(unit.key);
        queue.push({ ...unit, force: true });
      }
      drain().catch(console.error);
    },
    /** Stop after the unit in flight; anything queued is discarded. */
    stop() {
      cancelled = true;
    },
    reset() {
      session += 1;
      queue.length = 0;
      queued.clear();
      attempts.clear(); // a new document; nothing in flight may write into it
      deferred = [];
      cancelled = false;
    },
    isRunning: () => running,
    /** The unit being studied right now, or null. */
    currentKey: () => (running ? current?.key ?? null : null),
    isQueued: (key) => queued.has(key),
    pending: () => queue.length + (running ? 1 : 0),
  };
}
