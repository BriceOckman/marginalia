import {
  state,
  studyFailures,
  updateAnnotation,
  removeAnnotation,
  updateFlashcard,
  removeFlashcard,
  getSectionSummary,
  getConversation,
  removeConversation,
} from '../store.js';
import { el, renderMarkdown, relativeTime, truncate, thinkingIndicator, debounce, computeRows, COMPOSER_MIN_ROWS } from '../util.js';
import { filterCards, markSegments, newestFirst } from '../cardsearch.js';
import { reviewQueue, liveIndex } from '../cardreview.js';
import { labelOf, isKnownLabel, withLabel, KNOWN_LABELS } from '../cardlabel.js';
import { HIGHLIGHT_TYPES, typeOf, typePatch, customTypesUsed, isBuiltInType } from '../hltypes.js';
import { openLabelMenu } from './labelmenu.js';
import { validateCustomSection, nextCustomId, freshCustomSections, buildSectionEntries, CUSTOM_ID_PREFIX } from '../sections.js';

const COLOR_VAR = {
  yellow: 'var(--hl-yellow-solid)',
  green: 'var(--hl-green-solid)',
  blue: 'var(--hl-blue-solid)',
  pink: 'var(--hl-pink-solid)',
  purple: 'var(--hl-purple-solid)',
};

function emptyState(title, body) {
  return el('div', { class: 'empty' }, el('strong', { text: title }), body);
}

/* ------------------------------------------------------------------ */
/* Highlights (annotations)                                                */
/* ------------------------------------------------------------------ */

/**
 * The highlight whose note is being written, and what has been written into
 * it so far.
 *
 * This panel rebuilds itself from scratch on every store emit, and making a
 * highlight emits twice — once for the annotation, once for the debounced
 * "saved" that follows it being written to disk. Pressing Note on a fresh
 * highlight therefore opened the box and then, a fraction of a second later,
 * a redraw took it away again along with whatever had been typed. So the
 * panel remembers the box across a rebuild and puts it back.
 */
let openNote = null; // { id, draft }

/**
 * True while this panel is rebuilding itself.
 *
 * Detaching the note box blurs it, and that blur cannot be told from the
 * reader clicking away unless the panel says which it is: asking the DOM does
 * not work, because the browser fires the blur before the removal has settled
 * and the box still reports itself as connected.
 */
let rebuilding = false;

export function renderHighlights(host, app) {
  const annotations = [...(state.sidecar?.annotations ?? [])].sort(compareAnnotations);
  // Whether the reader was typing in the note box, so the caret can go back
  // where it was rather than being handed to the document.
  const wasTyping = host.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA';

  rebuilding = true;
  try {
    host.replaceChildren();

    host.append(studyHeader(app));
    const failures = studyFailures();
    if (failures.length > 0) host.append(studyFailureNotice(failures, app));

    if (annotations.length === 0) {
      host.append(
        emptyState(
          'No highlights yet',
          'Select any text in the document to highlight it, attach a note, or turn it into a flashcard.'
        )
      );
      return;
    }

    for (const annotation of annotations) {
      host.append(noteCard(annotation, app));
    }

    restoreNoteEditor(host, annotations, app, wasTyping);
  } finally {
    rebuilding = false;
  }
}

/** Put the note box back after a rebuild, with its draft and its caret. */
function restoreNoteEditor(host, annotations, app, wasTyping) {
  if (!openNote) return;
  const annotation = annotations.find((item) => item.id === openNote.id);
  const card = host.querySelector(`.anno[data-id="${CSS.escape(openNote.id)}"]`);
  if (!annotation || !card) {
    // The highlight it belonged to is gone (deleted, or a different reading).
    openNote = null;
    return;
  }
  openNoteEditor(card, annotation, app, { draft: openNote.draft, focus: wasTyping });
}

/** Coverage, controls, and the colour legend for the auto-study pass. */
function studyHeader(app) {
  const ledger = state.sidecar?.autoStudy ?? {};
  const entries = Object.values(ledger);
  const done = entries.filter((entry) => !entry.error).length;
  const unit = app.viewer?.type === 'pdf' ? 'page' : 'section';
  const total = app.viewer?.type === 'pdf' ? app.viewer.pageCount : (app.sections?.length ?? 0);

  let coverage;
  if (done === 0) coverage = 'not auto-studied yet';
  else if (total) coverage = `auto-studied ${done} of ${total} ${unit}s`;
  else coverage = `auto-studied ${done} ${unit}${done === 1 ? '' : 's'}`;

  const deferred = app.autoStudy?.deferredCount?.() ?? 0;
  const allStudied = total > 0 && done >= total;

  const controls = el(
    'div',
    { style: 'display:flex;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap;' },
    el('span', { style: 'font-size:11px;color:var(--text-faint);', text: coverage }),
    el('div', { style: 'flex:1' }),
    app.autoStudy?.isRunning()
      ? el('button', {
          class: 'btn',
          text: 'Stop studying',
          title: 'Finish the page in flight, then stop',
          onclick: () => app.stopStudy(),
        })
      : el('button', {
          // The panel's own doing-something button, like "+ New card" on the
          // Flashcards tab and "Create quiz" on the Quiz tab.
          class: 'btn btn-primary',
          text: done ? 'Study the rest' : 'Study document',
          title: allStudied
            ? 'Every page is already studied'
            : app.viewer?.type === 'pdf'
              ? 'Queue a background study of every unstudied page — it keeps going on its own and its results land here live'
              : 'Highlight the vocabulary, with a card for each term, on every unstudied section',
          disabled: allStudied,
          onclick: () => app.studyDocument(),
        }),
    deferred > 0 && !app.autoStudy?.isRunning()
      ? el('button', {
          class: 'link-btn',
          text: `Resume (${deferred})`,
          title: 'Continue with the pages left over when the last run stopped',
          onclick: () => app.resumeStudy(),
        })
      : null,
    done
      ? el('button', {
          class: 'link-btn',
          text: 'Study again',
          title: 'Run the study pass again on every page; existing highlights and cards are kept',
          onclick: () => app.studyAgain(),
        })
      : null
  );

  return el('div', { style: 'margin-bottom:12px;' }, controls);
}

