/**
 * The folder screen: one class's readings, with their highlights, a consolidated
 * flashcard deck, and a quiz that can span any subset of them.
 *
 * Everything here reads from an aggregate of the member readings' sidecars and
 * never writes back into them. The only thing a folder owns is its
 * consolidated deck.
 */
import { el, relativeTime, truncate, thinkingIndicator, openModal, toast } from '../util.js';
import { summarizeNoteSheet } from '../store.js';
import { createSheetEditor } from './sheeteditor.js';
import { describeFolderPlan, groupUnitsBySections } from '../folderquiz.js';
import { filterCards } from '../cardsearch.js';
import { filterHighlights } from '../highlightsearch.js';
import { searchBox, refocusSearch, markedText, kindChip, CARD_PAGE_SIZE } from './panels.js';

function heading(text) {
  return el('div', {
    style:
      'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin:0 0 10px;',
    text,
  });
}

/**
 * Whether the folder screen's search box currently holds focus. Read this
 * before renderFolder rebuilds the screen: after replaceChildren the focused
 * input is gone and the answer is always false. Pure; unit-tested.
 */
export function folderSearchFocused(host) {
  return host.contains(document.activeElement) && !!document.activeElement?.classList?.contains('card-search');
}

function emptyState(title, body) {
  return el('div', { class: 'empty' }, el('strong', { text: title }), body);
}

export function renderFolder(host, app) {
  const view = app.folderView;

  // The folder's own sheet autosaves as it is typed in; a redraw triggered by
  // anything else must not rebuild it from under the caret.
  const active = document.activeElement;
  if (active?.classList?.contains('sheet-doc') && host.contains(active)) return;

  // The screen is rebuilt from scratch below, which drops the focused search
  // box before the tab renderers run — so capture focus now, the way the
  // reading-level panels do before their own replaceChildren. Otherwise the
  // first search-applying render would steal the caret mid-typing.
  const searchWasFocused = folderSearchFocused(host);

  host.replaceChildren();

  if (!view.aggregate) {
    host.append(el('div', { class: 'empty' }, thinkingIndicator('Gathering this folder')));
    return;
  }

  const { folder, readings, totals } = view.aggregate;

  host.append(
    el(
      'header',
      { class: 'folder-head' },
      el('button', { class: 'btn btn-ghost', text: '← Library', onclick: () => app.closeFolder() }),
      el('h1', { text: folder.name }),
      el('span', {
        class: 'folder-meta',
        text: `${totals.readings} reading${totals.readings === 1 ? '' : 's'} · ${totals.annotations} highlights · ${totals.flashcards} cards`,
      }),
      el('div', { style: 'flex:1' }),
      el('button', { class: 'btn', text: '+ Add file', onclick: () => app.addFilesToFolder() }),
      el('button', { class: 'btn', text: 'Add readings', onclick: () => app.editFolderReadings() }),
      el('button', { class: 'btn btn-ghost', text: 'Rename', onclick: () => app.renameFolder() })
    )
  );

  const noteSheetCount = view.aggregate.readings.filter(
    (reading) => summarizeNoteSheet(reading.noteSheet).length > 0
  ).length;

  const tabs = el('nav', { class: 'tabs folder-tabs', role: 'tablist' });
  for (const [key, label, count] of [
    ['readings', 'Readings', totals.readings],
    ['highlights', 'Highlights', totals.annotations],
    ['notes', 'Notes', noteSheetCount],
    ['cards', 'Flashcards', totals.flashcards],
    ['quiz', 'Quiz', (view.quizzes ?? []).length],
  ]) {
    tabs.append(
      el(
        'button',
        {
          class: `tab${view.tab === key ? ' is-active' : ''}`,
          role: 'tab',
          onclick: () => {
            app.folderView.tab = key;
            app.render();
          },
        },
        label,
        count ? el('span', { class: 'count', text: String(count) }) : null
      )
    );
  }
  host.append(tabs);

  const body = el('div', { class: 'folder-body' });
  host.append(body);

  if (readings.length === 0) {
    body.append(
      emptyState(
        'This folder is empty',
        'Use “Add readings” to put the readings for this class in here. They stay in your library — a folder just groups them.'
      )
    );
    return;
  }

  if (view.tab === 'readings') renderReadings(body, app, view);
  else if (view.tab === 'highlights') renderHighlights(body, app, view, searchWasFocused);
  else if (view.tab === 'notes') renderNoteSheets(body, app, view);
  else if (view.tab === 'cards') renderCards(body, app, view, searchWasFocused);
  else renderQuiz(body, app, view);
}

/* ------------------------------------------------------------------ */
/* Readings                                                            */
/* ------------------------------------------------------------------ */

function renderReadings(host, app, view) {
  host.append(heading('Readings in this folder'));
  const list = el('ul', { class: 'folder-readings' });

  for (const reading of view.aggregate.readings) {
    const studied = Object.values(reading.autoStudy ?? {}).filter((entry) => !entry.error).length;
    list.append(
      el(
        'li',
        {
          onclick: () => app.openReadingFromFolder(reading.id),
          oncontextmenu: (event) => {
            event.preventDefault();
            event.stopPropagation();
            app.openLibraryContextMenu(event.clientX, event.clientY, reading);
          },
        },
        el('span', { class: 'doc-badge', text: reading.docType }),
        el(
          'div',
          { class: 'recent-main' },
          el('div', { class: 'recent-name', text: reading.name }),
          el('div', {
            class: 'recent-meta',
            text: [
              `${reading.annotations.length} highlights`,
              `${reading.flashcards.length} cards`,
              studied ? `${studied} parts studied` : 'not studied',
              reading.summary?.overview ? 'summarized' : null,
            ]
              .filter(Boolean)
              .join(' · '),
          })
        ),
        el('button', {
          class: 'link-btn danger',
          text: 'Remove',
          title: 'Take it out of this folder (the reading itself is kept)',
          onclick: (event) => {
            event.stopPropagation();
            app.removeReadingFromFolder(reading.id);
          },
        })
      )
    );
  }
  host.append(list);
}