/**
 * Failures used to reach only the developer console. They are recorded in the
 * sidecar now, so the reader can see which pages were missed and why.
 */
function studyFailureNotice(failures, app) {
  const list = el('div', { style: 'display:flex;flex-direction:column;gap:4px;margin:6px 0 10px;' });
  for (const failure of failures.slice(0, 6)) {
    list.append(
      el(
        'div',
        { style: 'font-size:11.5px;line-height:1.45;color:var(--text-dim);' },
        el('strong', { text: failure.label ?? failure.key }),
        ' — ',
        truncate(failure.error, 180)
      )
    );
  }
  if (failures.length > 6) {
    list.append(
      el('div', {
        style: 'font-size:11px;color:var(--text-faint);',
        text: `…and ${failures.length - 6} more.`,
      })
    );
  }

  return el(
    'div',
    { class: 'study-failures' },
    el(
      'div',
      { style: 'display:flex;align-items:center;gap:8px;' },
      el('strong', {
        style: 'font-size:12px;',
        text: `${failures.length} ${app.viewer?.type === 'pdf' ? 'page' : 'section'}${failures.length === 1 ? '' : 's'} could not be studied`,
      }),
      el('div', { style: 'flex:1' }),
      el('button', { class: 'link-btn', text: 'Retry', onclick: () => app.retryFailedStudy() })
    ),
    list,
    el('div', {
      style: 'font-size:11px;color:var(--text-faint);',
      text: 'If the same pages keep failing, the model is usually the cause — very small models struggle to return valid JSON. Try a larger one in Settings.',
    })
  );
}

function compareAnnotations(a, b) {
  const pageA = Number(String(a.scope).split(':')[1] ?? 0);
  const pageB = Number(String(b.scope).split(':')[1] ?? 0);
  if (pageA !== pageB) return pageA - pageB;
  return (a.selector?.start ?? 0) - (b.selector?.start ?? 0);
}

function noteCard(annotation, app) {
  const status = app.highlighter?.statusOf(annotation.id);
  const isActive = state.activeAnnotationId === annotation.id;

  const swatch = el('div', { class: 'anno-swatch' });
  swatch.style.background = COLOR_VAR[annotation.color] ?? COLOR_VAR.yellow;

  const quote = el('p', {
    class: 'anno-quote is-clamped',
    text: truncate(annotation.selector?.exact ?? '', 600),
  });

  const card = el(
    'div',
    {
      class: `anno${isActive ? ' is-active' : ''}`,
      'data-id': annotation.id,
      onclick: () => app.focusAnnotation(annotation.id),
    },
    swatch,
    quote
  );

  // The note is written by clicking it, and the passage starts the same note.
  // The passage itself is never editable: it is what the document says, and
  // the anchor matches on it.
  card.append(noteDisplay(annotation, annotation.note, card, app));
  quote.addEventListener('click', (event) => {
    event.stopPropagation();
    app.focusAnnotation(annotation.id);
    openNoteEditor(card, annotation, app);
  });

  const meta = el('div', { class: 'anno-meta' });
  meta.append(typeChip(annotation, app));
  if (annotation.pageLabel) meta.append(el('span', { text: annotation.pageLabel }));
  meta.append(el('span', { text: relativeTime(annotation.createdAt) }));
  if (status === 'missing') {
    meta.append(
      el('span', {
        class: 'stale',
        text: 'not found',
        title: 'This passage could not be located in the current version of the document.',
      })
    );
  } else if (status === 'fuzzy') {
    meta.append(
      el('span', { class: 'stale', text: 'approximate', title: 'Re-anchored by text match.' })
    );
  }

  const actions = el('div', { class: 'anno-actions' });
  actions.append(
    linkButton('Card', (event) => {
      event.stopPropagation();
      app.createCardFromAnnotation(annotation.id);
    }),
    linkButton('Ask', (event) => {
      event.stopPropagation();
      app.askAbout(annotation.id);
    }),
    linkButton('Delete', (event) => {
      event.stopPropagation();
      removeAnnotation(annotation.id);
    }, 'danger')
  );
  meta.append(actions);
  card.append(meta);

  return card;
}

function linkButton(label, onClick, extra = '') {
  return el('button', { class: `link-btn ${extra}`, text: label, onclick: onClick });
}

/**
 * The note as it reads when it is not being written: a line of text, or an
 * invitation to write one. Clicking it opens the box.
 */
function noteDisplay(annotation, text, card, app) {
  const note = String(text ?? '').trim();
  const node = el('div', {
    class: `anno-note${note ? '' : ' is-empty'}`,
    text: note || 'Add a note…',
  });
  node.addEventListener('click', (event) => {
    event.stopPropagation();
    app.focusAnnotation?.(annotation.id);
    openNoteEditor(card, annotation, app);
  });
  return node;
}

/**
 * The note on a highlight, edited in place.
 *
 * There is no Save: the note is written as it is typed, the way the notes
 * sheet is, and the box closes when you click away. Escape puts back what was
 * there when you started, for a change you did not mean to make.
 *
 * @param opts.draft  text to put in the box instead of the stored note (a
 *                    draft being restored after a rebuild)
 * @param opts.focus  whether to put the caret in the box
 */
function openNoteEditor(card, annotation, app, { draft = null, focus = true } = {}) {
  const existing = card.querySelector('.note-editor');
  if (existing) {
    if (focus) existing.querySelector('textarea')?.focus();
    return;
  }

  const textarea = el('textarea', { class: 'anno-note-input', rows: 3, placeholder: 'Your note…' });
  const before = annotation.note ?? '';
  textarea.value = draft ?? before;
  openNote = { id: annotation.id, draft: textarea.value };

  const save = debounce(() => updateAnnotation(annotation.id, { note: textarea.value.trim() }), 500);
  let closing = false;

  /**
   * Put the plain note back in the box's place.
   *
   * Deliberately not a re-render: this runs from a blur handler, and a blur
   * can be the panel rebuilding around it — asking for another rebuild from
   * inside that one is what made the browser complain about a node moving
   * mid-replace.
   */
  const close = (text) => {
    if (closing) return;
    closing = true;
    openNote = null;
    if (editor.isConnected) editor.replaceWith(noteDisplay(annotation, text, card, app));
  };

  textarea.addEventListener('input', () => {
    openNote = { id: annotation.id, draft: textarea.value };
    save();
  });
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      save.cancel?.();
      textarea.value = before;
      updateAnnotation(annotation.id, { note: before.trim() });
      textarea.blur();
    }
  });
  textarea.addEventListener('blur', () => {
    const text = textarea.value.trim();
    save.cancel?.();

    // Two very different things look like a blur. The reader clicking away is
    // one, and the box should close. The panel rebuilding around the box is
    // the other — the browser blurs a node it detaches — and there the box is
    // about to be put back, draft and caret and all, so it must not be
    // forgotten on the way through.
    if (!rebuilding) close(text);

    if (text !== (annotation.note ?? '').trim()) updateAnnotation(annotation.id, { note: text });
  });

  const editor = el('div', { class: 'note-editor' }, textarea);
  editor.addEventListener('click', (event) => event.stopPropagation());
  card.querySelector('.anno-note')?.replaceWith(editor);

  if (focus) {
    textarea.focus();
    // The caret goes to the end, where writing carries on from.
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }
}

/* ------------------------------------------------------------------ */
/* Flashcards                                                          */
/* ------------------------------------------------------------------ */

/**
 * A search box for a card list. Keeps focus and caret across re-renders by
 * restoring them after the host is rebuilt.
 *
 * By default typing applies the search after a short pause (one render per
 * pause instead of per keystroke). With `applyOnEnterOnly`, typing never
 * applies anything: the search runs only when Enter is pressed (Escape still
 * clears it at once). That mode is for lists where any mid-typing re-render
 * would rebuild the box from under the caret.
 */
export function searchBox(value, onInput, { placeholder = 'Search cards', delay = 140, applyOnEnterOnly = false } = {}) {
  const input = el('input', {
    class: 'card-search',
    type: 'search',
    placeholder,
    value: value ?? '',
    'aria-label': placeholder,
    spellcheck: 'false',
  });

  // Re-rendering a few hundred cards on every keystroke is what made typing
  // here feel like the app had hung. One render per pause instead.
  let timer = null;
  const fire = (next) => {
    clearTimeout(timer);
    timer = null;
    onInput(next);
  };
  if (!applyOnEnterOnly) {
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => fire(input.value), delay);
    });
    input.addEventListener('blur', () => {
      if (timer) fire(input.value);
    });
  }
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      input.value = '';
      fire('');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      fire(input.value);
    }
  });
  return input;
}

/** How many cards are built at once before a "show more" takes over. */
export const CARD_PAGE_SIZE = 80;

/** Restore focus to the search box after a re-render replaced it. */
export function refocusSearch(host) {
  const input = host.querySelector('.card-search');
  if (input && document.activeElement !== input && host.dataset.searchFocused === 'true') {
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }
}

/** Text with the search tokens wrapped in <mark>. */
export function markedText(text, tokens) {
  return markSegments(text, tokens).map((segment) =>
    segment.hit ? el('mark', { text: segment.text }) : document.createTextNode(segment.text)
  );
}

export function renderCards(host, app) {
  // A review session takes over the whole tab until it is done or exited.
  if (app.cardReview) {
    renderCardReview(host, app);
    return;
  }

  // Newest first: a card just made is at the top, where the reader is looking.
  const all = newestFirst(state.sidecar?.flashcards ?? []);
  const query = app.cardSearch ?? '';
  const { cards, tokens, active } = filterCards(all, query);

  host.dataset.searchFocused = String(host.contains(document.activeElement) && document.activeElement?.classList.contains('card-search'));
  host.replaceChildren();

  const header = el(
    'div',
    { class: 'cards-header', style: 'display:flex;align-items:center;gap:8px;margin-bottom:12px;' },
    // The tab itself ("Cards N") already shows the total, so the plain count
    // is redundant here; only the search-match status is shown, while filtering.
    active
      ? el('span', {
          style: 'font-size:12px;color:var(--text-dim);white-space:nowrap;',
          text: `${cards.length} of ${all.length} match`,
        })
      : null,
    searchBox(query, (value) => {
      app.cardSearch = value;
      app.cardLimit = CARD_PAGE_SIZE;
      app.render();
    }),
    el('button', {
      class: 'btn',
      text: 'Review',
      title: 'Swipe through every card: keep the ones worth studying, discard the rest',
      onclick: () => app.startCardReview(),
    }),
    el('button', {
      class: 'btn btn-primary card-new-full',
      text: '+ New card',
      title: 'Create a blank card (⌘N)',
      onclick: () => app.newCard(),
    }),
    el('button', {
      class: 'btn btn-primary card-new-compact',
      text: '+',
      title: 'Create a blank card (⌘N)',
      'aria-label': 'New card',
      onclick: () => app.newCard(),
    })
  );
  host.append(header);
  refocusSearch(host);

  if (all.length === 0) {
    host.append(
      emptyState(
        'No flashcards yet',
        'Highlight a term or passage and choose “Card” to make one from the text, or use ' +
          '“+ New card” to write one from scratch.'
      )
    );
    return;
  }

  if (cards.length === 0) {
    host.append(
      emptyState('No cards match', `Nothing on any card contains “${query.trim()}”. Every word you type has to appear somewhere on the card.`)
    );
    return;
  }

  const limit = app.cardLimit ?? CARD_PAGE_SIZE;
  for (const card of cards.slice(0, limit)) host.append(cardItem(card, app, tokens));

  if (cards.length > limit) {
    host.append(
      el(
        'div',
        { style: 'display:flex;align-items:center;gap:8px;margin:4px 0 12px;' },
        el('span', {
          style: 'font-size:11.5px;color:var(--text-faint);',
          text: `Showing ${limit} of ${cards.length}`,
        }),
        el('div', { style: 'flex:1' }),
        el('button', {
          class: 'btn',
          text: `Show ${Math.min(CARD_PAGE_SIZE, cards.length - limit)} more`,
          onclick: () => {
            app.cardLimit = limit + CARD_PAGE_SIZE;
            app.render();
          },
        })
      )
    );
  }
}