/* ------------------------------------------------------------------ */
/* Highlights (annotations)                                              */
/* ------------------------------------------------------------------ */

function renderHighlights(host, app, view, searchWasFocused = false) {
  const filter = view.highlightFilter ?? 'all';
  const query = view.highlightSearch ?? '';

  const chips = el('div', { class: 'folder-filters' });
  for (const [key, label] of [
    ['all', 'All'],
    ['vocab', 'Vocabulary'],
    ['mine', 'My own'],
  ]) {
    chips.append(
      el('button', {
        class: `chip${filter === key ? ' is-on' : ''}`,
        text: label,
        onclick: () => {
          app.folderView.highlightFilter = key;
          app.render();
        },
      })
    );
  }
  host.append(chips);

  const matches = (annotation) => {
    if (filter === 'all') return true;
    if (filter === 'mine') return !annotation.tags?.includes('auto');
    return annotation.tags?.includes(filter);
  };

  // The Highlights tab mirrors the Cards tab's search, but applies it only
  // when Enter is pressed: every word has to appear in the passage, the note,
  // or the reading's name. Entries keep their reading so the per-reading
  // grouping below is preserved.
  const searchable = view.aggregate.readings.flatMap((reading) =>
    reading.annotations.filter(matches).map((annotation) => ({
      annotation,
      reading,
      passage: annotation.selector?.exact ?? '',
      note: annotation.note ?? '',
      readingName: reading.name,
    }))
  );
  const { highlights, tokens, active } = filterHighlights(searchable, query);

  const perReading = new Map();
  for (const entry of highlights) {
    if (!perReading.has(entry.reading)) perReading.set(entry.reading, []);
    perReading.get(entry.reading).push(entry);
  }

  host.dataset.searchFocused = String(searchWasFocused);

  host.append(
    el(
      'div',
      { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;' },
      el('span', {
        style: 'font-size:12px;color:var(--text-dim);white-space:nowrap;',
        text: active
          ? `${highlights.length} of ${searchable.length} match`
          : `${searchable.length} highlights across ${perReading.size} readings`,
      }),
      searchBox(
        query,
        (value) => {
          view.highlightSearch = value;
          app.render();
        },
        // The search applies on Enter, like the notecard search's Enter path:
        // typing must never re-render the box from under the caret.
        { placeholder: 'Search highlights', applyOnEnterOnly: true }
      )
    )
  );
  refocusSearch(host);

  for (const reading of view.aggregate.readings) {
    const entries = perReading.get(reading) ?? [];
    if (entries.length === 0) continue;

    host.append(
      el(
        'div',
        { class: 'folder-group' },
        el('div', { class: 'folder-group-head' }, reading.name, el('span', { class: 'count', text: String(entries.length) }))
      )
    );

    for (const { annotation } of entries.slice(0, 200)) {
      // Matched words are wrapped in <mark> with the exact same markedText
      // the notecard search uses; with no active search the tokens are empty
      // and this renders plain text, as before.
      host.append(
        el(
          'div',
          {
            class: 'anno',
            onclick: () => app.openReadingFromFolder(reading.id, annotation.id),
          },
          el('p', { class: 'anno-quote is-clamped' }, ...markedText(truncate(annotation.selector?.exact ?? '', 400), tokens)),
          annotation.note ? el('div', { class: 'anno-note' }, ...markedText(truncate(annotation.note, 300), tokens)) : null,
          el(
            'div',
            { class: 'anno-meta' },
            ...(annotation.tags ?? [])
              .filter((tag) => tag === 'vocab')
              .map((tag) => el('span', { class: `tag ${tag}`, text: tag })),
            annotation.pageLabel ? el('span', { text: annotation.pageLabel }) : null,
            el('div', { style: 'flex:1' }),
            el('span', { text: 'open' })
          )
        )
      );
    }
  }

  if (highlights.length === 0) {
    host.append(
      active
        ? emptyState('No highlights match', `Nothing in any highlight contains “${query.trim()}”.`)
        : emptyState('Nothing matches', 'No highlights of that kind in this folder yet.')
    );
  }
}

/* ------------------------------------------------------------------ */
/* Notes (per-reading sheets)                                            */
/* ------------------------------------------------------------------ */

/**
 * The folder's own sheet first — the place for thinking that spans the
 * readings — then a read-only preview of each reading's sheet, filed under the
 * same margin labels as in the reader. "Open reading" takes you to the reading
 * itself; a reading's own sheet is written there, beside its document.
 */
function renderNoteSheets(host, app, view) {
  host.append(folderSheet(app, view));

  host.append(heading('Notes from each reading'));

  let shown = 0;
  for (const reading of view.aggregate.readings) {
    const preview = summarizeNoteSheet(reading.noteSheet);
    const card = el(
      'div',
      { class: 'sheet-preview-card' },
      el(
        'div',
        { class: 'folder-group-head' },
        reading.name,
        preview.length ? el('span', { class: 'count', text: String(preview.length) }) : null,
        el('div', { style: 'flex:1' }),
        el('button', {
          class: 'link-btn',
          text: 'Open reading →',
          onclick: () => app.openReadingFromFolder(reading.id),
        })
      )
    );
    if (preview.length === 0) {
      card.append(
        el('p', { class: 'muted', text: 'No notes yet — open the reading and write in its notes pane.' })
      );
    } else {
      shown += 1;
      for (const { pageLabel, snippet } of preview) {
        card.append(
          el(
            'div',
            { class: 'sheet-preview-section' },
            el('div', { class: 'sheet-preview-label', text: pageLabel }),
            el('p', { class: 'sheet-preview-text', text: snippet })
          )
        );
      }
    }
    host.append(card);
  }

  if (shown === 0) {
    host.append(
      el('p', {
        class: 'muted',
        style: 'margin-top:4px;',
        text: 'Open a reading and hit Notes in the header — what you write shows up here, filed by page.',
      })
    );
  }
}

/**
 * The folder's own notes sheet: the same editor as a reading's, without the
 * margin (there is no document behind it to attribute a paragraph to).
 */
function folderSheet(app, view) {
  const sheet = view.notes ?? { html: '', quotes: [], marks: {} };
  const api = createSheetEditor({
    html: sheet.html,
    placeholder: `Notes across ${view.aggregate?.folder.name ?? 'this folder'} — themes, comparisons, questions for class…`,
    onSave: (html) => app.saveFolderNotes(html),
  });

  return el(
    'section',
    { class: 'folder-sheet' },
    el(
      'header',
      { class: 'sheet-head' },
      el('div', { class: 'sheet-title' }, 'Folder notes'),
      el('div', { style: 'flex:1' }),
      el('span', {
        class: 'sheet-count',
        text: sheet.updatedAt ? `saved ${relativeTime(sheet.updatedAt)}` : 'not saved yet',
      })
    ),
    api.toolbar,
    el('div', { class: 'sheet-scroll is-folder' }, api.editor)
  );
}

/* ------------------------------------------------------------------ */
/* Flashcards                                                          */
/* ------------------------------------------------------------------ */

function renderCards(host, app, view, searchWasFocused = false) {
  const deck = view.deck ?? { cards: [], builtAt: null, stats: null };
  const consolidating = view.consolidating;
  const query = view.cardSearch ?? '';

  // Until a deck is built, the tab lists every reading's own cards, so the
  // folder is searchable from day one.
  const readingCards = view.aggregate.readings.flatMap((reading) =>
    reading.flashcards.map((card) => ({ ...card, readingId: reading.id, readingName: reading.name }))
  );
  const source = deck.cards.length ? deck.cards : readingCards;
  const { cards, tokens, active } = filterCards(source, query);

  host.dataset.searchFocused = String(searchWasFocused);

  host.append(
    el(
      'div',
      { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;' },
      el('span', {
        style: 'font-size:12px;color:var(--text-dim);white-space:nowrap;',
        text: active
          ? `${cards.length} of ${source.length} match`
          : `${view.aggregate.totals.flashcards} cards across ${view.aggregate.totals.readings} readings`,
      }),
      searchBox(
        query,
        (value) => {
          view.cardSearch = value;
          view.cardLimit = CARD_PAGE_SIZE;
          app.render();
        },
        // Same as the folder Highlights search: the query applies on Enter
        // so typing a full query never loses the caret to a re-render.
        { applyOnEnterOnly: true }
      ),
      consolidating
        ? el('span', {}, thinkingIndicator(view.consolidateProgress?.label ?? 'Consolidating'))
        : el('button', {
            class: 'btn btn-primary',
            text: deck.cards.length ? 'Re-consolidate' : 'Consolidate flashcards',
            title: 'Find overlapping cards across these readings and merge them into one deck',
            onclick: () => app.consolidateFolder(),
          }),
      // Exporting works before consolidation too: without a consolidated
      // deck the picker exports the selected readings' own cards.
      source.length && !consolidating
        ? el('button', {
            class: 'btn',
            text: 'Export deck to Anki',
            title: 'Pick which files’ notecards go into the .apkg',
            onclick: () => app.exportFolderDeck(),
          })
        : null
    )
  );
  refocusSearch(host);

  host.append(
    el('div', {
      style: 'font-size:11px;color:var(--text-faint);line-height:1.5;margin-bottom:16px;',
      text: deck.cards.length
        ? 'This is the consolidated deck. Each reading keeps its own cards exactly as they are, ' +
          'so nothing is lost and you can rebuild this at any time.'
        : 'These are the readings’ own cards. Consolidate to merge the ones that cover the same ' +
          'concept into a single deck; the readings keep their cards either way.',
    })
  );

  if (source.length === 0) {
    host.append(
      emptyState(
        'No flashcards yet',
        'None of the readings in this folder has a card. Open one and make some, or let auto-study run.'
      )
    );
    return;
  }

  if (cards.length === 0) {
    host.append(
      emptyState('No cards match', `Nothing on any card contains “${query.trim()}”.`)
    );
    return;
  }

  const limit = view.cardLimit ?? CARD_PAGE_SIZE;
  const showMore = (shown, total) =>
    total > shown
      ? el(
          'div',
          { style: 'display:flex;align-items:center;gap:8px;margin:4px 0 12px;' },
          el('span', { style: 'font-size:11.5px;color:var(--text-faint);', text: `Showing ${shown} of ${total}` }),
          el('div', { style: 'flex:1' }),
          el('button', {
            class: 'btn',
            text: `Show ${Math.min(CARD_PAGE_SIZE, total - shown)} more`,
            onclick: () => {
              view.cardLimit = shown + CARD_PAGE_SIZE;
              app.render();
            },
          })
        )
      : null;

  if (deck.cards.length === 0) {
    // Group by reading, in folder order, but never build more than a page of
    // cards at a time: a class folder can hold several hundred.
    let built = 0;
    for (const reading of view.aggregate.readings) {
      const mine = cards.filter((card) => card.readingId === reading.id);
      if (mine.length === 0) continue;
      const room = Math.max(0, limit - built);
      if (room === 0) break;
      host.append(heading(`${reading.name} (${mine.length})`));
      for (const card of mine.slice(0, room)) host.append(readingCard(card, app, tokens));
      built += Math.min(room, mine.length);
    }
    host.append(showMore(Math.min(limit, cards.length), cards.length));
    return;
  }

  if (deck.stats && !active) {
    const { input, output, groups, absorbed } = deck.stats;
    host.append(
      el(
        'div',
        { class: 'deck-stats' },
        el('div', {}, el('strong', { text: String(output) }), ' cards in the deck'),
        el('div', {
          class: 'deck-stats-detail',
          text:
            groups > 0
              ? `${groups} group${groups === 1 ? '' : 's'} merged, ${absorbed} duplicate${absorbed === 1 ? '' : 's'} removed from ${input}`
              : `no overlaps found across ${input} cards`,
        }),
        el('div', { class: 'deck-stats-detail', text: `built ${relativeTime(deck.builtAt)}` })
      )
    );
  }

  const merged = cards.filter((card) => card.mergedFrom?.length > 1);
  if (merged.length > 0) {
    host.append(heading(`Merged (${merged.length})`));
    for (const card of merged) host.append(deckCard(card, app, true, tokens));
  }

  const kept = cards.filter((card) => !(card.mergedFrom?.length > 1));
  if (kept.length > 0) {
    const room = Math.max(0, limit - merged.length);
    host.append(heading(`Unchanged (${kept.length})`));
    for (const card of kept.slice(0, room)) host.append(deckCard(card, app, false, tokens));
    host.append(showMore(merged.length + Math.min(room, kept.length), cards.length));
  }
}

/** One reading's own card, read-only here; open the reading to edit it. */
function readingCard(card, app, tokens) {
  return el(
    'div',
    { class: 'deck-card card-item', 'data-id': card.id },
    el(
      'div',
      { class: 'card-face' },
      el('div', { class: 'card-label', text: 'Front' }),
      el('div', { class: 'card-text' }, ...markedText(card.front, tokens))
    ),
    el(
      'div',
      { class: 'card-face' },
      el('div', { class: 'card-label', text: 'Back' }),
      el('div', { class: 'card-text' }, ...markedText(card.back ?? '', tokens))
    ),
    el(
      'div',
      { class: 'card-actions' },
      el('button', {
        class: 'link-btn',
        text: 'Open reading',
        onclick: () => app.openReadingFromFolder(card.readingId, card.annotationId ?? null),
      }),
      el('div', { style: 'flex:1' }),
      kindChip(card),
      card.source ? el('span', { style: 'font-size:11px;color:var(--text-faint);', text: card.source }) : null
    )
  );
}

function deckCard(card, app, isMerged, tokens = []) {
  const sources = card.mergedFrom ?? [];
  return el(
    'div',
    { class: `deck-card card-item${isMerged ? ' is-merged' : ''}` },
    el(
      'div',
      { class: 'card-face' },
      el('div', { class: 'card-label', text: isMerged ? `Front · merged from ${sources.length}` : 'Front' }),
      el('div', { class: 'card-text' }, ...markedText(card.front, tokens))
    ),
    el(
      'div',
      { class: 'card-face' },
      el('div', { class: 'card-label', text: 'Back' }),
      el('div', { class: 'card-text' }, ...markedText(card.back ?? '', tokens))
    ),
    isMerged
      ? el(
          'div',
          { class: 'card-actions', style: 'flex-wrap:wrap;' },
          ...sources.map((source) =>
            el('button', {
              class: 'link-btn',
              title: `Originally: ${source.front}`,
              text: `${truncate(source.front, 28)} · ${truncate(source.readingName ?? '', 22)}`,
              onclick: () => app.openReadingFromFolder(source.readingId),
            })
          )
        )
      : el(
          'div',
          { class: 'card-actions' },
          el('div', { style: 'flex:1' }),
          el('span', {
            style: 'font-size:11px;color:var(--text-faint);',
            text: truncate(sources[0]?.readingName ?? '', 40),
          })
        )
  );
}

/* ------------------------------------------------------------------ */
/* Quiz                                                                */
/* ------------------------------------------------------------------ */

function renderQuiz(host, app, view) {
  const quiz = view.quizState ?? {};

  if (quiz.mode === 'taking' || quiz.mode === 'results') {
    host.append(
      el('button', {
        class: 'link-btn',
        text: '← Quiz setup',
        onclick: () => {
          app.folderView.quizState = { mode: 'setup' };
          app.render();
        },
      })
    );
    host.append(app.renderFolderQuizRunner(view));
    return;
  }

  view.quizDeselected ??= {};
  view.quizExpanded ??= {};
  view.quizSections ??= {};
  const deselected = view.quizDeselected;

  const readings = app.folderQuizReadings();
  if (readings.length === 0) {
    host.append(emptyState('Nothing to quiz on', 'None of the readings in this folder has notes yet.'));
    host.append(renderFolderQuizHistory(app, view));
    return;
  }

  // A build started here keeps running if the folder view was rebuilt
  // while it worked, so derive "generating" from the live job map.
  const liveJobId =
    [...(app.folderQuizJobs ?? [])].find(([, job]) => job.folderId === view.id)?.[0] ?? null;
  view.quizJobId = liveJobId;
  const generating = Boolean(liveJobId);

  const plan = app.folderQuizPlan();
  const summary = describeFolderSelection(readings, deselected);

  const countInput = el('input', {
    type: 'number',
    class: 'quiz-count',
    min: String(Math.max(1, plan.minimum)),
    max: String(plan.capacity),
    // While typing, other renders must not wipe the in-progress value, so it
    // rides on the view until committed.
    value: String(view.quizPendingRequested ?? view.quizRequested ?? plan.total),
    style: 'width:84px;',
  });
  countInput.addEventListener('input', () => {
    view.quizPendingRequested = countInput.value;
  });

  const createBtn = el('button', {
    class: 'btn btn-primary',
    text: generating ? 'Generating\u2026' : 'Create quiz',
    style: 'margin-bottom:1px;',
    title: generating ? 'A quiz is already building \u2014 see its card under Quizzes below.' : summary,
    disabled: plan.readings.length === 0 || generating,
    onclick: () => app.startFolderQuiz(),
  });

  host.append(
    el(
      'div',
      { style: 'display:flex;align-items:flex-end;gap:10px;margin-bottom:6px;' },
      el(
        'div',
        {},
        el('label', { style: 'display:block;font-size:12px;font-weight:600;margin-bottom:5px;', text: 'Questions' }),
        countInput
      ),
      createBtn
    )
  );

  // Which pages made the cut, kept visible under the button.
  host.append(
    el('div', {
      style: 'font-size:11px;color:var(--text-faint);line-height:1.5;margin-bottom:4px;',
      text: summary,
      title: summary,
    })
  );

  const planLine = el('div', {
    style: 'font-size:11.5px;color:var(--text-dim);line-height:1.5;margin-bottom:4px;',
    text:
      plan.readings.length === 0 ? 'Select at least one page below to build a quiz.' : describeFolderPlan(plan),
  });
  host.append(planLine);

  const fullOn = Boolean(view.quizFullCoverage);
  const fullChip = el('button', {
    class: `chip${fullOn ? ' is-on' : ''}`,
    text: 'Full coverage',
    title: fullOn ? 'Click to switch back to standard coverage' : 'Click for a question from every annotated part',
    onclick: () => {
      app.folderView.quizFullCoverage = !fullOn;
      app.render();
    },
  });
  host.append(
    el(
      'div',
      { style: 'display:flex;align-items:center;gap:10px;margin:2px 0 10px;' },
      fullChip,
      el('div', {
        class: 'hint',
        style: 'margin:0;',
        text: fullOn
          ? `Every one of the ${plan.unitCount} annotated parts gets its own question.`
          : `Every selected reading is guaranteed a question (floor ${plan.readings.length}).`,
      })
    )
  );

  host.append(
    el('div', {
      style:
        'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin:12px 0 8px;',
      text: 'Coverage',
    })
  );

  const countSpans = [];
  for (const reading of readings) host.append(folderReadingGroup(app, view, reading, plan, countSpans));

  // Committing the count must not rebuild the page: the input keeps focus,
  // and a click that caused the blur (Create quiz) still lands on its button.
  // Only the plan-dependent bits \u2014 the per-page question counts, the plan
  // line, and the button state \u2014 refresh in place.
  countInput.addEventListener('change', () => {
    const raw = countInput.value.trim();
    const n = Number(raw);
    view.quizRequested = raw !== '' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : plan.minimum;
    view.quizPendingRequested = undefined;

    const next = app.folderQuizPlan();
    // The plan clamps to what the notes can support; the box shows the real
    // total, not the wish.
    if (next.clamped) view.quizRequested = next.total;
    countInput.value = String(view.quizRequested);

    const nextCounts = new Map();
    for (const planned of next.readings) {
      for (const slot of planned.units) nextCounts.set(`${planned.id}::${slot.key}`, slot.count);
    }
    for (const [key, span] of countSpans) {
      const c = nextCounts.get(key);
      span.textContent = c === undefined ? '' : `${c}Q`;
    }
    planLine.textContent =
      next.readings.length === 0 ? 'Select at least one page below to build a quiz.' : describeFolderPlan(next);
    createBtn.disabled = next.readings.length === 0 || generating;
  });

  host.append(renderFolderQuizHistory(app, view));
}

/** One line saying which pages made the cut \u2014 shown under Create quiz. */
function describeFolderSelection(readings, deselected) {
  let total = 0;
  let selected = 0;
  let pdf = true;
  for (const reading of readings) {
    if (reading.docType !== 'pdf') pdf = false;
    for (const unit of reading.units) {
      total += 1;
      if (!deselected[`${reading.id}::${unit.key}`]) selected += 1;
    }
  }
  const word = pdf ? 'page' : 'part';
  const readingWord = readings.length === 1 ? 'reading' : 'readings';
  if (selected === 0) return `No ${word}s selected.`;
  if (selected === total) {
    return `All ${total} ${word}${total === 1 ? '' : 's'} selected across ${readings.length} ${readingWord}.`;
  }
  return `${selected} of ${total} ${word}s selected.`;
}

/**
 * One reading's coverage group: a collapsible header with per-reading
 * Select all / Unselect all, opening onto its pages grouped under the
 * reading's section headers.
 */
function folderReadingGroup(app, view, reading, plan, countSpans) {
  const deselected = view.quizDeselected;
  const keyOf = (unitKey) => `${reading.id}::${unitKey}`;
  const units = reading.units;
  const unitWord = reading.docType === 'pdf' ? 'page' : 'section';
  const selectedCount = units.filter((unit) => !deselected[keyOf(unit.key)]).length;
  const allOn = selectedCount === units.length;
  const open = Boolean(view.quizExpanded[reading.id]);

  const head = el(
    'div',
    {
      class: 'section-head',
      onclick: () => {
        view.quizExpanded[reading.id] = !open;
        app.render();
      },
    },
    el('span', { style: 'color:var(--text-faint);font-size:11px;', text: open ? '\u25be' : '\u25b8' }),
    el('span', { class: 'section-title', text: reading.name, title: reading.name }),
    el('span', {
      style: 'font-size:11px;color:var(--text-faint);margin-right:8px;white-space:nowrap;',
      text: `${selectedCount} of ${units.length} ${unitWord}s`,
    }),
    el('button', {
      class: 'link-btn',
      text: allOn ? 'Unselect all' : 'Select all',
      title: allOn
        ? `Leave every ${unitWord} in this reading out of the quiz`
        : `Put every ${unitWord} in this reading into the quiz`,
      onclick: (event) => {
        event.stopPropagation();
        for (const unit of units) {
          if (allOn) deselected[keyOf(unit.key)] = true;
          else delete deselected[keyOf(unit.key)];
        }
        app.render();
      },
    })
  );

  const wrap = el('div', { class: 'section-item' }, head);

  if (open) {
    let secState = view.quizSections[reading.id];
    if (!secState) {
      secState = { loading: reading.docType === 'pdf', sections: [] };
      view.quizSections[reading.id] = secState;
      if (reading.docType === 'pdf') {
        // Sections arrive just after the group opens; nudge a re-render when
        // they land.
        app.closedReadingSections(reading.id).then(
          (sections) => {
            if (app.folderView === view) {
              view.quizSections[reading.id] = { loading: false, sections };
              app.render();
            }
          },
          () => {
            if (app.folderView === view) {
              view.quizSections[reading.id] = { loading: false, sections: [] };
              app.render();
            }
          }
        );
      }
    }
    if (secState.loading) {
      wrap.append(el('div', { class: 'hint', style: 'padding:6px 0 6px 30px;', text: 'Loading sections\u2026' }));
    } else {
      const countByKey = new Map();
      for (const planned of plan.readings) {
        if (planned.id !== reading.id) continue;
        for (const slot of planned.units) countByKey.set(keyOf(slot.key), slot.count);
      }
      for (const group of groupUnitsBySections(units, secState.sections, unitWord)) {
        if (group.id !== 'all') {
          const children = group.children;
          const secAllOn = children.every((unit) => !deselected[keyOf(unit.key)]);
          wrap.append(
            el(
              'div',
              { style: 'display:flex;align-items:baseline;gap:8px;margin:10px 0 2px;padding-left:30px;' },
              el('div', {
                style:
                  'flex:1;min-width:0;font-size:11px;font-weight:700;color:var(--text-dim);text-transform:uppercase;letter-spacing:.05em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
                text: group.title,
                title: group.title,
              }),
              el('button', {
                class: 'link-btn',
                text: secAllOn ? 'Unselect all' : 'Select all',
                title: secAllOn
                  ? `Leave every ${unitWord} in this section out of the quiz`
                  : `Put every ${unitWord} in this section into the quiz`,
                onclick: () => {
                  for (const unit of children) {
                    if (secAllOn) deselected[keyOf(unit.key)] = true;
                    else delete deselected[keyOf(unit.key)];
                  }
                  app.render();
                },
              })
            )
          );
        }
        const body = el('div', { class: 'quiz-pages' });
        for (const unit of group.children) {
          const off = Boolean(deselected[keyOf(unit.key)]);
          const count = countByKey.get(keyOf(unit.key));
          const rowKids = [
            el('span', { class: 'quiz-page-check', text: off ? '' : '\u2713' }),
            el('span', { class: 'quiz-page-label', text: unit.label, title: unit.label }),
            el('span', {
              class: 'quiz-coverage-notes',
              text: `${unit.noteCount} note${unit.noteCount === 1 ? '' : 's'}`,
            }),
          ];
          if (count !== undefined) {
            const countSpan = el('span', { class: 'quiz-coverage-count', text: `${count}Q` });
            countSpans.push([keyOf(unit.key), countSpan]);
            rowKids.push(countSpan);
          }
          body.append(
            el(
              'div',
              {
                class: `quiz-page${off ? ' is-off' : ''}`,
                title: off ? `Include this ${unitWord} in the quiz` : `Leave this ${unitWord} out of the quiz`,
                onclick: () => {
                  if (off) delete deselected[keyOf(unit.key)];
                  else deselected[keyOf(unit.key)] = true;
                  app.render();
                },
              },
              ...rowKids
            )
          );
        }
        wrap.append(body);
      }
    }
  }

  return wrap;
}

/**
 * The folder's quiz list: live "Generating quiz\u2026" cards on top, then the
 * built quizzes.
 */
function renderFolderQuizHistory(app, view) {
  const liveJobs = [...(app.folderQuizJobs ?? [])].filter(([, job]) => job.folderId === view.id);
  const history = view.quizzes ?? [];

  // Every reading's own quizzes join the folder's list, each one attributed
  // to its reading. Sidecars are read lazily and cached on the view.
  if (!view.readingQuizzes && !view.readingQuizzesLoading) {
    view.readingQuizzesLoading = true;
    app.loadFolderReadingQuizzes().finally(() => {
      if (app.folderView === view) view.readingQuizzesLoading = false;
    });
  }
  const readingQuizzes = view.readingQuizzes ?? [];

  // Reading-level builds (right-click "Generate quiz…" or a reading's own
  // Quiz tab) for readings in this folder also surface here.
  const readingIds = new Set((view.aggregate?.readings ?? []).map((reading) => reading.id));
  const readingJobs = [...(app.quizJobs ?? [])].filter(([, job]) => readingIds.has(job.libraryId));

  if (
    liveJobs.length === 0 &&
    history.length === 0 &&
    readingQuizzes.length === 0 &&
    readingJobs.length === 0 &&
    !view.readingQuizzesLoading
  ) {
    return el('div', {});
  }

  const wrap = el(
    'div',
    { style: 'margin-top:24px;' },
    el('div', {
      style:
        'font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-faint);font-weight:700;margin-bottom:8px;',
      text: 'Quizzes',
    })
  );

  for (const [jobId, job] of liveJobs) {
    if (job.folderId !== view.id) continue;
    wrap.append(
      el(
        'div',
        { class: 'anno' },
        el('p', {
          class: 'anno-quote',
          style: 'padding-left:0;font-family:var(--font-ui);font-size:13px;',
          text: job.remake ? 'Remaking quiz\u2026' : 'Generating quiz\u2026',
        }),
        el(
          'div',
          { class: 'anno-meta', style: 'padding-left:0;' },
          el('span', { text: `${job.questionsDone ?? 0} of ${job.planned ?? 0} questions generated` }),
          el('div', { style: 'flex:1' }),
          el('button', {
            class: 'link-btn',
            text: 'Stop',
            title: 'Stop building this quiz and discard it',
            onclick: () => app.stopFolderQuizJob(jobId),
          })
        )
      )
    );
  }

  for (const [jobId, job] of readingJobs) {
    wrap.append(
      el(
        'div',
        { class: 'anno' },
        el('p', {
          class: 'anno-quote',
          style: 'padding-left:0;font-family:var(--font-ui);font-size:13px;',
          text: `${job.remake ? 'Remaking' : 'Generating'} quiz… · from \u201c${job.docTitle}\u201d`,
        }),
        el(
          'div',
          { class: 'anno-meta', style: 'padding-left:0;' },
          el('span', {
            text: `${job.questionsDone ?? 0} of ${job.planned ?? 0} questions generated`,
          }),
          el('div', { style: 'flex:1' }),
          el('button', {
            class: 'link-btn',
            text: 'Stop',
            title: 'Stop building this quiz and discard it',
            onclick: () => app.stopQuizJob(jobId),
          })
        )
      )
    );
  }

  for (const item of history) {
    const best = (item.attempts ?? []).reduce(
      (top, attempt) => (top && top.right >= attempt.right ? top : attempt),
      null
    );
    wrap.append(
      el(
        'div',
        { class: 'anno quiz-card', onclick: () => app.retakeFolderQuiz(item.id) },
        el(
          'p',
          {
            class: 'anno-quote',
            style: 'padding-left:0;font-family:var(--font-ui);font-size:13px;',
          },
          `${item.questions.length} questions · `,
          el('button', {
            class: 'link-btn',
            text: `${item.coverage.length} reading${item.coverage.length === 1 ? '' : 's'}`,
            title: 'See what this quiz was generated from',
            onclick: (event) => {
              event.stopPropagation();
              app.openFolderQuizCoverage(item.id);
            },
          })
        ),
        el(
          'div',
          { class: 'anno-meta', style: 'padding-left:0;' },
          el('span', { text: relativeTime(item.createdAt) }),
          el('span', { text: best ? `best ${best.right}/${best.total}` : 'not taken' }),
          el('div', { style: 'flex:1' }),
          (() => {
            const remaking = [...(app.folderQuizJobs ?? [])].some(([, job]) => job.replacesQuizId === item.id);
            return el('button', {
              class: 'link-btn',
              text: 'Remake',
              title: remaking
                ? 'A remake is already building'
                : 'Build a new quiz from the same material, with mostly fresh questions',
              disabled: remaking,
              onclick: (event) => {
                event.stopPropagation();
                app.remakeFolderQuiz(item.id);
              },
            });
          })(),
          el('button', {
            class: 'link-btn danger',
            text: 'Delete',
            onclick: (event) => {
              event.stopPropagation();
              app.removeFolderQuiz(item.id);
            },
          })
        )
      )
    );
  }

  for (const { readingId, readingName, quiz } of readingQuizzes) {
    const best = (quiz.attempts ?? []).reduce(
      (top, attempt) => (top && top.right >= attempt.right ? top : attempt),
      null
    );
    const progress = quiz.inProgress;
    const answered = progress ? Object.keys(progress.answers ?? {}).length : 0;
    wrap.append(
      el(
        'div',
        {
          class: 'anno quiz-card',
          onclick: () => app.openReadingQuiz(readingId, quiz.id, Boolean(progress)),
        },
        el(
          'p',
          {
            class: 'anno-quote',
            style: 'padding-left:0;font-family:var(--font-ui);font-size:13px;',
          },
          `${quiz.questions.length} questions · `,
          el('button', {
            class: 'link-btn',
            text: `from \u201c${readingName}\u201d`,
            title: 'See what this quiz was generated from',
            onclick: (event) => {
              event.stopPropagation();
              app.openReadingQuizCoverage(readingId, quiz.id);
            },
          })
        ),
        el(
          'div',
          { class: 'anno-meta', style: 'padding-left:0;' },
          el('span', { text: relativeTime(quiz.createdAt) }),
          progress
            ? el('span', { text: `${answered} of ${quiz.questions.length} answered` })
            : best
              ? el('span', { text: `best ${best.right}/${best.total}` })
              : el('span', { text: 'not taken' }),
          el('div', { style: 'flex:1' }),
          (() => {
            const remaking = [...(app.quizJobs ?? [])].some(([, job]) => job.replacesQuizId === quiz.id);
            return el('button', {
              class: 'link-btn',
              text: progress ? 'Resume' : 'Remake',
              title: progress
                ? undefined
                : remaking
                  ? 'A remake is already building'
                  : 'Build a new quiz from the same material, with mostly fresh questions',
              disabled: remaking,
              onclick: (event) => {
                event.stopPropagation();
                if (progress) app.openReadingQuiz(readingId, quiz.id, true);
                else app.remakeReadingQuiz(readingId, quiz.id);
              },
            });
          })(),
          el('button', {
            class: 'link-btn danger',
            text: 'Delete',
            title: `Delete this quiz from \u201c${readingName}\u201d`,
            onclick: (event) => {
              event.stopPropagation();
              app.removeReadingQuiz(readingId, quiz.id);
            },
          })
        )
      )
    );
  }
  return wrap;
}

/* ------------------------------------------------------------------ */
/* Quiz coverage popup                                                 */
/* ------------------------------------------------------------------ */

/**
 * What a quiz was generated from: readings, then sections, then pages,
 * each with its question count. Clicking the "N readings" / "from …"
 * attribution on a quiz card opens this.
 *
 * groups: [{ readingId, readingName, units: [{ key, label, planned, asked }] }]
 */
export async function openQuizCoveragePopup(app, title, groups) {
  let listHost;
  openModal(() =>
    el(
      'div',
      {},
      el('h2', { text: 'Quiz coverage' }),
      el('p', { class: 'hint', text: title }),
      (listHost = el(
        'div',
        { class: 'quiz-coverage-popup' },
        el('p', { class: 'hint', text: 'Loading…' })
      ))
    )
  );

  const content = el('div', {});
  for (const group of groups) {
    if (!listHost.isConnected) return; // closed while loading
    content.append(await renderCoverageGroup(app, group, groups.length > 1));
  }
  if (!listHost.isConnected) return;
  listHost.replaceChildren(...content.childNodes);
}

async function renderCoverageGroup(app, group, showReadingName) {
  const wrap = el('div', { class: 'quiz-coverage-group' });
  if (showReadingName) {
    wrap.append(el('div', { class: 'quiz-coverage-reading', text: group.readingName }));
  }
  const units = group.units ?? [];
  if (units.length === 0) {
    wrap.append(
      el('p', { class: 'hint', text: 'No per-page breakdown was stored for this quiz.' })
    );
    return wrap;
  }
  const arePages = units.every((unit) => String(unit.key).startsWith('page:'));
  const sections = arePages
    ? groupUnitsBySections(units, await app.closedReadingSections(group.readingId), 'page')
    : [{ id: 'all', title: null, children: units }];
  for (const section of sections) {
    if (section.title) {
      wrap.append(el('div', { class: 'quiz-coverage-section', text: section.title }));
    }
    for (const unit of section.children) {
      const asked = unit.asked ?? 0;
      const planned = unit.planned ?? asked;
      wrap.append(
        el(
          'div',
          { class: 'quiz-coverage-row' },
          el('span', { class: 'quiz-coverage-label', text: unit.label, title: unit.label }),
          el('span', {
            class: 'quiz-coverage-count',
            text: asked === planned ? `${asked}Q` : `${asked}/${planned}Q`,
            title:
              asked === planned
                ? `${asked} questions generated`
                : `${asked} of ${planned} planned questions generated`,
          })
        )
      );
    }
  }
  return wrap;
}


/* ------------------------------------------------------------------ */
/* Pickers                                                             */
/* ------------------------------------------------------------------ */

/** Choose which library readings belong to this folder. */
export function openReadingPicker({ folderName, library, selectedIds, onSave }) {
  const chosen = new Set(selectedIds);

  openModal((close) => {
    const list = el('div', { style: 'max-height:46vh;overflow-y:auto;margin:4px 0 8px;' });
    if (library.length === 0) {
      list.append(el('div', { class: 'empty' }, 'Your library is empty — open a document first.'));
    }
    for (const entry of library) {
      const box = el('input', { type: 'checkbox' });
      box.checked = chosen.has(entry.id);
      box.addEventListener('change', () => {
        if (box.checked) chosen.add(entry.id);
        else chosen.delete(entry.id);
      });
      list.append(
        el(
          'label',
          { class: 'folder-picker-row' },
          box,
          el('span', { class: 'folder-picker-name', text: entry.name }),
          el('span', { class: 'folder-picker-meta', text: `${entry.annotations ?? 0} notes` })
        )
      );
    }

    return el(
      'div',
      {},
      el('h2', { text: `Readings in “${folderName}”` }),
      el('p', {
        class: 'sub',
        text: 'A reading can be in several folders. Nothing moves on disk, and unchecking one here never deletes it.',
      }),
      list,
      el(
        'div',
        { class: 'modal-actions' },
        el('button', { class: 'btn', text: 'Cancel', onclick: close }),
        el('button', {
          class: 'btn btn-primary',
          text: 'Save',
          onclick: async () => {
            try {
              await onSave([...chosen]);
              close();
            } catch (err) {
              toast(err.message, 'error', 6000);
            }
          },
        })
      )
    );
  });
}

/** Create or rename a folder. */
export function openFolderNamePrompt({ title, value = '', onSave }) {
  openModal((close) => {
    const input = el('input', { type: 'text', value, placeholder: 'e.g. POLS 206' });
    const save = async () => {
      try {
        await onSave(input.value);
        close();
      } catch (err) {
        toast(err.message, 'error', 6000);
      }
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') save();
    });

    return el(
      'div',
      {},
      el('h2', { text: title }),
      el('div', { class: 'field' }, el('label', { text: 'Folder name' }), input),
      el(
        'div',
        { class: 'modal-actions' },
        el('button', { class: 'btn', text: 'Cancel', onclick: close }),
        el('button', { class: 'btn btn-primary', text: 'Save', onclick: save })
      )
    );
  });
}