/* ------------------------------------------------------------------ */
/* Card triage ("tinder" review)                                       */
/* ------------------------------------------------------------------ */

/**
 * One card at a time, newest first. Drag it left to discard or right to
 * keep — the buttons underneath do the same for a click. Tapping the card
 * flips it so the back can be judged too. Discarding removes the card and
 * its linked highlight; keeping moves on. The queue holds ids, so a card
 * deleted elsewhere mid-review is skipped, never an error.
 */
function renderCardReview(host, app) {
  const review = app.cardReview;
  const live = state.sidecar?.flashcards ?? [];
  const index = liveIndex(review.ids, review.index, live);
  review.index = index;

  host.dataset.searchFocused = 'false';
  host.replaceChildren();

  const done = index >= review.ids.length;
  const total = review.ids.length;

  const top = el(
    'div',
    { class: 'review-top' },
    el('span', {
      class: 'review-progress',
      text: done ? 'Review complete' : `${index + 1} of ${total}`,
    }),
    el('div', { style: 'flex:1' }),
    el('button', {
      class: 'btn-ghost btn',
      text: done ? 'Back to cards' : 'Exit review',
      title: done ? 'Return to the card list' : 'Stop reviewing and return to the card list',
      onclick: () => app.exitCardReview(),
    })
  );
  host.append(top);

  if (done) {
    host.append(
      el(
        'div',
        { class: 'review-done' },
        el('strong', { text: 'Done reviewing' }),
        el('p', {
          text:
            `Kept ${review.kept} card${review.kept === 1 ? '' : 's'}, ` +
            `discarded ${review.discarded}. Discarded cards are gone, along with ` +
            `their highlights — the rest are untouched.`,
        })
      )
    );
    return;
  }

  const card = live.find((item) => item.id === review.ids[index]);
  if (!card) {
    // liveIndex already skipped missing ids, so this is unreachable — but if
    // the store ever disagrees, advance instead of hanging the review.
    review.index = index + 1;
    app.render();
    return;
  }

  const stampKeep = el('div', { class: 'review-stamp keep', text: 'KEEP' });
  const stampDiscard = el('div', { class: 'review-stamp discard', text: 'DISCARD' });

  const faces = [
    el(
      'div',
      { class: 'card-face' },
      el('div', { class: 'card-label', text: 'Front' }),
      el('div', { class: 'card-text', text: card.front || '—' })
    ),
  ];
  if (review.flipped) {
    faces.push(
      el(
        'div',
        { class: 'card-face' },
        el('div', { class: 'card-label', text: 'Back' }),
        el('div', { class: 'card-text', text: card.back || '—' })
      )
    );
  }

  const cardEl = el(
    'div',
    { class: 'card-item review-card' },
    stampKeep,
    stampDiscard,
    ...faces
  );
  // Card faces are read-only here: the list is where cards get edited.
  cardEl.querySelectorAll('.card-text').forEach((node) => node.removeAttribute('contenteditable'));

  const stage = el('div', { class: 'review-stage' }, cardEl);
  host.append(stage);

  /** Fly the card off in the swipe direction, then apply the decision. */
  function decide(keep) {
    cardEl.style.transition = 'transform 0.22s ease-in, opacity 0.22s ease-in';
    cardEl.style.transform = `translateX(${keep ? 160 : -160}%) rotate(${keep ? 14 : -14}deg)`;
    cardEl.style.opacity = '0';
    stampKeep.style.opacity = keep ? '1' : '0';
    stampDiscard.style.opacity = keep ? '0' : '1';
    setTimeout(() => app.reviewDecide(keep), 200);
  }

  host.append(
    el(
      'div',
      { class: 'review-actions' },
      el('button', {
        class: 'btn btn-danger',
        text: '✕ Discard',
        title: 'Delete this card and its highlight',
        onclick: () => decide(false),
      }),
      el('button', {
        class: 'btn btn-primary',
        text: 'Keep ✓',
        title: 'Keep this card and move on',
        onclick: () => decide(true),
      })
    ),
    el('p', {
      class: 'review-hint',
      text: 'Tap the card to flip it · drag left or right, or use the buttons',
    })
  );

  // Drag: the card follows the pointer, tilts, and shows a KEEP/DISCARD stamp.
  // A tap (no real movement) flips instead of deciding.
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let dragging = false;
  cardEl.addEventListener('pointerdown', (event) => {
    dragging = true;
    startX = event.clientX;
    startY = event.clientY;
    dx = 0;
    cardEl.style.transition = 'none';
    try {
      cardEl.setPointerCapture(event.pointerId);
    } catch {
      /* a mouse that is already gone — the gesture just won't track */
    }
  });
  cardEl.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    dx = event.clientX - startX;
    const dy = event.clientY - startY;
    cardEl.style.transform = `translate(${dx}px, ${dy * 0.15}px) rotate(${dx / 14}deg)`;
    const strength = Math.min(1, Math.abs(dx) / 110);
    stampKeep.style.opacity = dx > 0 ? String(strength) : '0';
    stampDiscard.style.opacity = dx < 0 ? String(strength) : '0';
  });
  function endGesture() {
    if (!dragging) return;
    dragging = false;
    if (Math.abs(dx) > 110) {
      decide(dx > 0);
    } else if (Math.abs(dx) < 8) {
      // A tap flips the card; the re-render rebuilds the gesture handlers.
      review.flipped = !review.flipped;
      app.render();
    } else {
      cardEl.style.transition = 'transform 0.18s ease-out';
      cardEl.style.transform = '';
      stampKeep.style.opacity = '0';
      stampDiscard.style.opacity = '0';
    }
  }
  cardEl.addEventListener('pointerup', endGesture);
  cardEl.addEventListener('pointercancel', endGesture);
}

function editableFace(card, field, placeholder, tokens = []) {
  const node = el(
    'div',
    {
      class: `card-text${card[field]?.trim() ? '' : ' is-empty'}`,
      contenteditable: 'true',
      spellcheck: 'true',
      'data-placeholder': placeholder,
    },
    // Search matches are marked inline; editing reads textContent, so the
    // marks never leak into what gets saved.
    ...markedText(card[field] ?? '', tokens)
  );

  node.addEventListener('input', () => {
    node.classList.toggle('is-empty', !node.textContent.trim());
  });
  node.addEventListener('blur', () => {
    const value = node.textContent.trim();
    if (value !== (card[field] ?? '')) updateFlashcard(card.id, { [field]: value });
  });
  node.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      node.blur();
    }
  });
  return node;
}

/**
 * A small label for what kind of card this is: one of auto-study's four, or a
 * word the reader chose. Read-only — the folder's deck uses this one.
 */
export function kindChip(card) {
  const label = labelOf(card);
  if (!label) return null;
  return el('span', { class: `card-kind ${isKnownLabel(label) ? `is-${label}` : 'is-own'}`, text: label });
}

/**
 * The same chip on a card in the reader, where it is a button: clicking it
 * opens the picker. An unlabelled card shows a faint "+ label" instead, so
 * the labelled ones read exactly as they did before.
 */
function labelPicker(card, app) {
  const label = labelOf(card);
  const chip = el('button', {
    class: label
      ? `card-kind card-kind-btn ${isKnownLabel(label) ? `is-${label}` : 'is-own'}`
      : 'card-kind card-kind-btn is-unset',
    type: 'button',
    text: label ?? '+ label',
    title: label ? `Labelled “${label}” — click to change it` : 'Say what kind of thing this card is about',
  });
  chip.addEventListener('click', (event) => {
    event.stopPropagation();
    openLabelMenu(chip, { current: label, quick: KNOWN_LABELS }, (next) => {
      updateFlashcard(card.id, { tags: withLabel(card.tags, next) });
      app.render();
    });
  });
  return chip;
}

/**
 * What this highlight is: one chip, showing its type in the type's own color.
 *
 * Clicking it offers the three the app knows — vocab, key point, quote — the
 * types you have named yourself in this reading, and a box for a new one.
 * Choosing repaints the highlight, because the type IS the color: a passage
 * that stops being vocabulary stops being green.
 */
function typeChip(annotation, app) {
  const type = typeOf(annotation);
  const chip = el('button', {
    class: `hl-type${type ? '' : ' is-unset'}`,
    type: 'button',
    'data-color': type ? colorOfType(type) : '',
    text: type ?? '+ type',
    title: type ? `A ${type} highlight — click to change it` : 'Say what this highlight is',
  });

  chip.addEventListener('click', (event) => {
    event.stopPropagation();
    openLabelMenu(
      chip,
      {
        current: type,
        quick: [
          ...HIGHLIGHT_TYPES.map((item) => item.label),
          ...customTypesUsed(state.sidecar?.annotations ?? []),
        ].filter((label, index, all) => all.indexOf(label) === index),
        placeholder: 'or your own…',
        swatch: true,
      },
      (next) => {
        updateAnnotation(annotation.id, typePatch(annotation.tags, next));
        app.refreshHighlights?.() ?? app.render();
      }
    );
  });
  return chip;
}

function colorOfType(type) {
  return isBuiltInType(type)
    ? HIGHLIGHT_TYPES.find((item) => item.label === type).color
    : 'pink';
}

function cardItem(card, app, tokens = []) {
  const backFace = editableFace(card, 'back', 'Write the definition, or use Draft back…', tokens);

  const actions = el(
    'div',
    { class: 'card-actions' },
    el('button', {
      class: 'link-btn',
      text: 'Draft back',
      title: 'Ask the model to write the back of this card from the surrounding context',
      onclick: async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        button.textContent = 'Drafting…';
        try {
          const text = await app.draftCardBack(card);
          if (text) {
            backFace.textContent = text;
            backFace.classList.remove('is-empty');
            updateFlashcard(card.id, { back: text });
          }
        } finally {
          button.disabled = false;
          button.textContent = 'Draft back';
        }
      },
    }),
    card.annotationId
      ? el('button', {
          class: 'link-btn',
          text: 'Show in text',
          onclick: () => app.focusAnnotation(card.annotationId),
        })
      : null,
    el('div', { style: 'flex:1' }),
    labelPicker(card, app),
    card.source ? el('span', { style: 'font-size:11px;color:var(--text-faint);', text: card.source }) : null,
    el('button', {
      class: 'link-btn danger',
      text: 'Delete',
      onclick: () => removeFlashcard(card.id),
    })
  );

  return el(
    'div',
    { class: 'card-item', 'data-id': card.id },
    el(
      'div',
      { class: 'card-face' },
      el('div', { class: 'card-label', text: 'Front' }),
      editableFace(card, 'front', 'Front of the card', tokens)
    ),
    el(
      'div',
      { class: 'card-face' },
      el('div', { class: 'card-label', text: 'Back' }),
      backFace
    ),
    actions
  );
}

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */

export function renderSummary(host, app) {
  host.replaceChildren();
  const overview = state.sidecar?.summary?.overview;

  const head = el(
    'div',
    { style: 'display:flex;align-items:center;gap:8px;margin-bottom:12px;' },
    el('span', {
      style: 'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;',
      text: 'Overview',
    }),
    el('div', { style: 'flex:1' }),
    el('button', {
      class: 'link-btn',
      text: overview ? 'Regenerate' : 'Generate',
      onclick: () => app.generateOverview({ force: true }),
    })
  );
  host.append(head);

  if (app.pending.overview) {
    const progress = app.pending.overviewProgress;
    host.append(
      el(
        'div',
        { style: 'padding:6px 0 18px;' },
        thinkingIndicator(
          progress ? `Reading the document (${progress.done} of ${progress.total} excerpts)` : 'Reading the document'
        )
      )
    );
  } else if (overview) {
    host.append(el('div', { class: 'summary-body', html: renderMarkdown(overview.text) }));
    const provenance = [overview.model ?? 'model', relativeTime(overview.createdAt)];
    if (overview.coverage) provenance.push(`from ${overview.coverage.chunks} excerpts · ${overview.coverage.range}`);
    host.append(
      el('div', {
        style: 'font-size:11px;color:var(--text-faint);margin:10px 0 20px;',
        text: provenance.join(' · '),
      })
    );
  } else {
    host.append(
      el('div', { class: 'empty', style: 'padding:18px 0 24px;text-align:left;' },
        app.settings?.hasApiKey
          ? 'No summary yet. Generate one, or turn on automatic summaries in Settings.'
          : 'Add an OpenRouter API key in Settings to generate summaries.')
    );
  }

  const editing = sectionEdit !== null;
  host.append(
    el(
      'div',
      { style: 'display:flex;align-items:baseline;gap:8px;margin:4px 0 10px;' },
      el('span', {
        style:
          'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;',
        text: 'Sections',
      }),
      el('div', { style: 'flex:1' }),
      editing
        ? el('button', {
            class: 'link-btn',
            text: 'Cancel',
            title: 'Discard section changes',
            onclick: () => cancelSectionEdit(app),
          })
        : null,
      el('button', {
        class: 'link-btn',
        text: editing ? 'Done' : 'Edit',
        title: editing ? 'Save section changes' : 'Rename, re-page, or remove sections',
        onclick: () => (editing ? commitSectionEdits(app) : startSectionEdit(app)),
      })
    )
  );
  if (editing && sectionEdit.error) {
    host.append(el('div', { class: 'se-error', text: sectionEdit.error }));
  }

  const sections = app.sections ?? [];
  if (!editing) {
    if (sections.length === 0) {
      host.append(el('div', { class: 'empty', style: 'text-align:left;padding:8px 0;' }, 'Loading sections…'));
      return;
    }
    for (const section of sections) host.append(sectionItem(section, app));
    return;
  }
  if (sectionEdit.rows.length === 0) {
    host.append(el('div', { class: 'empty', style: 'text-align:left;padding:8px 0;' }, 'No sections.'));
  }
  for (const row of sectionEdit.rows) {
    const item = sectionEditItem(row, app);
    host.append(item);
    if (row.fresh) {
      row.fresh = false;
      const titleSpan = item.querySelector('.section-title');
      if (titleSpan) startTitleEdit(titleSpan, row);
    }
  }
  host.append(
    el('button', {
      class: 'section-add',
      text: '+ Add section',
      title: 'Add a new section',
      onclick: () => addSectionRow(app),
    })
  );
}

function sectionItem(section, app) {
  const stored = getSectionSummary(section.id);
  const body = el('div', { class: 'section-body' });
  const wrap = el('div', { class: 'section-item' });

  const caret = el('span', { style: 'color:var(--text-faint);font-size:11px;', text: stored ? '▾' : '▸' });
  let open = Boolean(stored);

  const draw = () => {
    body.replaceChildren();
    if (!open) {
      body.hidden = true;
      caret.textContent = '▸';
      return;
    }
    body.hidden = false;
    caret.textContent = '▾';

    if (app.pending.sections.has(section.id)) {
      body.append(thinkingIndicator('Summarizing'));
      return;
    }
    const current = getSectionSummary(section.id);
    if (current) {
      body.append(el('div', { class: 'summary-body', html: renderMarkdown(current.text) }));
      body.append(
        el(
          'div',
          { style: 'display:flex;gap:8px;margin-top:8px;' },
          el('button', {
            class: 'link-btn',
            text: 'Regenerate',
            onclick: async (event) => {
              event.stopPropagation();
              await app.generateSection(section, { force: true });
            },
          }),
          section.scope
            ? el('button', {
                class: 'link-btn',
                text: 'Go to section',
                onclick: (event) => {
                  event.stopPropagation();
                  app.goToSection(section);
                },
              })
            : null
        )
      );
    } else {
      body.append(
        el('button', {
          class: 'btn',
          text: 'Summarize this section',
          onclick: async (event) => {
            event.stopPropagation();
            await app.generateSection(section);
          },
        })
      );
    }
  };

  const head = el(
    'div',
    {
      class: 'section-head',
      onclick: () => {
        open = !open;
        draw();
      },
    },
    caret,
    el('span', { class: 'section-title', text: section.title, title: section.title }),
    section.scope
      ? el('span', {
          class: 'section-goto',
          text: 'go to \u2192',
          onclick: (event) => {
            event.stopPropagation();
            app.goToSection(section);
          },
        })
      : null
  );

  wrap.append(head, body);
  draw();
  return wrap;
}

/* ------------------------------------------------------------------ */
/* Section editor                                                     */
/* ------------------------------------------------------------------ */

/**
 * Inline section editing for the Summary tab. One Edit button on the
 * "Sections" header row flips the section cards into edit mode: click a
 * card title to rename it, adjust the page range (PDF) where the card body
 * is, or hit Delete where the per-card edit and go-to links used to live.
 * Done validates and commits; Cancel discards everything.
 *
 * Nothing here touches the file — edits are saved to the sidecar via
 * app.saveSectionEdits, exactly like the modal editor this replaced. Title,
 * page range, and delete only: no add, split, or merge.
 */
let sectionEdit = null; // { rows: [...], removed: [ids], error: string|null } while editing

function sectionEditRow(section) {
  return {
    key: section.id,
    id: section.id,
    title: section.title,
    fromPage: section.fromPage,
    toPage: section.toPage,
    isCustom: section.id.startsWith(CUSTOM_ID_PREFIX),
  };
}

function startSectionEdit(app) {
  sectionEdit = {
    rows: (app.sections ?? []).map(sectionEditRow),
    removed: [],
    error: null,
  };
  app.render();
}

function cancelSectionEdit(app) {
  sectionEdit = null;
  app.render();
}

function readInt(value) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) ? n : NaN;
}

/**
 * Validate the working rows and commit them as customSections entries, the
 * same shape the old modal produced. Range changes and removals invalidate
 * summaries; title-only edits keep them (handled in saveSectionEdits).
 */
async function commitSectionEdits(app) {
  const doc = state.sidecar?.document;
  const isPdf = doc?.docType === 'pdf';
  const numPages = isPdf ? app.viewer?.pageCount ?? null : null;
  const base = app.baseSections ?? [];

  const problems = [];
  sectionEdit.rows.forEach((row, index) => {
    const err = validateCustomSection(
      { title: row.title, fromPage: row.fromPage, toPage: row.toPage },
      { numPages }
    );
    if (err) problems.push(`Section ${index + 1} ("${String(row.title).trim() || 'untitled'}"): ${err}`);
  });
  if (problems.length > 0) {
    sectionEdit.error = problems[0];
    app.render();
    return;
  }

  const entries = buildSectionEntries({
    // Entries are the whole saved slot: carry forward removals committed by
    // earlier sessions so a no-change Done cannot resurrect deleted sections.
    removedIds: [
      ...freshCustomSections(state.sidecar?.document)
        .filter((entry) => entry.removed)
        .map((entry) => entry.id),
      ...sectionEdit.removed,
    ],
    rows: sectionEdit.rows,
    baseSections: base,
    isPdf,
  });

  const finished = sectionEdit;
  sectionEdit = null;
  try {
    await app.saveSectionEdits(entries);
  } catch (err) {
    // saveSectionEdits threw before committing; put the working rows back so
    // nothing typed is lost.
    sectionEdit = finished;
    sectionEdit.error = err?.message ?? String(err);
    app.render();
  }
}

/** Swap a card title for an inline input; Enter/blur commits, Escape cancels. */
function startTitleEdit(titleSpan, row) {
  if (titleSpan.querySelector('input')) return;
  const input = el('input', { class: 'section-title-input', type: 'text', value: row.title });
  titleSpan.replaceChildren(input);
  input.focus();
  input.select();
  let settled = false;
  const settle = (save) => {
    if (settled) return;
    settled = true;
    if (save && input.value.trim()) row.title = input.value;
    titleSpan.replaceChildren();
    titleSpan.textContent = row.title;
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') input.blur();
    else if (event.key === 'Escape') {
      settle(false);
      input.blur();
    }
  });
  input.addEventListener('blur', () => settle(true));
}

/**
 * Append a fresh section row and drop straight into renaming it. The new
 * card covers the reader's current page (PDF) so it summarizes something
 * sensible out of the box.
 */
function addSectionRow(app) {
  const doc = state.sidecar?.document;
  const isPdf = doc?.docType === 'pdf';
  const numPages = isPdf ? app.viewer?.pageCount ?? null : null;
  const used = [
    ...sectionEdit.rows.map((row) => ({ id: row.id })),
    ...(app.baseSections ?? []).map((section) => ({ id: section.id })),
  ];
  const id = nextCustomId(used);
  const page = numPages ? Math.min(Math.max(app.viewer?.currentPage?.() ?? 1, 1), numPages) : 1;
  sectionEdit.rows.push({
    key: id,
    id,
    title: 'New section',
    fromPage: isPdf ? page : undefined,
    toPage: isPdf ? page : undefined,
    isCustom: true,
    fresh: true,
  });
  sectionEdit.error = null;
  app.render();
}

/**
 * One section card in edit mode: click-to-rename title, page-range inputs in
 * the body (PDF), and Delete in the header where edit and go-to lived.
 */
function sectionEditItem(row, app) {
  const doc = state.sidecar?.document;
  const isPdf = doc?.docType === 'pdf';
  const numPages = isPdf ? app.viewer?.pageCount ?? null : null;
  const wrap = el('div', { class: 'section-item is-editing' });

  const titleSpan = el('span', {
    class: 'section-title is-editable',
    text: row.title,
    title: 'Click to rename',
  });
  titleSpan.addEventListener('click', () => startTitleEdit(titleSpan, row));

  const head = el(
    'div',
    { class: 'section-head is-editing' },
    titleSpan,
    el('button', {
      class: 'link-btn danger',
      text: 'Delete',
      title: `Remove "${row.title}"`,
      onclick: () => {
        if (!row.isCustom) sectionEdit.removed.push(row.id);
        sectionEdit.rows = sectionEdit.rows.filter((other) => other.key !== row.key);
        sectionEdit.error = null;
        app.render();
      },
    })
  );
  wrap.append(head);

  if (isPdf) {
    wrap.append(
      el(
        'div',
        { class: 'section-body' },
        el(
          'span',
          { class: 'se-pages' },
          'Pages ',
          el('input', {
            class: 'se-page',
            type: 'number',
            min: 1,
            max: numPages ?? undefined,
            value: row.fromPage,
            'aria-label': `First page of "${row.title}"`,
            oninput: (event) => {
              row.fromPage = readInt(event.target.value);
            },
          }),
          '–',
          el('input', {
            class: 'se-page',
            type: 'number',
            min: 1,
            max: numPages ?? undefined,
            value: row.toPage,
            'aria-label': `Last page of "${row.title}"`,
            oninput: (event) => {
              row.toPage = readInt(event.target.value);
            },
          })
        )
      )
    );
  }
  return wrap;
}

/* ------------------------------------------------------------------ */
/* Ask                                                                 */
/* ------------------------------------------------------------------ */

export function renderAsk(host, app) {
  host.replaceChildren();
  const key = app.activeConversationKey;
  const conversation = key ? getConversation(key) : null;

  const conversations = state.sidecar?.conversations ?? [];

  if (!conversation) {
    host.append(
      el(
        'div',
        { style: 'margin-bottom:14px;' },
        el('div', {
          style: 'font-size:12px;color:var(--text-dim);line-height:1.6;margin-bottom:10px;',
          text:
            'Ask about the document as a whole, or highlight a passage and choose “Explain” to ask about just that part.',
        }),
        composer(app, null)
      )
    );

    if (conversations.length > 0) {
      host.append(
        el('div', {
          style:
            'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin:20px 0 8px;',
          text: 'Earlier questions',
        })
      );
      for (const item of [...conversations].reverse()) {
        const card = el(
          'div',
          {
            class: 'anno',
            onclick: () => {
              app.activeConversationKey = item.key;
              app.render();
            },
          },
          el('p', {
            class: 'anno-quote is-clamped',
            text: truncate(item.passage || item.messages[0]?.content || 'Question', 160),
          }),
          el(
            'div',
            { class: 'anno-meta' },
            el('span', {
              text: `${item.messages.length} message${item.messages.length === 1 ? '' : 's'} · ${relativeTime(item.updatedAt)}`,
            }),
            el('button', {
              class: 'link-btn danger',
              style: 'margin-left:auto;',
              text: 'Delete',
              onclick: async (event) => {
                event.stopPropagation();
                // Deleting a conversation with a live answer stops the stream
                // first, so no stray tokens land after it is gone.
                if (app.pending.askConversationKey === item.key) await app.stopAsk();
                removeConversation(item.key);
              },
            })
          )
        );
        host.append(card);
      }
    }
    return;
  }

  host.append(
    el(
      'div',
      { style: 'display:flex;align-items:center;gap:8px;margin-bottom:12px;' },
      el('button', {
        class: 'link-btn',
        text: '← All questions',
        onclick: () => {
          app.activeConversationKey = null;
          app.render();
        },
      }),
      el('div', { style: 'flex:1' }),
      el('button', {
        class: 'link-btn danger',
        text: 'Delete',
        onclick: async () => {
          if (app.pending.askConversationKey === conversation.key) await app.stopAsk();
          removeConversation(conversation.key);
          app.activeConversationKey = null;
          app.render();
        },
      }),
      conversation.annotationId
        ? el('button', {
            class: 'link-btn',
            text: 'Show in text',
            onclick: () => app.focusAnnotation(conversation.annotationId),
          })
        : null
    )
  );

  if (conversation.passage) {
    host.append(el('div', { class: 'msg-quote', text: truncate(conversation.passage, 420) }));
  }

  const thread = el('div', { class: 'chat-scroll' });
  for (const message of conversation.messages) {
    if (message.role === 'user') {
      thread.append(el('div', { class: 'msg user', text: message.content }));
      continue;
    }
    // Answers that came from the web-backed fallback (the document did not
    // contain the answer) are marked, so the reader never mistakes a web
    // answer for a document-grounded one.
    if (message.via === 'web') {
      thread.append(
        el('div', {
          class: 'msg-web-note',
          text: 'Not in this document — answered from the web.',
        })
      );
    }
    thread.append(el('div', { class: 'msg assistant', html: renderMarkdown(message.content) }));
  }
  // A live answer streams into its own bubble: tokens paint in place via
  // paintStreamingAnswer (src/main.js), and the final render runs the
  // message through the same renderMarkdown citation/quote pass as before,
  // so citations ([p. N] / [§ "Title"]) and quote blocks behave exactly as
  // with non-streamed answers. Before the first token, the thinking
  // indicator holds the bubble's place. A stream for another conversation
  // leaves this one untouched.
  if (app.pending.chat && app.pending.askConversationKey === key) {
    const streamed = app.pending.chatText ?? '';
    thread.append(
      streamed
        ? el('div', { class: 'msg assistant is-streaming', html: renderMarkdown(streamed) })
        : el('div', { class: 'msg assistant' }, thinkingIndicator('Thinking'))
    );
  }
  // Citation links and quote blocks deep-link into the document: [p. N] jumps
  // to the page, [§ "Title"] to the section, and clicking a quoted block
  // scrolls to the passage it quotes. A click that leaves a text selection
  // (selecting quote text for a notecard) never jumps.
  thread.addEventListener('click', (event) => {
    const cite = event.target.closest('a.cite');
    if (cite) {
      event.preventDefault();
      if (cite.dataset.page) app.jumpToPage(Number(cite.dataset.page));
      else if (cite.dataset.section) app.jumpToSectionTitle(cite.dataset.section);
      return;
    }
    const quote = event.target.closest('blockquote.quote');
    if (quote && window.getSelection()?.isCollapsed !== false) {
      const clone = quote.cloneNode(true);
      clone.querySelectorAll('a.cite').forEach((node) => node.remove());
      app.jumpToQuote(clone.textContent.trim());
    }
  });
  host.append(thread);
  host.append(composer(app, conversation));

  requestAnimationFrame(() => {
    host.scrollTop = host.scrollHeight;
  });
}

function composer(app, conversation) {
  const textarea = el('textarea', {
    rows: COMPOSER_MIN_ROWS,
    placeholder: conversation ? 'Ask a follow-up…' : 'Ask a question about this document…',
  });

  const resetSize = () => {
    textarea.style.height = '';
    textarea.rows = COMPOSER_MIN_ROWS;
  };

  const autoGrow = () => {
    // Collapse to the resting size first so deleting text shrinks the box,
    // then measure the true content height and grow from there.
    textarea.style.height = '';
    textarea.rows = COMPOSER_MIN_ROWS;
    const cs = getComputedStyle(textarea);
    let lineHeight = parseFloat(cs.lineHeight);
    if (!(lineHeight > 0)) {
      const fontSize = parseFloat(cs.fontSize);
      lineHeight = fontSize > 0 ? fontSize * 1.4 : 18;
    }
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    textarea.rows = computeRows(textarea.scrollHeight - padY, lineHeight);
  };

  const send = () => {
    const question = textarea.value.trim();
    if (!question) return;
    textarea.value = '';
    resetSize();
    app.ask(question, conversation);
  };

  textarea.addEventListener('input', autoGrow);
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });

  return el(
    'div',
    { class: 'composer' },
    textarea,
    // While an answer streams, the Ask button becomes Stop: it keeps the
    // partial answer as the message. A typed follow-up still sends — ask()
    // stops the running stream first.
    app.pending.chat
      ? el('button', {
          class: 'btn',
          text: 'Stop',
          title: 'Stop generating',
          onclick: () => app.stopAsk(),
        })
      : el('button', { class: 'btn btn-primary', text: 'Ask', onclick: send })
  );
}
