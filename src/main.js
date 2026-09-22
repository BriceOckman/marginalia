import {
  state,
  subscribe,
  isStudied,
  studyFailures,
  clearStudyFailures,
  clearAutoStudyForScope,
  forgetStudied,
  getStudyEntry,
  openDocument,
  closeDocument,
  addAnnotation,
  getAnnotation,
  updateAnnotation,
  removeAnnotation,
  addFlashcard,
  setOverview,
  setSectionSummary,
  getSectionSummary,
  removeSectionSummary,
  getConversation,
  upsertConversation,
  persist,
  persistNow,
  getQuiz,
  recordAttempt,
  clearQuizProgress,
  saveQuiz,
  replaceQuiz,
  removeQuiz,
  mergeBackgroundResults,
} from './store.js';
import { mountPdf } from './viewer/pdf.js';
import { mountHtml } from './viewer/html.js';
import { createHighlighter } from './highlights.js';
import { buildTermIndex, highlightTerm, pickHoverWinner } from './terms.js';
import { applyDraftedBack } from './carddraft.js';
import { reviewQueue } from './cardreview.js';
import { createDuplicateIndex } from './dedupe.js';
import {
  openHighlightMenu,
  closeHighlightMenu,
  showTermTip,
  hideTermTip,
} from './ui/hlmenu.js';
import { createAutoStudy } from './autostudy.js';
import { createBackgroundStudy } from './bgstudy.js';
import { openHeadlessPdf } from './bgtext.js';
import { clampPageRange, firstUnstudiedPage, lastUnstudiedPage, remainingPages } from './bgsched.js';
import { showContextMenu } from './ui/contextmenu.js';
import {
  planPageChunks,
  planSectionChunks,
  describeCoverage,
  SINGLE_SHOT_MAX_CHARS,
} from './chunks.js';
import { describeRange, findPhrase, blankPageMarkers, offsetsToRange, rectsForRange } from './anchor/text.js';
import { renderHighlights, renderCards, renderSummary, renderAsk } from './ui/panels.js';
import { ensureStreamBubble, createStreamPainter } from './ui/streamrender.js';
import { renderNoteSheet, noteSheetFollowScroll, insertSelectionAsQuote } from './ui/sheet.js';
import { createPaneResizer } from './ui/resize.js';
import { wireReopenTab } from './ui/reopentab.js';
import { clampPaneWidth, DEFAULT_PANE_WIDTH, MIN_PANE_WIDTH, MAX_PANE_WIDTH } from './panewidth.js';
import {
  HIGHLIGHT_TYPES,
  DEFAULT_TYPE,
  CUSTOM_COLOR,
  colorForType,
  typeOf,
  typePatch,
  customTypesUsed,
} from './hltypes.js';
import { openLabelMenu } from './ui/labelmenu.js';
import { renderQuiz, renderQuizRunner } from './ui/quiz.js';
import { renderFolder, openReadingPicker, openFolderNamePrompt, openQuizCoveragePopup } from './ui/folder.js';
import { applyExclusions, buildUnits, unitsFromAnnotations } from './quiz.js';
import { outlineSectionsForBytes } from './pdfoutline.js';
import { applyCustomSections, diffSectionEdits } from './sections.js';
import { planFolderQuiz } from './folderquiz.js';
import { consolidate } from './consolidate.js';
import { previewQuiz, scoreAttempt } from './quiz.js';
import { planQuiz } from './quizplan.js';
import { dedupAppend, summarizeFolderAdd, summarizeLibraryAdd } from './folderfiles.js';
import { openSettings } from './ui/settings.js';
import { el, toast, truncate, uid, openModal, relativeTime, debounce } from './util.js';

const dom = {
  library: document.getElementById('library'),
  folder: document.getElementById('folder'),
  folders: document.getElementById('folders'),
  foldersList: document.getElementById('folders-list'),
  btnNewFolder: document.getElementById('btn-new-folder'),
  reader: document.getElementById('reader'),
  scroll: document.getElementById('viewer-scroll'),
  loading: document.getElementById('viewer-loading'),
  loadingText: document.getElementById('viewer-loading-text'),
  docName: document.getElementById('doc-name'),
  docBadge: document.getElementById('doc-badge'),
  btnHome: document.getElementById('btn-home'),
  btnOpen: document.getElementById('btn-open'),
  btnNotes: document.getElementById('btn-notes'),
  btnNote: document.querySelector('.selection-toolbar [data-action="note"]'),
  btnExport: document.getElementById('btn-export'),
  btnSettings: document.getElementById('btn-settings'),
  dropzone: document.getElementById('dropzone'),
  recents: document.getElementById('recents'),
  recentsList: document.getElementById('recents-list'),
  toolbar: document.getElementById('selection-toolbar'),
  askToolbar: document.getElementById('ask-toolbar'),
  swatches: document.getElementById('swatches'),
  zoomControls: document.getElementById('zoom-controls'),
  zoomLevel: document.getElementById('zoom-level'),
  zoomIn: document.getElementById('zoom-in'),
  zoomOut: document.getElementById('zoom-out'),
  status: document.getElementById('viewer-status'),
  countHighlights: document.getElementById('count-highlights'),
  countCards: document.getElementById('count-cards'),
  countQuiz: document.getElementById('count-quiz'),
  sidebar: document.getElementById('sidebar'),
  paneResize: document.getElementById('pane-resize'),
  notesPane: document.getElementById('notes-pane'),
  panels: {
    summary: document.getElementById('panel-summary'),
    highlights: document.getElementById('panel-highlights'),
    cards: document.getElementById('panel-cards'),
    quiz: document.getElementById('panel-quiz'),
    ask: document.getElementById('panel-ask'),
  },
};

const app = {
  viewer: null,
  highlighter: null,
  settings: null,
  sections: [],
  /** Derived sections before user edits (the editor diffs against these). */
  baseSections: [],
  activeConversationKey: null,
  pendingSelection: null,
  pendingAskSelection: null,
  pending: {
    overview: false,
    overviewProgress: null,
    sections: new Set(),
    chat: false,
    /** Live Ask answer text painted in place while the stream runs. */
    chatText: '',
    askStreamId: null,
    askConversationKey: null,
    askPriorMessages: null,
  },
  render,
  focusAnnotation,
  focusCard,
  createCardFromAnnotation,
  newCard,
  startCardReview,
  exitCardReview,
  reviewDecide,
  cardSearch: '',
  /** Known terms (see terms.js): the open reading's cards plus its folders' cards. */
  terms: [],
  folderCards: [],
  askAbout,
  draftCardBack,
  generateOverview,
  generateSection,
  goToSection,
  jumpToPage,
  jumpToSectionTitle,
  jumpToQuote,
  saveSectionEdits,
  exportAnki,
  refreshHighlights,
  studyDocument,
  studyAgain,
  stopStudy,
  retryFailedStudy,
  resumeStudy,
  retryPageStudy,
  autoStudy: null,
  bgStudy: null,
  quizView: { mode: 'setup', requested: null, answers: {} },
  folderView: { id: null, tab: 'readings', aggregate: null },
  toggleNotes,
  openFolder,
  closeFolder,
  openLibraryContextMenu,
  renameFolder,
  editFolderReadings,
  addFilesToFolder,
  removeReadingFromFolder,
  saveFolderNotes,
  openReadingFromFolder,
  consolidateFolder,
  exportFolderDeck,
  folderQuizPlan,
  startFolderQuiz,
  stopFolderQuizJob,
  retakeFolderQuiz,
  remakeFolderQuiz,
  removeFolderQuiz,
  takeReadingQuizInline,
  remakeReadingQuiz,
  removeReadingQuiz,
  openFolderQuizCoverage,
  openReadingQuizCoverage,
  closedReadingSections,
  loadFolderReadingQuizzes,
  renderFolderQuizRunner,
  quizPreview,
  startQuizGeneration,
  stopQuizJob,
  resumeQuiz,
  finishQuiz,
  retakeQuiz,
  showQuizSource,
};

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  document.body.classList.add(`platform-${window.api.platform}`);
  app.settings = await window.api.getSettings();
  state.settings = app.settings;
  wirePaneResize();
  applyPaneWidth(clampPaneWidth(app.settings.paneWidth, window.innerWidth));
  if (app.settings.paneClosed) setPaneClosed(true);
  app.autoStudy = createAutoStudy({
    onStatus: showViewerStatus,
    onChange: (scope) => {
      // Scheduled, not painted here: a page can finish studying while the
      // window is minimised or the page is far off screen.
      app.highlighter?.invalidate(scope);
      refreshStudyChrome();
      render();
    },
  });
  app.bgStudy = createBackgroundStudy({
    settings: () => app.settings,
    onEvent: onBackgroundEvent,
    // The background run consults the live foreground ledger so a page the
    // reader studied after the job loaded is never studied twice.
    isForegroundStudied: (libraryId, key) => state.doc?.libraryId === libraryId && isStudied(key),
  });
  renderSwatches();
  await renderLibrary();
  await app.bgStudy.restore();
  await renderFolders();
  wireChrome();
  wireSelection();
  wireAskSelection();
  wireDragAndDrop();
  wireShortcuts();
  subscribe(onStoreChange);

  // Quiz builds run detached in the main process; their progress and
  // completion arrive here no matter which reading is open.
  window.api.quiz.onProgress(onQuizJobProgress);
  window.api.quiz.onDone(onQuizJobDone);
  window.api.folderQuiz.onProgress(onFolderQuizJobProgress);
  window.api.folderQuiz.onDone(onFolderQuizJobDone);

  // Live Ask answers stream token-by-token from the main process; the
  // handlers ignore events for streams that are no longer current.
  window.api.ai.onAskToken(onAskToken);
  window.api.ai.onAskVia(onAskVia);
  window.api.ai.onAskDone(onAskDone);
  window.api.ai.onAskError(onAskError);
}

/**
 * The selection toolbar offers types, not colors: highlighting something is
 * saying what it is, and the color follows from that. Keys 1-3 are the same
 * three, in the same order, and 4 is the one at the end — "…", for a type of
 * your own, which paints pink like every type you name.
 */
function renderSwatches() {
  dom.swatches.replaceChildren();
  HIGHLIGHT_TYPES.forEach((type, index) => {
    const swatch = el('button', {
      class: 'swatch',
      'data-color': type.color,
      'data-type': type.label,
      title: `${type.label} — ${type.hint} (${index + 1})`,
      onclick: () => commitHighlight(type.label),
    });
    dom.swatches.append(swatch);
  });

  const own = el('button', {
    class: 'swatch is-custom',
    'data-color': CUSTOM_COLOR,
    'data-type': '…',
    title: `A type of your own (${HIGHLIGHT_TYPES.length + 1})`,
  });
  own.addEventListener('click', () => openCustomTypePicker(own));
  dom.swatches.append(own);
}

/**
 * Highlight as something of your own: the picker offers the types already
 * named in this reading, and a box for a new one.
 *
 * The selection the toolbar captured is held onto here, because opening the
 * picker takes focus out of the document and can clear it — what is being
 * highlighted was decided when the toolbar appeared, not when the name is
 * typed.
 */
function openCustomTypePicker(anchor) {
  const pending = app.pendingSelection;
  if (!pending) return;

  openLabelMenu(
    anchor,
    {
      current: null,
      quick: customTypesUsed(state.sidecar?.annotations ?? []),
      placeholder: 'name this highlight…',
      swatch: true,
    },
    (type) => {
      if (!type) return;
      app.pendingSelection = pending;
      commitHighlight(type);
    }
  );
}

/** The library screen: every document that has been imported, newest-opened first. */
async function renderLibrary() {
  const entries = await window.api.listLibrary();
  dom.recents.hidden = entries.length === 0;
  dom.recentsList.replaceChildren();
  for (const entry of entries) {
    dom.recentsList.append(buildLibraryRow(entry));
  }
}

/** One row of the library list. Factored out so background-study can refresh a single row in place. */
function buildLibraryRow(entry) {
  const bits = [];
  if (entry.annotations) bits.push(`${entry.annotations} highlight${entry.annotations === 1 ? '' : 's'}`);
  if (entry.flashcards) bits.push(`${entry.flashcards} card${entry.flashcards === 1 ? '' : 's'}`);
  if (entry.hasSummary) bits.push('summarized');
  bits.push(`opened ${relativeTime(entry.lastOpenedAt)}`);

  const job = app.bgStudy?.liveJobFor(entry.id);
  const failure = !job ? bgFailures.get(entry.id) : null;
  const shortFailure =
    failure && failure.length > 90 ? `${failure.slice(0, 87)}…` : failure;
  const statusNode = job
    ? el('div', { class: 'bg-status', text: describeBackgroundJob(job) })
    : failure
      ? el('div', { class: 'bg-status failed', text: `Background study failed · ${shortFailure}`, title: failure })
      : null;
  return el(
    'li',
    {
      'data-entry-id': entry.id,
      onclick: () => openEntry(entry.id),
      oncontextmenu: (event) => {
        event.preventDefault();
        event.stopPropagation();
        openLibraryContextMenu(event.clientX, event.clientY, entry);
      },
    },
    el('span', { class: 'doc-badge', text: entry.docType }),
    el(
      'div',
      { class: 'recent-main' },
      el('div', { class: 'recent-name', text: entry.name }),
      el('div', { class: 'recent-meta', text: bits.join(' · ') }),
      statusNode
    ),
    el('button', {
      class: 'link-btn',
      text: 'Show files',
      title: entry.dir,
      onclick: (event) => {
        event.stopPropagation();
        window.api.revealInLibrary(entry.id);
      },
    }),
    el('button', {
      class: 'link-btn danger',
      text: 'Remove',
      onclick: (event) => {
        event.stopPropagation();
        confirmRemove(entry);
      },
    })
  );
}

/** One-line status for a live background-study job on a library row. */
function describeBackgroundJob(job) {
  const range = job.from === job.to ? `p. ${job.from}` : `pp. ${job.from}–${job.to}`;
  const total = job.to - job.from + 1;
  if (job.status === 'queued') return `Queued for background study · ${range}`;
  const at = job.ocrPage ? `recognizing text on p. ${job.ocrPage}` : `p. ${job.currentPage ?? job.from}`;
  return `Background study · ${at} (${job.done.length}/${total} done)`;
}

/**
 * Paint a job-progress event straight onto the row's status line: no
 * listLibrary round-trip, so rapid events stay ordered and the page count
 * ticks live. Returns false when the row has no status line yet (the job
 * started after the row was built) — the caller then does a full refresh.
 */
function paintBackgroundStatus(job) {
  const row = dom.recentsList?.querySelector(`li[data-entry-id="${CSS.escape(job.libraryId)}"]`);
  const node = row?.querySelector('.bg-status');
  if (!node) return false;
  node.classList.remove('failed');
  node.removeAttribute('title');
  node.textContent = describeBackgroundJob(job);
  return true;
}

/** Refresh one library row in place when a background job changes state. */
const rowRefreshGeneration = new Map(); // libraryId -> generation, so a slow
// listLibrary from an earlier event can't overwrite a newer row state.
function refreshBackgroundRow(libraryId) {
  const generation = (rowRefreshGeneration.get(libraryId) ?? 0) + 1;
  rowRefreshGeneration.set(libraryId, generation);
  const row = dom.recentsList?.querySelector(`li[data-entry-id="${CSS.escape(libraryId)}"]`);
  if (!row) return;
  window.api
    .listLibrary()
    .then((entries) => {
      if (rowRefreshGeneration.get(libraryId) !== generation) return;
      const entry = entries.find((item) => item.id === libraryId);
      if (!entry) {
        row.remove();
        return;
      }
      row.replaceWith(buildLibraryRow(entry));
    })
    .catch((err) => console.error('[bgstudy] row refresh failed', err));
}

/** Background-study events: keep the library row honest and narrate the big moments. */
const bgFailures = new Map(); // libraryId -> short error text from the last failed job
function onBackgroundEvent(event) {
  const { kind, job, delta } = event;
  if (kind === 'job-queued' && job) bgFailures.delete(job.libraryId);
  if (kind === 'job-failed' && job) bgFailures.set(job.libraryId, job.error || 'unknown error');

  if (kind === 'job-progress' && job) {
    // The page count ticks live, straight onto the row — no listLibrary
    // round-trip, so rapid events can't resolve out of order and freeze the
    // row on a stale count.
    if (!paintBackgroundStatus(job)) refreshBackgroundRow(job.libraryId);
    // A page the background run finished while this document is open folds
    // into the reader: its highlights show up and the ledger stays current,
    // so the foreground never re-studies it.
    if (delta && state.doc?.libraryId === job.libraryId) {
      const scopes = mergeBackgroundResults(delta);
      for (const scope of scopes) app.highlighter?.invalidate(scope);
      if (scopes.length) {
        refreshStudyChrome();
        rebuildTerms();
        render();
      }
    }
  } else if (job) {
    refreshBackgroundRow(job.libraryId);
  }

  switch (kind) {
    case 'job-queued':
      toast(`Background study queued for “${job.name}” (pp. ${job.from}–${job.to}).`);
      break;
    case 'job-done': {
      const { totals = {}, failed = 0 } = event;
      const bits = [];
      if (totals.vocab) bits.push(`${totals.vocab} term${totals.vocab === 1 ? '' : 's'}`);
      const what = bits.length ? bits.join(', ') : 'nothing new to study';
      toast(`Background study finished “${job.name}”: ${what}.${failed ? ` ${failed} page(s) failed.` : ''}`);
      break;
    }
    case 'job-failed':
      toast(`Background study stopped for “${job.name}”: ${job.error ?? 'unknown error'}`, 'error', 7000);
      pickupUnfinishedBackgroundPages(job);
      break;
    case 'job-cancelled':
      toast(`Background study cancelled for “${job.name}”.`);
      pickupUnfinishedBackgroundPages(job);
      break;
    default:
      break; // progress only moves the row status, handled above
  }
}

/**
 * A background job for the open document died before finishing: the
 * foreground sweep skipped its pages (the job owned them), so hand the
 * unfinished ones to auto-study now rather than leaving them unstudied.
 */
function pickupUnfinishedBackgroundPages(job) {
  if (!job || state.doc?.libraryId !== job.libraryId) return;
  if (state.doc.docType !== 'pdf' || !app.viewer) return;
  const pages = remainingPages(job);
  if (!pages.length) return;
  app.autoStudy?.enqueueAll(pages.map((page) => pdfUnit(`page:${page}`)));
}

/** Right-click menu on a library row. */
function openLibraryContextMenu(x, y, entry) {
  const live = app.bgStudy?.liveJobFor(entry.id);
  const noKey = !app.settings.hasApiKey;
  const items = [];
  if (entry.docType === 'pdf') {
    items.push({
      label: live
        ? 'Background study… (already queued)'
        : noKey
          ? 'Background study… (needs API key)'
          : 'Background study…',
      title: noKey ? 'Add an OpenRouter API key in Settings to study in the background.' : undefined,
      disabled: noKey || Boolean(live),
      onClick: () => openBackgroundStudyDialog(entry),
    });
  }
  if (live) {
    items.push({
      label: 'Cancel background study',
      danger: true,
      onClick: () => app.bgStudy.cancelForLibrary(entry.id),
    });
  }
  items.push({
    label: noKey ? 'Generate quiz\u2026 (needs API key)' : 'Generate quiz\u2026',
    title: noKey
      ? 'Add an OpenRouter API key in Settings to generate quizzes.'
      : `Build a quiz from the notes in \u201c${entry.name}\u201d without opening it.`,
    disabled: noKey,
    onClick: () => openQuizDialog(entry),
  });
  showContextMenu(x, y, items);
}

/**
 * The page-range popup: pick From/To, defaulting to the pages not yet
 * studied. The page count comes from a headless pdf.js open — nothing is
 * rendered and the reader never opens.
 */
function openBackgroundStudyDialog(entry) {
  if (!requireKey()) return;
  if (app.bgStudy.liveJobFor(entry.id)) {
    toast('This document already has a background study queued.');
    return;
  }

  let pageCount = null;
  let fromInput;
  let toInput;
  let hint;
  let startButton;

  const close = openModal((done) => {
    fromInput = el('input', { type: 'number', min: '1', value: '', disabled: true });
    toInput = el('input', { type: 'number', min: '1', value: '', disabled: true });
    hint = el('p', { class: 'hint', text: 'Loading page count…' });
    startButton = el('button', {
      class: 'btn btn-primary',
      text: 'Start background study',
      disabled: true,
      onclick: start,
    });
    return el(
      'div',
      {},
      el('h2', { text: 'Background study' }),
      el('p', {
        class: 'sub',
        text: `“${entry.name}” will be studied page by page without opening it. ` +
          'It keeps going while you read — the page you are on is always studied first — ' +
          'and resumes on its own if interrupted.',
      }),
      el('div', { class: 'field' }, el('label', { text: 'From page' }), fromInput),
      el('div', { class: 'field' }, el('label', { text: 'To page' }), toInput),
      el('div', { class: 'field' }, hint),
      el(
        'div',
        { class: 'modal-actions' },
        el('button', { class: 'btn', text: 'Cancel', onclick: () => done() }),
        startButton
      )
    );
  });

  async function start() {
    let from;
    let to;
    try {
      ({ from, to } = clampPageRange(fromInput.value, toInput.value, pageCount));
    } catch (err) {
      toast(err.message, 'error', 5000);
      return;
    }
    // The document is already open: background-studying it is just auto-study.
    if (state.doc?.libraryId === entry.id) {
      const units = [];
      for (let page = from; page <= to; page += 1) units.push(pdfUnit(`page:${page}`));
      app.autoStudy.enqueueAll(units);
      toast(`Studying pp. ${from}–${to} of the open document.`);
    } else {
      try {
        await app.bgStudy.addJob({ libraryId: entry.id, name: entry.name, from, to });
      } catch (err) {
        toast(err.message, 'error', 6000);
        return;
      }
    }
    close();
  }

  (async () => {
    try {
      const doc = await window.api.loadDocument(entry.id);
      if (doc.docType !== 'pdf') throw new Error('Background study only supports PDFs.');
      const text = await openHeadlessPdf(doc);
      pageCount = text.pageCount;
      text.destroy();

      const sidecar = await window.api.readSidecar(entry.id);
      const studied = (key) => {
        const record = sidecar.autoStudy?.[key];
        return Boolean(record) && !record.error;
      };
      const studiedCount = Object.keys(sidecar.autoStudy ?? {}).filter(studied).length;
      const first = firstUnstudiedPage(1, pageCount, studied) ?? 1;
      const last = lastUnstudiedPage(1, pageCount, studied) ?? pageCount;
      fromInput.value = String(first);
      toInput.value = String(last);
      fromInput.max = String(pageCount);
      toInput.max = String(pageCount);
      fromInput.disabled = false;
      toInput.disabled = false;
      startButton.disabled = false;
      hint.textContent =
        studiedCount === 0
          ? `${pageCount} pages, none studied yet.`
          : `${pageCount} pages · ${studiedCount} already studied (skipped by default).`;
      if (first > last) hint.textContent = `All ${pageCount} pages are already studied.`;
    } catch (err) {
      hint.textContent = `Couldn't load this document: ${err.message}`;
    }
  })();
}

/**
 * The mini quiz tab: coverage picker plus question count for any reading,
 * open or not. Confirming starts a background quiz job; a toast announces
 * the finished quiz.
 */
/**
 * Remember the PDF outline in the sidecar so the library's "Generate quiz…"
 * dialog can group pages under their section headers without opening the
 * reading. The outline is only trusted while the file's content hash matches
 * the one it was captured under.
 */
function cacheOutline(sections) {
  if (state.doc?.docType !== 'pdf' || !state.sidecar) return;
  state.sidecar.document.outline = (sections ?? []).map((section) => ({
    id: section.id,
    title: section.title,
    fromPage: section.fromPage,
    toPage: section.toPage,
  }));
  state.sidecar.document.outlineHash = state.sidecar.document.contentHash ?? null;
  persist();
}

function openQuizDialog(entry) {
  if (!requireKey()) return;
  const isOpen = state.doc?.libraryId === entry.id;

  const st = {
    loading: true,
    units: [],
    groups: [],
    unitWord: 'page',
    deselected: {},
    expanded: {},
    requested: 10,
  };

  let close;
  let body;
  let countInput;
  let statusLine;
  let buildButton;

  const includedUnits = () => st.units.filter((unit) => !st.deselected[unit.key]);
  const plan = () => planQuiz(includedUnits(), st.requested);

  /** Cached outline when it is fresh for this sidecar, else []. */
  function freshOutline(sidecar) {
    const outline = sidecar.document?.outline ?? [];
    if (outline.length === 0) return [];
    const fresh =
      (sidecar.document?.outlineHash ?? null) === (sidecar.document?.contentHash ?? null);
    return fresh ? outline : [];
  }

  /**
   * Section headers for a closed reading: the cached outline when fresh,
   * otherwise extracted from the PDF on demand (then cached for next time).
   */
  async function dialogSections(entry, sidecar) {
    const cached = freshOutline(sidecar);
    return cached.length > 0 ? cached : closedReadingSections(entry.id);
  }

  /** Section groups for the picker: outline sections when known, else one flat group. */
  function dialogGroups(units, sections) {
    if (st.unitWord !== 'page' || sections.length === 0) {
      return [
        {
          id: 'all',
          title: st.unitWord === 'page' ? 'Pages with notes' : 'Sections with notes',
          children: units,
        },
      ];
    }
    const pageOf = (unit) => Number(String(unit.key).split(':')[1]);
    const groups = sections
      .map((section) => ({
        id: section.id,
        title: section.title,
        children: units.filter((unit) => {
          const page = pageOf(unit);
          return (
            Number.isFinite(page) &&
            page >= (section.fromPage ?? 1) &&
            page <= (section.toPage ?? Number.MAX_SAFE_INTEGER)
          );
        }),
      }))
      .filter((group) => group.children.length > 0);
    const placed = new Set(groups.flatMap((group) => group.children.map((unit) => unit.key)));
    const rest = units.filter((unit) => !placed.has(unit.key));
    if (rest.length > 0) groups.push({ id: 'quiz:other-pages', title: 'Other pages', children: rest });
    return groups;
  }

  function dialogGroup(group) {
    const children = group.children;
    const allOn = children.every((unit) => !st.deselected[unit.key]);
    const open = Boolean(st.expanded[group.id]);
    const head = el(
      'div',
      {
        class: 'section-head',
        onclick: () => {
          st.expanded[group.id] = !open;
          renderDialog();
        },
      },
      el('span', { style: 'color:var(--text-faint);font-size:11px;', text: open ? '\u25be' : '\u25b8' }),
      el('span', { class: 'section-title', text: group.title, title: group.title }),
      el('button', {
        class: 'link-btn',
        text: allOn ? 'Unselect all' : 'Select all',
        title: allOn
          ? `Leave every ${st.unitWord} in this section out of the quiz`
          : `Put every ${st.unitWord} in this section into the quiz`,
        onclick: (event) => {
          event.stopPropagation();
          for (const unit of children) {
            if (allOn) st.deselected[unit.key] = true;
            else delete st.deselected[unit.key];
          }
          renderDialog();
        },
      })
    );
    const wrap = el('div', { class: 'section-item' }, head);
    if (open) {
      const countByKey = new Map(plan().allocation.map((slot) => [slot.key, slot.count]));
      const rows = el('div', { class: 'quiz-pages' });
      for (const unit of children) {
        const off = Boolean(st.deselected[unit.key]);
        const count = countByKey.get(unit.key);
        rows.append(
          el(
            'div',
            {
              class: `quiz-page${off ? ' is-off' : ''}`,
              title: off ? `Include this ${st.unitWord} in the quiz` : `Leave this ${st.unitWord} out of the quiz`,
              onclick: () => {
                if (off) delete st.deselected[unit.key];
                else st.deselected[unit.key] = true;
                renderDialog();
              },
            },
            el('span', { class: 'quiz-page-check', text: off ? '' : '\u2713' }),
            el('span', { class: 'quiz-page-label', text: unit.label, title: unit.label }),
            el('span', {
              class: 'quiz-coverage-notes',
              text: `${unit.noteCount} note${unit.noteCount === 1 ? '' : 's'}`,
            }),
            ...(count === undefined ? [] : [el('span', { class: 'quiz-coverage-count', text: `${count}Q` })])
          )
        );
      }
      wrap.append(rows);
    }
    return wrap;
  }

  function renderDialog() {
    const p = plan();
    body.replaceChildren();
    if (st.loading) {
      body.append(el('p', { class: 'hint', text: 'Loading notes\u2026' }));
    } else if (st.units.length === 0) {
      body.append(
        el('p', {
          class: 'hint',
          text: 'No notes yet \u2014 highlight something or add a note first, then build a quiz.',
        })
      );
    } else {
      for (const group of st.groups) body.append(dialogGroup(group));
    }

    const included = includedUnits();
    const plural = st.unitWord === 'page' ? 'pages' : 'sections';
    statusLine.textContent =
      st.units.length === 0
        ? ''
        : `${included.length} of ${st.units.length} ${plural} \u00b7 ${p.total} question${p.total === 1 ? '' : 's'}` +
          (p.clamped ? ' (adjusted to fit your notes)' : '');
    buildButton.disabled = st.loading || p.allocation.length === 0;
  }

  async function load() {
    try {
      if (isOpen) {
        const sections = (await app.viewer?.getSections?.()?.catch(() => [])) ?? [];
        st.units = buildUnits(app.viewer, sections);
        st.unitWord = app.viewer?.type === 'pdf' ? 'page' : 'section';
        st.groups = dialogGroups(st.units, sections);
      } else {
        const sidecar = await window.api.readSidecar(entry.id);
        st.units = unitsFromAnnotations(sidecar.annotations ?? []);
        st.unitWord = sidecar.document?.docType === 'pdf' ? 'page' : 'section';
        st.groups = dialogGroups(st.units, await dialogSections(entry, sidecar));
      }
      if (st.groups.length > 0) st.expanded[st.groups[0].id] = true;
    } catch (err) {
      body.replaceChildren(el('p', { class: 'hint', text: `Could not load notes: ${err.message}` }));
      return;
    } finally {
      st.loading = false;
    }
    renderDialog();
  }

  async function build() {
    const spec = quizJobSpec({
      libraryId: entry.id,
      docTitle: entry.name,
      units: st.units,
      requested: st.requested,
      deselected: st.deselected,
    });
    if (!spec) {
      toast('There are no notes to build a quiz from yet.', 'error', 5000);
      return;
    }
    buildButton.disabled = true;
    try {
      const jobId = await window.api.quiz.start(spec);
      quizJobs.set(jobId, { libraryId: entry.id, docTitle: entry.name, fromTab: false, planned: spec.planned, questionsDone: 0 });
    } catch (err) {
      toast(err.message, 'error', 8000);
      buildButton.disabled = false;
      return;
    }
    close();
    toast(`Building a quiz for \u201c${entry.name}\u201d \u2014 we\u2019ll let you know when it\u2019s ready.`);
  }

  close = openModal(() => {
    body = el('div', {});
    statusLine = el('div', {
      style: 'font-size:11px;color:var(--text-faint);line-height:1.5;margin-bottom:4px;',
    });

    countInput = el('input', {
      type: 'number',
      class: 'quiz-count',
      min: '1',
      value: String(st.requested),
      style: 'width:84px;',
      title: 'How many questions to ask',
    });
    let pending = null;
    countInput.addEventListener('input', () => {
      pending = countInput.value;
    });
    const commit = () => {
      const raw = pending ?? countInput.value;
      pending = null;
      const n = Math.floor(Number(raw));
      st.requested = raw !== '' && Number.isFinite(n) ? Math.max(1, Math.floor(n)) : Math.max(1, plan().total);
      const next = plan();
      if (next.clamped) st.requested = next.total;
      countInput.value = String(st.requested);
      renderDialog();
    };
    countInput.addEventListener('change', commit);
    countInput.addEventListener('blur', commit);
    countInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
      }
    });

    buildButton = el('button', {
      class: 'btn btn-primary',
      text: 'Generate quiz',
      disabled: true,
      onclick: build,
    });

    const root = el(
      'div',
      {},
      el('h2', { text: `Quiz \u2014 ${entry.name}` }),
      el('p', {
        class: 'sub',
        text: 'Pick what the quiz covers. It builds in the background \u2014 we\u2019ll let you know when it\u2019s ready.',
      }),
      body,
      el(
        'div',
        { style: 'display:flex;align-items:flex-end;gap:10px;margin:8px 0 6px;' },
        el(
          'div',
          {},
          el('label', { style: 'display:block;font-size:12px;font-weight:600;margin-bottom:5px;', text: 'Questions' }),
          countInput
        )
      ),
      statusLine,
      el(
        'div',
        { class: 'modal-actions' },
        el('button', { class: 'btn', text: 'Cancel', onclick: () => close() }),
        buildButton
      )
    );
    load();
    return root;
  });
}

/** The folders strip on the library screen. */
async function renderFolders() {
  const folders = await window.api.folders.list();
  dom.foldersList.replaceChildren();

  if (folders.length === 0) {
    dom.foldersList.append(
      el('li', {
        class: 'folders-empty',
        text: 'No folders yet. Make one per class, then add its readings.',
      })
    );
    return;
  }

  for (const folder of folders) {
    dom.foldersList.append(
      el(
        'li',
        { onclick: () => openFolder(folder.id) },
        el('span', { class: 'folder-chip-icon', text: '📁' }),
        el(
          'div',
          { class: 'recent-main' },
          el('div', { class: 'recent-name', text: folder.name }),
          el('div', {
            class: 'recent-meta',
            text: `${folder.readingCount} reading${folder.readingCount === 1 ? '' : 's'}`,
          })
        ),
        el('button', {
          class: 'link-btn danger',
          text: 'Delete',
          title: 'Delete the folder. The readings themselves are kept.',
          onclick: async (event) => {
            event.stopPropagation();
            await window.api.folders.remove(folder.id);
            toast(`Deleted “${folder.name}”. Its readings are still in your library.`);
            renderFolders();
          },
        })
      )
    );
  }
}

/* ---------------- the width of the right-hand pane ---------------- */

/**
 * One width for whatever is on the right — the tabs or the notes sheet — so
 * the document column stays put when notes open and close. The width lives in
 * a CSS custom property, which is why dragging the divider costs no re-render;
 * settings only hear about it when the gesture ends.
 */
let paneWidth = DEFAULT_PANE_WIDTH;
/** The whole right-hand pane snapped shut; the divider stays as an edge handle. */
let paneClosed = false;
/** Wired in wirePaneResize; shows the reopen tab when the pane snaps shut. */
let reopenTabApi = null;

function applyPaneWidth(width) {
  paneWidth = width;
  document.documentElement.style.setProperty('--pane-width', `${width}px`);
  dom.paneResize?.setAttribute('aria-valuenow', String(width));
}

/**
 * Snap the pane fully closed or reopen it. Closing parks the width at 0 and
 * hides the pane column; reopening restores the last open width. The state
 * persists like the width does, and applies identically whether the tabs or
 * the notes sheet is showing — they share the one pane.
 */
function setPaneClosed(closed) {
  closed = Boolean(closed);
  if (closed === paneClosed) return;
  paneClosed = closed;
  dom.reader.classList.toggle('pane-closed', closed);
  if (closed) {
    document.documentElement.style.setProperty('--pane-width', '0px');
    dom.paneResize?.setAttribute('aria-valuenow', '0');
    dom.paneResize?.setAttribute('title', 'Sidebar closed — drag or click to reopen');
    reopenTabApi?.flash();
  } else {
    applyPaneWidth(clampPaneWidth(paneWidth, window.innerWidth));
    dom.paneResize?.setAttribute('title', 'Drag to resize · double-click to reset');
  }
  if (app.settings) app.settings.paneClosed = closed;
  savePaneClosed(closed);
}

const savePaneWidth = debounce((width) => {
  window.api.setSettings({ paneWidth: width }).catch((err) => console.error('[settings]', err));
}, 400);

const savePaneClosed = debounce((closed) => {
  window.api.setSettings({ paneClosed: closed }).catch((err) => console.error('[settings]', err));
}, 400);

function wirePaneResize() {
  if (!dom.paneResize) return;
  // Zero is a real stop now: the pane snaps fully closed.
  dom.paneResize.setAttribute('aria-valuemin', '0');
  dom.paneResize.setAttribute('aria-valuemax', String(MAX_PANE_WIDTH));

  const paneResizer = createPaneResizer({
    handle: dom.paneResize,
    apply: applyPaneWidth,
    commit: (width) => {
      applyPaneWidth(width);
      if (app.settings) app.settings.paneWidth = width;
      savePaneWidth(width);
    },
    current: () => paneWidth,
    isClosed: () => paneClosed,
    setClosed: setPaneClosed,
  });

  // The reopen tab pops out when the pointer nears the right edge of a shut
  // pane, and tucks back away otherwise. It is part of the divider handle,
  // so grabbing it drags the pane back open like the handle itself.
  reopenTabApi = wireReopenTab({
    handle: dom.paneResize,
    isClosed: () => paneClosed,
    isDragging: () => paneResizer.isDragging(),
  });

  // A window that shrinks below what the stored width allows gives the
  // document its room back, without forgetting what was asked for. A closed
  // pane stays closed — only the remembered open width is fitted.
  window.addEventListener('resize', () => {
    const fitted = clampPaneWidth(paneWidth, window.innerWidth);
    if (fitted !== paneWidth) {
      paneWidth = fitted;
      if (!paneClosed) applyPaneWidth(fitted);
    }
  });
}

/* ---------------- notes pane ---------------- */

/**
 * The notes sheet takes the right side of the reader over from the sidebar:
 * the document simply narrows, and the tabs come back when notes close. One
 * pane at a time keeps the reading column wide enough to actually read in.
 */
function toggleNotes(next = !state.notesOpen) {
  const open = Boolean(next) && Boolean(state.doc);
  if (open === state.notesOpen) {
    if (open) renderNoteSheet(dom.notesPane, app);
    return;
  }
  // The sheet lives in the right-hand pane: asking for notes reopens it.
  if (open && paneClosed) setPaneClosed(false);
  state.notesOpen = open;
  dom.reader.classList.toggle('notes-open', open);
  dom.sidebar.hidden = open;
  dom.notesPane.hidden = !open;
  dom.btnNotes.classList.toggle('is-on', open);
  dom.btnNotes.setAttribute('aria-pressed', String(open));
  if (open) {
    renderNoteSheet(dom.notesPane, app);
    setTimeout(() => dom.notesPane.querySelector('.sheet-doc')?.focus(), 0);
  }
}

/* ---------------- folder screen ---------------- */

async function openFolder(id) {
  app.folderView = { id, tab: 'readings', aggregate: null, quizState: { mode: 'setup' } };
  dom.library.hidden = true;
  dom.reader.hidden = true;
  dom.folder.hidden = false;
  render();
  await refreshFolder();
}

async function refreshFolder() {
  const id = app.folderView.id;
  if (!id) return;
  try {
    const [aggregate, deck, quizzes, notes] = await Promise.all([
      window.api.folders.aggregate(id),
      window.api.folders.readDeck(id),
      window.api.folders.readQuizzes(id),
      window.api.folders.readNotes(id),
    ]);
    if (app.folderView.id !== id) return;
    app.folderView.aggregate = aggregate;
    app.folderView.deck = deck;
    app.folderView.quizzes = quizzes;
    app.folderView.notes = notes;
  } catch (err) {
    toast(err.message, 'error', 7000);
    closeFolder();
    return;
  }
  render();
}

function closeFolder() {
  app.folderView = { id: null, tab: 'readings', aggregate: null };
  dom.folder.hidden = true;
  dom.library.hidden = false;
  renderLibrary();
  renderFolders();
  render();
}

function renameFolder() {
  const view = app.folderView;
  openFolderNamePrompt({
    title: 'Rename folder',
    value: view.aggregate?.folder.name ?? '',
    onSave: async (name) => {
      await window.api.folders.rename(view.id, name);
      await refreshFolder();
      renderFolders();
    },
  });
}

async function editFolderReadings() {
  const view = app.folderView;
  const library = await window.api.listLibrary();
  openReadingPicker({
    folderName: view.aggregate?.folder.name ?? 'this folder',
    library,
    selectedIds: view.aggregate?.folder.readingIds ?? [],
    onSave: async (ids) => {
      await window.api.folders.setReadings(view.id, ids);
      await refreshFolder();
      renderFolders();
    },
  });
}

/**
 * Add files from disk to the open folder. Each file is imported into the
 * library first (content-hash dedup: already-imported files are just
 * attached), then the folder's reading list is updated. Nothing opens — the
 * user stays on the folder screen. `paths` is null when called from the
 * button, which opens a multi-select dialog instead.
 */
async function addFilesToFolder(paths = null) {
  const view = app.folderView;
  if (!view?.id) return;
  if (paths == null) {
    const picked = await window.api.openDocumentsDialog();
    if (!picked || picked.length === 0) return;
    paths = picked;
  }
  if (paths.length === 0) return;
  const folderName = view.aggregate?.folder.name ?? 'this folder';
  const existing = view.aggregate?.folder.readingIds ?? [];
  const newIds = [];
  let alreadyImported = 0;
  const failed = [];
  for (const sourcePath of paths) {
    try {
      const entry = await window.api.importDocument(sourcePath);
      if (entry.alreadyImported) alreadyImported += 1;
      newIds.push(entry.id);
    } catch (err) {
      failed.push({ path: sourcePath, error: err?.message ?? String(err) });
    }
  }
  const memberIds = dedupAppend(existing, newIds);
  const appended = memberIds.length - existing.length;
  if (appended > 0) {
    await window.api.folders.setReadings(view.id, memberIds);
  }
  await refreshFolder();
  renderFolders();
  const { text, kind, ms } = summarizeFolderAdd({ appended, alreadyImported, failed }, folderName);
  toast(text, kind, ms);
}

/**
 * The folder's own sheet. Written straight to the folder's notes.json rather
 * than into any reading's sidecar — the folder owns this one. Debounced, and
 * the view's copy is updated in place so a redraw does not lose the text.
 */
const flushFolderNotes = debounce(async (id, html) => {
  try {
    const saved = await window.api.folders.writeNotes(id, { html });
    if (app.folderView.id === id) app.folderView.notes = saved;
  } catch (err) {
    toast(`Could not save the folder's notes: ${err.message}`, 'error', 7000);
  }
}, 700);

function saveFolderNotes(html) {
  const id = app.folderView.id;
  if (!id) return;
  app.folderView.notes = { ...(app.folderView.notes ?? {}), html };
  flushFolderNotes(id, html);
}

async function removeReadingFromFolder(readingId) {
  const view = app.folderView;
  const ids = (view.aggregate?.folder.readingIds ?? []).filter((id) => id !== readingId);
  await window.api.folders.setReadings(view.id, ids);
  await refreshFolder();
}

/** Open a reading from the folder screen, optionally jumping to a note. */
async function openReadingFromFolder(readingId, annotationId = null) {
  dom.folder.hidden = true;
  await openEntry(readingId);
  if (annotationId) {
    setTimeout(() => focusAnnotation(annotationId).catch(console.error), 400);
  }
}

/* ---------------- consolidation ---------------- */

async function consolidateFolder() {
  if (!requireKey()) return;
  const view = app.folderView;
  const readings = view.aggregate?.readings ?? [];

  const cards = readings.flatMap((reading) =>
    reading.flashcards.map((card) => ({
      id: `${reading.id}::${card.id}`,
      front: card.front,
      back: card.back,
      readingId: reading.id,
      readingName: reading.name,
    }))
  );

  if (cards.length === 0) {
    toast('These readings have no flashcards yet.', 'error', 5000);
    return;
  }

  app.folderView.consolidating = true;
  app.folderView.consolidateProgress = null;
  render();

  try {
    const result = await consolidate({
      cards,
      subject: view.aggregate.folder.name,
      callGroup: (payload) => window.api.ai.groupTerms(payload),
      callMerge: (payload) => window.api.ai.mergeCards(payload),
      onProgress: (progress) => {
        app.folderView.consolidateProgress = progress;
        render();
      },
    });

    await window.api.folders.writeDeck(view.id, {
      cards: result.cards,
      stats: result.stats,
      model: result.model,
      builtAt: new Date().toISOString(),
    });

    const { groups, absorbed, input, output } = result.stats;
    toast(
      groups > 0
        ? `Merged ${groups} group${groups === 1 ? '' : 's'}: ${input} cards became ${output}, ${absorbed} duplicate${absorbed === 1 ? '' : 's'} removed.`
        : `No overlaps found across ${input} cards — the deck has all of them.`,
      'info',
      7000
    );
  } catch (err) {
    toast(err.message, 'error', 8000);
  } finally {
    app.folderView.consolidating = false;
    app.folderView.consolidateProgress = null;
    await refreshFolder();
  }
}

/**
 * "Export deck to Anki" from a folder: first pick which files to export.
 * The deck is the consolidated deck filtered to the selected readings when
 * one exists (selecting everything is exactly today's behavior), otherwise
 * the selected readings' own cards.
 */
async function exportFolderDeck() {
  const view = app.folderView;
  const readings = (view.aggregate?.readings ?? [])
    .map((reading) => ({
      id: reading.id,
      name: reading.name,
      count: reading.flashcards?.length ?? 0,
    }))
    .filter((reading) => reading.count > 0);
  if (readings.length === 0) {
    toast('No cards to export yet.');
    return;
  }
  openExportDeckDialog(readings);
}

/** The file picker: checkboxes per reading, all checked by default. */
function openExportDeckDialog(readings) {
  const selected = new Set(readings.map((reading) => reading.id));
  let exportButton;
  let statusLine;

  const refresh = () => {
    const n = selected.size;
    exportButton.disabled = n === 0;
    exportButton.textContent = n === 0 ? 'Export' : `Export ${n} file${n === 1 ? '' : 's'}`;
    statusLine.textContent =
      n === 0
        ? 'Select at least one file.'
        : `${[...selected].reduce(
            (sum, id) => sum + readings.find((reading) => reading.id === id).count,
            0
          )} cards across ${n} file${n === 1 ? '' : 's'}.`;
  };

  const close = openModal((done) => {
    const list = el(
      'div',
      { class: 'pick-list' },
      ...readings.map((reading) => {
        const box = el('input', { type: 'checkbox', checked: true });
        box.addEventListener('change', () => {
          if (box.checked) selected.add(reading.id);
          else selected.delete(reading.id);
          refresh();
        });
        const row = el(
          'label',
          { class: 'pick-row' },
          box,
          el('span', { class: 'pick-name', text: reading.name }),
          el('span', {
            class: 'pick-count',
            text: `${reading.count} card${reading.count === 1 ? '' : 's'}`,
          })
        );
        return row;
      })
    );

    exportButton = el('button', {
      class: 'btn btn-primary',
      text: '',
      onclick: () => {
        done();
        runExportFolderDeck([...selected]);
      },
    });
    statusLine = el('p', { class: 'hint' });

    const body = el(
      'div',
      {},
      el('h2', { text: 'Export deck to Anki' }),
      el('p', {
        class: 'sub',
        text: 'Choose which files’ notecards go into the .apkg. Everything is checked to start — uncheck what you don’t want.',
      }),
      el(
        'div',
        { style: 'display:flex;gap:12px;margin-bottom:4px;' },
        el('button', {
          class: 'link-btn',
          text: 'Select all',
          onclick: () => {
            readings.forEach((reading) => selected.add(reading.id));
            list.querySelectorAll('input[type="checkbox"]').forEach((box) => (box.checked = true));
            refresh();
          },
        }),
        el('button', {
          class: 'link-btn',
          text: 'Unselect all',
          onclick: () => {
            selected.clear();
            list.querySelectorAll('input[type="checkbox"]').forEach((box) => (box.checked = false));
            refresh();
          },
        })
      ),
      list,
      el('div', { class: 'field' }, statusLine),
      el(
        'div',
        { class: 'modal-actions' },
        el('button', { class: 'btn', text: 'Cancel', onclick: () => done() }),
        exportButton
      )
    );
    refresh();
    return body;
  });
}

/** Build the deck from the selected files and write the .apkg. */
async function runExportFolderDeck(selectedIds) {
  const view = app.folderView;
  const chosen = new Set(selectedIds);
  const deck = view.deck;

  let cards;
  let consolidated;
  if (deck?.cards?.length) {
    // A consolidated card belongs to the export when at least one of the
    // readings it merged draws from the selection.
    cards = deck.cards
      .filter((card) => (card.mergedFrom ?? []).some((source) => chosen.has(source.readingId)))
      .map((card) => ({
        front: card.front,
        back: card.back,
        source: [...new Set((card.mergedFrom ?? []).map((source) => source.readingName))].join(' · '),
        // The label rides along as an Anki tag, so the deck can be filtered
        // by it there as well as here.
        tags: [...(card.label ? [card.label] : []), ...(card.mergedFrom?.length > 1 ? ['merged'] : [])],
      }));
    consolidated = true;
  } else {
    cards = (view.aggregate?.readings ?? [])
      .filter((reading) => chosen.has(reading.id))
      .flatMap((reading) =>
        (reading.flashcards ?? []).map((card) => ({
          front: card.front,
          back: card.back,
          source: reading.name,
          tags: card.tags ?? [],
        }))
      );
    consolidated = false;
  }

  if (cards.length === 0) {
    toast('No cards in the selected files.', 'error', 6000);
    return;
  }

  const name = view.aggregate.folder.name;
  const outPath = await window.api.saveFileDialog({
    defaultName: `${name}.apkg`,
    extension: 'apkg',
    label: 'Anki deck',
  });
  if (!outPath) return;

  try {
    const result = await window.api.exportAnki({
      outPath,
      deckName: name,
      extraTags: consolidated ? ['marginalia', 'consolidated'] : ['marginalia'],
      cards,
    });
    toast(`Exported ${result.exported} cards to “${result.deck}”.`, 'info', 6000);
    window.api.showItemInFolder(result.path);
  } catch (err) {
    toast(err.message, 'error', 8000);
  }
}

/* ---------------- folder quiz ---------------- */

/**
 * Every folder reading that has notes, with its annotated units — the
 * coverage picker lists these; the plan and the job spec filter them.
 */
function folderQuizReadings() {
  const view = app.folderView;
  return (view.aggregate?.readings ?? [])
    .map((reading) => ({
      id: reading.id,
      name: reading.name,
      docType: reading.docType,
      units: unitsFromAnnotations(reading.annotations),
    }))
    .filter((reading) => reading.units.length > 0);
}
app.folderQuizReadings = folderQuizReadings;

/**
 * The readings (and pages) the folder quiz covers: everything not
 * deselected in the coverage picker. Deselected keys are
 * `${readingId}::${unitKey}`, mirroring the reading quiz tab.
 */
function folderReadingsForQuiz() {
  const deselected = app.folderView.quizDeselected ?? {};
  return folderQuizReadings()
    .map((reading) => ({
      ...reading,
      units: reading.units.filter((unit) => !deselected[`${reading.id}::${unit.key}`]),
    }))
    .filter((reading) => reading.units.length > 0);
}

function folderQuizPlan() {
  const view = app.folderView;
  if (!view.aggregate) return null;
  return planFolderQuiz(folderReadingsForQuiz(), view.quizRequested ?? 10, {
    fullCoverage: Boolean(view.quizFullCoverage),
  });
}

/** The folder quiz job spec: readings with their annotated units and the plan's per-unit allocation. */
function folderQuizJobSpec() {
  const view = app.folderView;
  if (!view?.aggregate) return null;
  const readings = folderReadingsForQuiz();
  const plan = planFolderQuiz(readings, view.quizRequested ?? 10, {
    fullCoverage: Boolean(view.quizFullCoverage),
  });
  if (plan.readings.length === 0) return null;
  const byId = new Map(readings.map((reading) => [reading.id, reading]));
  return {
    folderId: view.id,
    folderName: view.aggregate.folder.name,
    readings: plan.readings.map((planned) => {
      const source = byId.get(planned.id);
      return {
        id: planned.id,
        name: planned.name,
        units: planned.units.map((slot) => {
          const unit = source.units.find((candidate) => candidate.key === slot.key);
          return {
            key: slot.key,
            label: slot.label,
            notes: unit.notes.map((note) => ({ id: note.id, text: note.text, note: note.note, kind: note.kind })),
          };
        }),
        allocation: planned.units.map((slot) => ({ key: slot.key, label: slot.label, count: slot.count })),
      };
    }),
    requested: plan.requested,
    planned: plan.total,
    fullCoverage: plan.fullCoverage,
  };
}

/**
 * Start a folder quiz build as a background job: it keeps going even if the
 * reader navigates away mid-build, and lands in the folder's quiz list.
 */
async function startFolderQuiz() {
  if (!requireKey()) return;
  const view = app.folderView;
  const spec = folderQuizJobSpec();
  if (!spec) {
    toast('Select at least one page with notes below.', 'error', 5000);
    return;
  }

  let jobId;
  try {
    jobId = await window.api.folderQuiz.start(spec);
  } catch (err) {
    toast(err.message, 'error', 8000);
    return;
  }
  app.folderQuizJobs.set(jobId, {
    folderId: spec.folderId,
    folderName: spec.folderName,
    planned: spec.planned,
    questionsDone: 0,
  });
  view.quizJobId = jobId;
  render();
}

/** Stop the folder quiz build; the partial quiz is scrapped. */
async function stopFolderQuizJob(jobId) {
  const job = app.folderQuizJobs.get(jobId);
  if (!job) return;
  app.folderQuizJobs.delete(jobId);
  try {
    await window.api.folderQuiz.cancel(jobId);
  } catch {
    /* the job is already gone */
  }
  const view = app.folderView;
  if (view?.quizJobId === jobId) view.quizJobId = null;
  render();
  toast('Quiz building stopped.');
}

function onFolderQuizJobProgress({ jobId, questions }) {
  const job = app.folderQuizJobs.get(jobId);
  if (!job) return;
  job.questionsDone = (job.questionsDone ?? 0) + (questions ?? 0);
  // Only re-render for the open folder; other folders' cards render when
  // their quiz tab opens.
  if (app.folderView?.id === job.folderId) render();
}

async function onFolderQuizJobDone({ jobId, quiz, error }) {
  const job = app.folderQuizJobs.get(jobId);
  app.folderQuizJobs.delete(jobId);
  if (!job) return;

  const view = app.folderView;
  const stillHere = view?.id === job.folderId;
  if (stillHere && view.quizJobId === jobId) view.quizJobId = null;

  if (error || !quiz) {
    toast(`Could not build the quiz for \u201c${job.folderName}\u201d: ${error ?? 'unknown error'}`, 'error', 8000);
    render();
    return;
  }

  // A remake swaps the old quiz out of the folder's quiz file instead of
  // prepending; anything else lands on top as before.
  const replaceId = job.replacesQuizId ?? null;
  const swapIn = (quizzes) =>
    replaceId && quizzes.some((candidate) => candidate.id === replaceId)
      ? quizzes.map((candidate) => (candidate.id === replaceId ? quiz : candidate))
      : [quiz, ...quizzes];
  try {
    if (stillHere) {
      const quizzes = swapIn(view.quizzes ?? []);
      await window.api.folders.writeQuizzes(view.id, quizzes);
      view.quizzes = quizzes;
    } else {
      const current = await window.api.folders.readQuizzes(job.folderId);
      await window.api.folders.writeQuizzes(job.folderId, swapIn(current));
    }
  } catch (err) {
    toast(`The quiz for \u201c${job.folderName}\u201d was built but could not be saved: ${err.message}`, 'error', 8000);
    render();
    return;
  }

  // The folder may be showing the quiz that was just replaced: drop back to
  // setup rather than pointing at a quiz that no longer exists.
  if (stillHere && replaceId && view.quizState?.quizId === replaceId) {
    view.quizState = { mode: 'setup' };
  }

  // Finished quizzes never auto-open; the toast points at the new card and
  // the user starts it when ready.
  const builtWord = job.remake ? 'remade' : 'built';
  const uncovered = (quiz.coverage ?? []).filter((slot) => slot.asked === 0);
  if (uncovered.length > 0) {
    toast(
      `Quiz for \u201c${job.folderName}\u201d ${builtWord} \u2014 ${quiz.questions.length} questions, ` +
        `but ${uncovered.length} reading${uncovered.length === 1 ? '' : 's'} could not be covered: ` +
        uncovered.map((slot) => slot.label).join(', '),
      'error',
      8000
    );
  } else if (stillHere && view.tab === 'quiz') {
    toast(`Quiz ${job.remake ? 'remade' : 'ready'}: ${quiz.questions.length} questions across all ${quiz.coverage.length} readings.`);
  } else {
    toast(`Quiz for \u201c${job.folderName}\u201d ${builtWord} \u2014 ${quiz.questions.length} questions.`);
  }
  render();
}

function retakeFolderQuiz(quizId) {
  app.folderView.tab = 'quiz';
  app.folderView.quizState = { mode: 'taking', quizId, index: 0, answers: {} };
  render();
}

/** Drop a folder quiz from the folder's quiz file. */
async function removeFolderQuiz(quizId) {
  const view = app.folderView;
  if (!view) return;
  const quizzes = (view.quizzes ?? []).filter((quiz) => quiz.id !== quizId);
  view.quizzes = quizzes;
  if (view.quizState?.quizId === quizId) view.quizState = { mode: 'setup' };
  try {
    await window.api.folders.writeQuizzes(view.id, quizzes);
  } catch (err) {
    toast(`Could not delete the quiz: ${err.message}`, 'error', 8000);
  }
  render();
}

/**
 * Every quiz belonging to every reading in the folder, newest first.
 * Read from each reading's sidecar and cached on the view; the cache is
 * dropped when a reading quiz finishes while the folder is open.
 */
async function loadFolderReadingQuizzes() {
  const view = app.folderView;
  if (!view) return;
  const out = [];
  for (const reading of view.aggregate?.readings ?? []) {
    try {
      const sidecar = await window.api.readSidecar(reading.id);
      for (const quiz of sidecar?.quizzes ?? []) {
        out.push({ readingId: reading.id, readingName: reading.name, quiz });
      }
    } catch {
      // An unreadable sidecar just contributes no quizzes.
    }
  }
  out.sort((a, b) => String(b.quiz.createdAt ?? '').localeCompare(String(a.quiz.createdAt ?? '')));
  if (app.folderView === view) {
    view.readingQuizzes = out;
    render();
  }
}

/**
 * Apply a mutation to one of a folder reading's quizzes in its sidecar.
 * The write is serialized with the other closed-reading writes, then the
 * same mutation is mirrored onto the folder's cached copy so the Quiz
 * tab's answered/best counts stay fresh without a reload. Fires and
 * forgets safely from answer handlers; awaits cleanly when the caller
 * needs the write finished first.
 */
async function writeReadingQuizInline(readingId, quizId, mutate) {
  try {
    await chainSidecarWrite(readingId, async () => {
      const sidecar = await window.api.readSidecar(readingId);
      const quiz = (sidecar.quizzes ?? []).find((item) => item.id === quizId);
      if (!quiz) return;
      mutate(quiz);
      await window.api.writeSidecar(readingId, sidecar);
    });
  } catch (err) {
    console.error('[quiz] could not save quiz progress:', err);
    toast(`Could not save your quiz progress: ${err.message}`, 'error', 6000);
    return;
  }
  const entry = (app.folderView?.readingQuizzes ?? []).find(
    (item) => item.readingId === readingId && item.quiz.id === quizId
  );
  if (entry) mutate(entry.quiz);
}

/** Take (or resume) one of a folder reading's quizzes without leaving the
 * folder view: the shared quiz runner renders in the folder's Quiz tab,
 * pointed at the quiz loaded from the reading's sidecar. Progress and
 * attempts keep going back to that sidecar, so the reading's own Quiz tab
 * sees the same state. */
async function takeReadingQuizInline(readingId, quizId, resume = false) {
  const view = app.folderView;
  if (!view?.aggregate) return;
  // The list loads lazily (and may still be loading when a card is clicked),
  // so make sure the cache is populated before looking the quiz up. A
  // concurrent second load just re-reads the same sidecars.
  if (!view.readingQuizzes) {
    await loadFolderReadingQuizzes();
  }
  const entry = (app.folderView?.readingQuizzes ?? []).find(
    (item) => item.readingId === readingId && item.quiz.id === quizId
  );
  if (!entry) {
    toast('That quiz is no longer in this folder.', 'error', 5000);
    return;
  }
  const progress = resume ? entry.quiz.inProgress : null;
  view.tab = 'quiz';
  view.quizState = {
    mode: 'taking',
    kind: 'reading',
    readingId,
    readingName: entry.readingName,
    quizId,
    index: progress?.index ?? 0,
    answers: { ...(progress?.answers ?? {}) },
  };
  render();
}

/** Popup: what a folder quiz was generated from, per reading. */
function openFolderQuizCoverage(quizId) {
  const quiz = (app.folderView?.quizzes ?? []).find((item) => item.id === quizId);
  if (!quiz) return;
  openQuizCoveragePopup(
    app,
    `${quiz.questions.length} questions`,
    (quiz.coverage ?? []).map((entry) => ({
      readingId: entry.key,
      readingName: entry.label,
      units: entry.units ?? [],
    }))
  );
}

/** Popup: what one of a folder reading's quizzes was generated from. */
function openReadingQuizCoverage(readingId, quizId) {
  const found = (app.folderView?.readingQuizzes ?? []).find((entry) => entry.quiz.id === quizId);
  if (!found) return;
  openQuizCoveragePopup(
    app,
    `${found.quiz.questions.length} questions · from \u201c${found.readingName}\u201d`,
    [
      {
        readingId: found.readingId,
        readingName: found.readingName,
        units: found.quiz.coverage ?? [],
      },
    ]
  );
}

/**
 * Delete one of a reading's quizzes from the folder's Quiz tab. A reading
 * whose sidecar is live in memory goes through the store; a closed
 * reading's sidecar is updated through the serialized write chain.
 */
async function removeReadingQuiz(readingId, quizId) {
  try {
    if (state.doc?.libraryId === readingId) {
      removeQuiz(quizId);
    } else {
      await chainSidecarWrite(readingId, async () => {
        const sidecar = await window.api.readSidecar(readingId);
        sidecar.quizzes = (sidecar.quizzes ?? []).filter((quiz) => quiz.id !== quizId);
        await window.api.writeSidecar(readingId, sidecar);
      });
    }
  } catch (err) {
    toast(`Could not delete the quiz: ${err.message}`, 'error', 8000);
    return;
  }
  const view = app.folderView;
  if (view) {
    view.readingQuizzes = (view.readingQuizzes ?? []).filter((entry) => entry.quiz.id !== quizId);
    render();
  }
}

/**
 * Remake a folder quiz: same per-reading, per-unit coverage as the old quiz,
 * rebuilt against the readings' current notes, with the old questions as
 * the avoid list. The finished quiz swaps the old one out of the folder's
 * quiz file.
 */
async function remakeFolderQuiz(quizId) {
  if (!requireKey()) return;
  const view = app.folderView;
  if (!view?.aggregate) return;
  const quiz = (view.quizzes ?? []).find((item) => item.id === quizId);
  if (!quiz) return;
  const readings = folderQuizReadings();
  const byId = new Map(readings.map((reading) => [reading.id, reading]));
  const specReadings = [];
  for (const entry of quiz.coverage ?? []) {
    const source = byId.get(entry.key);
    if (!source) continue;
    const unitByKey = new Map(source.units.map((unit) => [unit.key, unit]));
    const units = [];
    const allocation = [];
    for (const slot of entry.units ?? []) {
      const unit = unitByKey.get(slot.key);
      if (!unit || unit.notes.length === 0) continue;
      units.push({
        key: slot.key,
        label: slot.label,
        notes: unit.notes.map((note) => ({ id: note.id, text: note.text, note: note.note, kind: note.kind })),
      });
      allocation.push({ key: slot.key, label: slot.label, count: slot.planned });
    }
    if (allocation.length === 0) continue;
    specReadings.push({ id: entry.key, name: entry.label, units, allocation });
  }
  if (specReadings.length === 0) {
    toast('There are no notes left to rebuild this quiz from.', 'error', 5000);
    return;
  }
  const perReading = (reading) => reading.allocation.reduce((sum, slot) => sum + slot.count, 0);
  const spec = {
    folderId: view.id,
    folderName: view.aggregate.folder.name,
    readings: specReadings,
    requested: quiz.requested ?? specReadings.reduce((sum, reading) => sum + perReading(reading), 0),
    planned: specReadings.reduce((sum, reading) => sum + perReading(reading), 0),
    fullCoverage: quiz.fullCoverage,
    avoid: (quiz.questions ?? []).map((question) => question.prompt),
    replacesQuizId: quiz.id,
  };
  let jobId;
  try {
    jobId = await window.api.folderQuiz.start(spec);
  } catch (err) {
    toast(err.message, 'error', 8000);
    return;
  }
  app.folderQuizJobs.set(jobId, {
    folderId: spec.folderId,
    folderName: spec.folderName,
    remake: true,
    replacesQuizId: quiz.id,
    planned: spec.planned,
    questionsDone: 0,
  });
  render();
}

/**
 * Remake one of a folder reading's quizzes from the folder's Quiz tab. The
 * reading itself may be closed; the build is a normal reading-quiz job, and
 * the finished quiz swaps the old one out of that reading's sidecar.
 */
async function remakeReadingQuiz(readingId, quizId) {
  if (!requireKey()) return;
  const view = app.folderView;
  const entry = (view?.readingQuizzes ?? []).find((item) => item.readingId === readingId && item.quiz.id === quizId);
  if (!entry) return;
  const reading = (view.aggregate?.readings ?? []).find((candidate) => candidate.id === readingId);
  if (!reading) return;
  const spec = remakeQuizJobSpec({
    libraryId: readingId,
    docTitle: reading.name,
    units: unitsFromAnnotations(reading.annotations ?? []),
    quiz: entry.quiz,
  });
  if (!spec) {
    toast('There are no notes left to rebuild this quiz from.', 'error', 5000);
    return;
  }
  const jobId = await startQuizJobFromSpec(spec, { remakeOf: quizId });
  if (jobId) render();
}

/** The folder quiz reuses the document quiz's taking/review screens. */
function renderFolderQuizRunner(view) {
  const state_ = view.quizState;
  if (state_.kind === 'reading') return renderReadingQuizInlineRunner(view, state_);

  const quiz = (view.quizzes ?? []).find((item) => item.id === state_.quizId);
  if (!quiz) {
    view.quizState = { mode: 'setup' };
    return el('div', {});
  }

  return renderQuizRunner(quiz, state_, {
    onChoose: (questionId, index) => {
      state_.answers[questionId] = index;
      render();
    },
    onIndex: (index) => {
      state_.index = index;
      render();
    },
    onFinish: async () => {
      const attempt = scoreAttempt(quiz, state_.answers);
      quiz.attempts = [...(quiz.attempts ?? []), attempt];
      await window.api.folders.writeQuizzes(view.id, view.quizzes);
      view.quizState = { mode: 'results', quizId: quiz.id, attempt };
      render();
    },
    onLeave: () => {
      view.quizState = { mode: 'setup' };
      render();
    },
    onRetake: () => retakeFolderQuiz(quiz.id),
    onNew: () => {
      view.quizState = { mode: 'setup' };
      render();
    },
    onShowSource: async (question) => {
      await openReadingFromFolder(question.readingId, (question.sourceIds ?? [])[0]);
    },
  });
}

/**
 * A quiz that belongs to one of the folder's readings, taken inside the
 * folder view: the same taking/review screens as the document quiz,
 * pointed at the quiz loaded from the reading's sidecar. Every answer
 * persists to that sidecar; finishing records the attempt there and
 * clears the saved progress.
 */
function renderReadingQuizInlineRunner(view, state_) {
  const entry = (view.readingQuizzes ?? []).find(
    (item) => item.readingId === state_.readingId && item.quiz.id === state_.quizId
  );
  if (!entry) {
    view.quizState = { mode: 'setup' };
    return el('div', {});
  }
  const { readingId, readingName, quiz } = entry;

  const saveInlineProgress = () => {
    // Fire and forget: writes serialize on the reading's chain (so answers
    // can't reorder), and the folder's cached copy is refreshed as each
    // write lands.
    writeReadingQuizInline(readingId, quiz.id, (stored) => {
      stored.inProgress = {
        index: state_.index ?? 0,
        answers: { ...(state_.answers ?? {}) },
        updatedAt: new Date().toISOString(),
      };
    }).catch(() => {});
  };

  return renderQuizRunner(quiz, state_, {
    onChoose: (questionId, index) => {
      state_.answers[questionId] = index;
      saveInlineProgress();
      render();
    },
    onIndex: (index) => {
      state_.index = index;
      saveInlineProgress();
      render();
    },
    onFinish: async () => {
      const attempt = scoreAttempt(quiz, state_.answers);
      await writeReadingQuizInline(readingId, quiz.id, (stored) => {
        stored.attempts = [...(stored.attempts ?? []), attempt];
        delete stored.inProgress;
      });
      view.quizState = { mode: 'results', kind: 'reading', readingId, readingName, quizId: quiz.id, attempt };
      render();
    },
    onLeave: () => {
      view.quizState = { mode: 'setup' };
      render();
    },
    onRetake: async () => {
      await writeReadingQuizInline(readingId, quiz.id, (stored) => {
        delete stored.inProgress;
      });
      view.quizState = {
        mode: 'taking',
        kind: 'reading',
        readingId,
        readingName,
        quizId: quiz.id,
        index: 0,
        answers: {},
      };
      render();
    },
    onNew: () => {
      view.quizState = { mode: 'setup' };
      render();
    },
    onShowSource: async (question) => {
      // Reading quizzes' questions carry no readingId (folder quizzes do),
      // so the reading is the one this quiz was taken from.
      const sourceId = (question.sourceIds ?? [])[0];
      if (sourceId) {
        try {
          const sidecar = await window.api.readSidecar(readingId);
          const exists = (sidecar.annotations ?? []).some((note) => note.id === sourceId);
          if (!exists) {
            toast('The notes behind this question are no longer in the document.', 'error', 5000);
            return;
          }
        } catch {
          // An unreadable sidecar shouldn't block the attempt; the reader
          // will report if it can't find the note.
        }
      }
      await openReadingFromFolder(readingId, sourceId);
    },
  });
}

function confirmRemove(entry) {
  openModal((close) =>
    el(
      'div',
      {},
      el('h2', { text: `Remove “${entry.name}”?` }),
      el('p', {
        class: 'sub',
        text:
          'This deletes the library copy along with its highlights, notes, flashcards and summaries. ' +
          'Your original file is not affected.',
      }),
      el(
        'div',
        { class: 'modal-actions' },
        el('button', { class: 'btn', text: 'Cancel', onclick: close }),
        el('button', {
          class: 'btn btn-primary',
          text: 'Remove',
          onclick: async () => {
            try {
              app.bgStudy?.cancelForLibrary(entry.id);
              await window.api.removeFromLibrary(entry.id);
              close();
              renderLibrary();
            } catch (err) {
              toast(err.message, 'error', 6000);
            }
          },
        })
      )
    )
  );
}

/** Import a file from anywhere on disk into the library, then open the copy. */
async function open(sourcePath) {
  try {
    const entry = await window.api.importDocument(sourcePath);
    if (entry.alreadyImported) toast(`“${entry.name}” is already in your library — opening it.`);
    else if (entry.migratedAnnotations) toast('Copied into the library along with its existing annotations.');
    await openEntry(entry.id);
  } catch (err) {
    toast(err.message, 'error', 8000);
  }
}

/**
 * Import files from the front page's dropzone or file picker. A single file
 * behaves as before (it opens); several are all imported and the library
 * screen stays up with a summary, so a whole stack of documents can be
 * dropped at once.
 */
async function importFromLibrary(sourcePaths) {
  const paths = [...new Set((sourcePaths ?? []).filter(Boolean))];
  if (paths.length === 0) return;
  if (paths.length === 1) return open(paths[0]);
  const failed = [];
  let added = 0;
  let alreadyImported = 0;
  for (const sourcePath of paths) {
    try {
      const entry = await window.api.importDocument(sourcePath);
      if (entry.alreadyImported) alreadyImported += 1;
      else added += 1;
    } catch (err) {
      failed.push({ path: sourcePath, error: err?.message ?? String(err) });
    }
  }
  await renderLibrary();
  const { text, kind, ms } = summarizeLibraryAdd({ added, alreadyImported, failed });
  toast(text, kind, ms);
}

function wireChrome() {
  dom.btnOpen.addEventListener('click', async () => {
    const picked = await window.api.openDocumentsDialog();
    if (picked && picked.length > 0) importFromLibrary(picked);
  });

  dom.btnHome.addEventListener('click', async () => {
    const cameFromFolder = app.folderView.id;
    app.autoStudy?.reset();
    await persistNow();
    app.viewer?.destroy();
    app.highlighter?.destroy();
    app.viewer = null;
    app.highlighter = null;
    app.activeConversationKey = null;
    closeDocument();
    dom.reader.hidden = true;
    if (cameFromFolder) {
      dom.folder.hidden = false;
      refreshFolder();
    } else {
      dom.library.hidden = false;
    }
    dom.btnHome.hidden = true;
    toggleNotes(false);
    dom.btnNotes.hidden = true;
    dom.btnExport.hidden = true;
    dom.zoomControls.hidden = true;
    dom.status.hidden = true;
    dom.docName.textContent = '';
    dom.docBadge.hidden = true;
    renderLibrary();
  });

  dom.btnNewFolder.addEventListener('click', () => {
    openFolderNamePrompt({
      title: 'New folder',
      onSave: async (name) => {
        const folder = await window.api.folders.create(name);
        await renderFolders();
        openFolder(folder.id);
      },
    });
  });

  dom.btnSettings.addEventListener('click', () => {
    openSettings(app.settings, (next) => {
      app.settings = next;
      state.settings = next;
      renderSwatches();
      render();
    });
  });

  dom.btnNotes.addEventListener('click', () => toggleNotes());

  dom.btnExport.addEventListener('click', exportAnki);

  dom.zoomIn.addEventListener('click', () => changeZoom(0.15));
  dom.zoomOut.addEventListener('click', () => changeZoom(-0.15));

  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => {
      state.tab = tab.dataset.tab;
      render();
    });
  }
}

function wireDragAndDrop() {
  const prevent = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    document.addEventListener(name, prevent);
  }
  dom.dropzone.addEventListener('dragenter', () => dom.dropzone.classList.add('is-over'));
  dom.dropzone.addEventListener('dragleave', () => dom.dropzone.classList.remove('is-over'));
  document.addEventListener('drop', (event) => {
    dom.dropzone.classList.remove('is-over');
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    importFromLibrary(files.map((file) => window.api.getPathForFile(file)));
  });

  // Dropping files onto the folder screen attaches them to the open folder
  // instead of opening them. Capture phase: the document-level drop handler
  // above imports-and-opens, so this must run first and stop it.
  const folderOpen = () => Boolean(app.folderView?.id) && !dom.folder.hidden;
  for (const name of ['dragenter', 'dragover']) {
    dom.folder.addEventListener(
      name,
      (event) => {
        if (!folderOpen()) return;
        event.preventDefault();
        event.stopPropagation();
        dom.folder.classList.add('is-over');
      },
      true
    );
  }
  dom.folder.addEventListener(
    'dragleave',
    () => dom.folder.classList.remove('is-over'),
    true
  );
  dom.folder.addEventListener(
    'drop',
    (event) => {
      dom.folder.classList.remove('is-over');
      if (!folderOpen()) return;
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      addFilesToFolder(files.map((file) => window.api.getPathForFile(file)).filter(Boolean));
    },
    true
  );
}

function wireShortcuts() {
  document.addEventListener('keydown', (event) => {
    const meta = event.metaKey || event.ctrlKey;
    if (meta && event.key === ',') {
      event.preventDefault();
      dom.btnSettings.click();
    } else if (meta && event.key === 'o') {
      event.preventDefault();
      dom.btnOpen.click();
    } else if (meta && event.shiftKey && event.key.toLowerCase() === 'n' && state.sidecar) {
      event.preventDefault();
      toggleNotes();
    } else if (meta && event.key === 'n' && state.sidecar) {
      event.preventDefault();
      newCard();
    } else if (meta && (event.key === '=' || event.key === '+')) {
      event.preventDefault();
      changeZoom(0.15);
    } else if (meta && event.key === '-') {
      event.preventDefault();
      changeZoom(-0.15);
    } else if (event.key === 'Escape') {
      hideToolbar();
    } else if (!meta && app.pendingSelection && /^[1-9]$/.test(event.key)) {
      const index = Number(event.key) - 1;
      const type = HIGHLIGHT_TYPES[index];
      if (type) {
        event.preventDefault();
        commitHighlight(type.label);
      } else if (index === HIGHLIGHT_TYPES.length) {
        // The one at the end of the row: name it yourself.
        event.preventDefault();
        openCustomTypePicker(dom.swatches.querySelector('.swatch.is-custom') ?? dom.toolbar);
      }
    }
  });
}

/* ------------------------------------------------------------------ */
/* opening a document                                                  */
/* ------------------------------------------------------------------ */

async function openEntry(libraryId) {
  // A background job for this document keeps running: it shares the model
  // lane with the reader, the page being read is studied first by the
  // foreground, and its results merge into the open document as they land.
  dom.library.hidden = true;
  dom.reader.hidden = false;
  dom.loading.hidden = false;
  dom.loadingText.textContent = 'Opening…';
  dom.scroll.replaceChildren();

  app.viewer?.destroy();
  app.highlighter?.destroy();
  app.viewer = null;
  app.highlighter = null;
  app.sections = [];
  app.baseSections = [];
  app.activeConversationKey = null;
  app.quizView = quizViewWith({ mode: 'setup', requested: null, answers: {} });
  app.cardSearch = '';
  app.terms = [];
  app.folderCards = [];
  closeHighlightMenu();
  hideTermTip();

  try {
    const { doc, contentChanged } = await openDocument(libraryId);

    dom.docName.textContent = doc.name;
    dom.docBadge.textContent = doc.docType;
    dom.docBadge.hidden = false;
    dom.btnHome.hidden = false;
    dom.btnNotes.hidden = false;
    dom.btnExport.hidden = false;
    dom.zoomControls.hidden = false;

    app.viewer =
      doc.docType === 'pdf'
        ? await mountPdf(dom.scroll, doc, {
            onPageReady: (scope) => {
              app.highlighter?.invalidate(scope);
              // The page being read jumps the queue; the rest is swept below.
              app.autoStudy?.enqueue(pdfUnit(scope), { front: true });
            },
            onStatus: showViewerStatus,
            onRetryStudy: retryPageStudy,
            studyInfo: pageStudyInfo,
          })
        : mountHtml(dom.scroll, doc);
    app.autoStudy?.reset();

    app.highlighter = createHighlighter(app.viewer, {
      onSelect: onHighlightClick,
      onTermHover: onTermHover,
      onTermClick: onTermClick,
      onHighlightHover: onHighlightHover,
      terms: () => app.terms,
    });
    app.highlighter.observe(dom.scroll);
    app.highlighter.bind(dom.scroll);
    rebuildTerms();
    loadFolderCards(libraryId).catch(console.error);

    updateZoomLabel();
    dom.loading.hidden = true;

    // First paint happens after layout settles so rectangles are accurate.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        app.highlighter?.paintAll();
        refreshStudyChrome();
      });
    });

    if (contentChanged) {
      toast(
        'This file changed since you last annotated it. Highlights were re-anchored by text match.',
        'info',
        7000
      );
    }

    render();

    app.viewer
      .getSections()
      .then((sections) => {
        // Keep the raw derived sections so the section editor can diff the
        // user's edits; app.sections is the edit-resolved list the UI uses.
        app.baseSections = sections;
        app.sections = applyCustomSections(sections, state.sidecar?.document);
        // The outline may resolve after the reader moved to another reading;
        // only cache it when this document is still the open one.
        if (state.doc?.libraryId === doc.libraryId) cacheOutline(sections);
        if (state.tab === 'summary') render();
        // HTML/DOCX have no pages, so study section by section from the top.
        if (doc.docType !== 'pdf') app.autoStudy?.enqueueAll(htmlUnits(sections));
      })
      .catch(console.error);

    if (app.settings.autoOverview && !state.sidecar.summary.overview && app.settings.hasApiKey) {
      generateOverview().catch(console.error);
    }

    // Sweep the whole document rather than only what gets scrolled past, so
    // no page is left unstudied just because it went by quickly. Pages a live
    // background job still owns are skipped — the job is studying them, and
    // the page being read jumps the queue below regardless.
    if (doc.docType === 'pdf' && app.settings.autoStudy && app.settings.hasApiKey) {
      app.autoStudy?.enqueueAll(sweepUnits());
    }
  } catch (err) {
    dom.loading.hidden = true;
    toast(err.message, 'error', 8000);
    dom.btnHome.click();
  }
}

/* ---------------- auto-study units ---------------- */

function pdfUnit(scope) {
  const page = Number(String(scope).split(':')[1]);
  return {
    key: scope,
    scope,
    label: `p. ${page}`,
    getText: () => app.viewer.scopeText(scope),
  };
}

function htmlUnits(sections) {
  return sections.map((section) => ({
    key: `section:${section.id}`,
    scope: 'body',
    label: section.title,
    window: { start: section.start, end: section.end },
    getText: () => app.viewer.scopeText('body'),
  }));
}

/** What the per-page chrome shows: counts, failure, or in-flight state. */
function pageStudyInfo(scope) {
  const entry = getStudyEntry(scope);
  const busy = app.autoStudy?.currentKey?.() === scope;
  const queued = !busy && Boolean(app.autoStudy?.isQueued?.(scope));
  return {
    studied: Boolean(entry) && !entry.error,
    error: entry?.error ?? null,
    vocab: entry?.vocab ?? 0,
    busy,
    queued,
  };
}

function refreshStudyChrome() {
  app.viewer?.refreshStudyChrome?.();
}

/**
 * Discard what auto-study put on one page and study it again. Only items
 * tagged `auto` are removed — your own highlights and cards on that page stay.
 */
async function retryPageStudy(scope) {
  if (!requireKey()) return;
  if (app.autoStudy?.currentKey?.() === scope) return;

  const removed = clearAutoStudyForScope(scope);
  forgetStudied(scope);
  app.highlighter?.paintScope(scope);

  if (removed.annotations || removed.flashcards) {
    toast(
      `Cleared ${removed.annotations} highlight${removed.annotations === 1 ? '' : 's'} and ` +
        `${removed.flashcards} card${removed.flashcards === 1 ? '' : 's'} from ${app.viewer.labelFor(scope)}.`
    );
  }

  app.autoStudy.enqueue(pdfUnit(scope), { front: true, force: true });
  refreshStudyChrome();
  render();
}

/**
 * Pages a live background job still owns, as a set of page numbers — or null
 * when no job is running for the open document. The foreground skips them
 * (the job's results merge in as they land) instead of studying everything
 * twice. The page being read is still studied on demand through onPageReady.
 */
function backgroundOwnedPages() {
  const job = state.doc && app.bgStudy?.liveJobFor(state.doc.libraryId);
  return job ? new Set(remainingPages(job)) : null;
}

function excludeBackgroundOwned(scopes, owned = backgroundOwnedPages()) {
  if (!owned) return scopes;
  return scopes.filter((scope) => {
    const page = Number(String(scope).split(':')[1]);
    return !owned.has(page);
  });
}

/**
 * Every page worth studying, in reading order, capped so a long book doesn't
 * queue hundreds of requests. Already-studied pages are skipped by the queue.
 */
function sweepUnits() {
  const cap = Math.max(1, Number(app.settings.autoStudyMaxPages) || 60);
  const scopes = app.viewer.listScopes();
  const pending = excludeBackgroundOwned(scopes.filter((scope) => !isStudied(scope)));
  if (pending.length > cap) {
    toast(
      `Auto-study is capped at ${cap} pages per document (${pending.length} are unstudied). ` +
        'Raise the cap in Settings, or use Study document again later.',
      'info',
      7000
    );
  }
  return pending.slice(0, cap).map(pdfUnit);
}

function allUnits() {
  if (!app.viewer) return [];
  if (app.viewer.type === 'pdf') return app.viewer.listScopes().map(pdfUnit);
  return htmlUnits(app.sections ?? []);
}

/** Study every unit that hasn't been studied yet, without waiting for scrolling. */
/**
 * "Study the rest" / "Study document": queue the unstudied remainder.
 *
 * PDFs go as a background job — it runs on its own (progress on the library
 * row, resumable across launches, results merging live into the reader) and
 * needs only the API key, not the auto-study-while-reading toggle. HTML/DOCX
 * can't background-study, so the rest goes through the foreground queue
 * instead — but as an explicit action it skips the toggle gate too.
 */
async function studyDocument() {
  if (!requireKey()) return;
  const doc = state.doc;
  if (!doc || !app.viewer) return;
  if (doc.docType === 'pdf') {
    const pages = app.viewer
      .listScopes()
      .map((scope) => Number(String(scope).split(':')[1]))
      .filter((page) => Number.isInteger(page) && !isStudied(`page:${page}`));
    if (pages.length === 0) {
      toast('Every page of this document has already been studied.');
      return;
    }
    if (app.bgStudy?.liveJobFor(doc.libraryId)) {
      toast(
        `Background study is already running for “${doc.name}” — its results land here as they finish.`,
        'info',
        5000
      );
      return;
    }
    try {
      await app.bgStudy.addJob({
        libraryId: doc.libraryId,
        name: doc.name,
        from: Math.min(...pages),
        to: Math.max(...pages),
      });
    } catch (err) {
      toast(err.message, 'error', 5000);
    }
    return;
  }
  app.autoStudy.enqueueAll(allUnits(), { manual: true });
  if (app.autoStudy.pending() === 0) toast('Every section of this document has already been studied.');
}

/** Re-queue the pages that failed, after the user has had a chance to switch models. */
function retryFailedStudy() {
  if (!requireKey()) return;
  const failures = studyFailures();
  if (failures.length === 0) return;
  clearStudyFailures();
  const units = failures.map((failure) =>
    app.viewer.type === 'pdf'
      ? pdfUnit(failure.key)
      : (app.sections ?? [])
          .map((section) => htmlUnits([section])[0])
          .find((unit) => unit.key === failure.key)
  );
  app.autoStudy.enqueueAll(units.filter(Boolean));
  render();
}

/** Continue with pages left over when the last run stopped. */
function resumeStudy() {
  if (!requireKey()) return;
  const count = app.autoStudy?.resume() ?? 0;
  if (count === 0) toast('Nothing left over to resume.');
  render();
}

/** Stop auto-study after the page in flight. */
function stopStudy() {
  app.autoStudy?.stop();
  toast('Auto-study stopped. Pages already studied are kept.');
  render();
}

/** Re-run the study pass on everything (existing highlights and cards are kept and deduped against). */
function studyAgain() {
  if (!requireKey()) return;
  app.autoStudy.forceAll(allUnits());
}

/** Progress pill for background work on the document (OCR of scanned pages). */
function showViewerStatus(status) {
  if (!status) {
    dom.status.hidden = true;
    return;
  }
  // Any status change can affect the per-page chrome (busy / queued / counts).
  refreshStudyChrome();
  if (status.kind === 'chrome') return;
  if (status.kind === 'scanned') {
    toast('This PDF is a scan with no text layer — recognizing the text so you can highlight it.', 'info', 6000);
    return;
  }
  if (status.kind === 'ocr') {
    dom.status.textContent =
      status.pending > 1
        ? `Recognizing text · page ${status.page} (${status.pending} queued)`
        : `Recognizing text · page ${status.page} of ${status.total}`;
    dom.status.hidden = false;
  } else if (status.kind === 'ocr-done' && status.pending <= 0) {
    dom.status.hidden = true;
  } else if (status.kind === 'study') {
    dom.status.textContent =
      status.pending > 0
        ? `Studying ${status.label} (${status.pending} more queued)`
        : `Studying ${status.label}`;
    dom.status.hidden = false;
  } else if (status.kind === 'summary') {
    dom.status.textContent = `Summarizing ${status.label} (${status.step} of ${status.total})`;
    dom.status.hidden = false;
  } else if (status.kind === 'summary-synthesis') {
    dom.status.textContent = `Writing the overview from ${status.total} excerpts`;
    dom.status.hidden = false;
  } else if (status.kind === 'study-done') {
    dom.status.hidden = true;
    // Every page label is derived from the ledger, so refresh them together
    // with the run's own summary — otherwise a page can be left saying
    // "Studying…" or "queued" after the run that owned it has ended.
    refreshStudyChrome();
    const { totals, failed, stoppedBy, cancelled, deferred } = status;
    if (deferred > 0 && !cancelled) {
      toast(`${deferred} page${deferred === 1 ? '' : 's'} are still waiting — use “Resume” in Highlights.`, 'info', 6000);
    }
    if (stoppedBy) {
      toast(stoppedBy, 'error', 9000);
    }
    if (cancelled) {
      /* the stop toast already said so */
    } else if (totals.units > 0) {
      toast(
        `Studied ${totals.units} ${app.viewer?.type === 'pdf' ? 'page' : 'section'}${totals.units === 1 ? '' : 's'}: ` +
          `${totals.vocab} vocabulary card${totals.vocab === 1 ? '' : 's'}` +
          (totals.duplicates ? ` · ${totals.duplicates} already covered` : '') +
          (failed ? ` · ${failed} failed` : ''),
        'info',
        6000
      );
    } else if (failed) {
      const unit = app.viewer?.type === 'pdf' ? 'page' : 'section';
      toast(`Auto-study failed on ${failed} ${unit}${failed === 1 ? '' : 's'} — see the console for details.`, 'error', 6000);
    }
  }
}

function changeZoom(delta) {
  if (!app.viewer) return;
  app.viewer.setZoom(app.viewer.getZoom() + delta).then(() => {
    updateZoomLabel();
    app.highlighter?.repaint();
  });
}

function updateZoomLabel() {
  if (!app.viewer) return;
  dom.zoomLevel.textContent = `${Math.round(app.viewer.getZoom() * 100)}%`;
}

/* ------------------------------------------------------------------ */
/* selection                                                           */
/* ------------------------------------------------------------------ */

function wireSelection() {
  dom.scroll.addEventListener('mouseup', () => setTimeout(captureSelection, 0));
  dom.scroll.addEventListener('keyup', () => setTimeout(captureSelection, 0));
  dom.scroll.addEventListener('scroll', hideToolbar, { passive: true });
  dom.scroll.addEventListener('scroll', () => noteSheetFollowScroll(app), { passive: true });
  dom.scroll.addEventListener(
    'scroll',
    () => {
      closeHighlightMenu();
      hideTermTip();
    },
    { passive: true }
  );
  document.addEventListener('mousedown', (event) => {
    if (!dom.toolbar.contains(event.target)) hideToolbar();
  });
}

function captureSelection() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    hideToolbar();
    return;
  }

  const range = selection.getRangeAt(0);
  if (!dom.scroll.contains(range.commonAncestorContainer)) {
    hideToolbar();
    return;
  }

  const scope = app.viewer?.scopeForNode(range.startContainer);
  if (!scope) {
    hideToolbar();
    return;
  }

  const index = app.viewer.scopeIndex(scope);
  if (!index) {
    hideToolbar();
    return;
  }

  const selector = describeRange(index, range);
  if (!selector.exact.trim()) {
    hideToolbar();
    return;
  }

  app.pendingSelection = { scope, selector };
  showToolbar(range);
}

function showToolbar(range) {
  // Note does one of two things, and says which: with the sheet open it pulls
  // the passage in as a quote, with the sheet closed it annotates the passage
  // in the margin the way it always has.
  dom.btnNote.textContent = state.notesOpen ? 'To notes' : 'Note';
  dom.btnNote.title = state.notesOpen
    ? 'Quote this passage into your notes'
    : 'Highlight this passage and write a note on it';

  const rect = range.getBoundingClientRect();
  dom.toolbar.hidden = false;
  const width = dom.toolbar.offsetWidth;
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - width / 2),
    window.innerWidth - width - 8
  );
  const top = rect.top - dom.toolbar.offsetHeight - 8;
  dom.toolbar.style.left = `${left}px`;
  dom.toolbar.style.top = `${top < 8 ? rect.bottom + 8 : top}px`;
}

function hideToolbar() {
  dom.toolbar.hidden = true;
  app.pendingSelection = null;
}

function clearSelection() {
  window.getSelection()?.removeAllRanges();
  hideToolbar();
}

/**
 * Make a highlight of `type`. The type decides the color and rides along as
 * the highlight's one tag, so what it is and what it looks like can never
 * drift apart.
 */
function commitHighlight(type = DEFAULT_TYPE, extra = {}) {
  const pending = app.pendingSelection;
  if (!pending) return null;
  const annotation = addAnnotation({
    scope: pending.scope,
    selector: pending.selector,
    color: colorForType(type) ?? colorForType(DEFAULT_TYPE),
    tags: type ? [type] : [],
    pageLabel: app.viewer.labelFor(pending.scope),
    ...extra,
  });
  clearSelection();
  app.highlighter?.paintScope(annotation.scope);
  return annotation;
}

dom.toolbar?.addEventListener('click', async (event) => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (!action) return;

  if (action === 'note' && state.notesOpen) {
    // The sheet is open: the passage belongs in it, and nothing is painted on
    // the document — a quote in the sheet is a note, not a highlight.
    insertSelectionAsQuote(app);
    hideToolbar();
  } else if (action === 'note') {
    const annotation = commitHighlight(DEFAULT_TYPE);
    if (annotation) {
      state.activeAnnotationId = annotation.id;
      state.tab = 'highlights';
      render();
      setTimeout(() => {
        document.querySelector('.anno.is-active .anno-note')?.click();
      }, 60);
    }
  } else if (action === 'card') {
    const annotation = commitHighlight(DEFAULT_TYPE);
    if (annotation) await createCardFromAnnotation(annotation.id);
  } else if (action === 'explain') {
    const annotation = commitHighlight(DEFAULT_TYPE);
    if (annotation) await askAbout(annotation.id);
  }
});

/* ------------------------------------------------------------------ */
/* ask selection: notecards from AI output                             */
/* ------------------------------------------------------------------ */

/**
 * AI answers are selectable (see the .msg.assistant exemption in styles.css);
 * a selection inside one raises a small toolbar offering "Create notecard".
 * Mirrors the reader's captureSelection guards: collapsed selections, chrome,
 * and anything outside an assistant bubble dismiss it.
 */
function wireAskSelection() {
  document.addEventListener('mouseup', () => setTimeout(captureAskSelection, 0));
  document.addEventListener('mousedown', (event) => {
    if (!dom.askToolbar.contains(event.target)) hideAskToolbar();
  });
  dom.panels.ask.addEventListener('scroll', hideAskToolbar, { passive: true });
}

function captureAskSelection() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    hideAskToolbar();
    return;
  }

  const range = selection.getRangeAt(0);
  const anchor = range.commonAncestorContainer;
  const bubble =
    anchor instanceof Element
      ? anchor.closest('.msg.assistant')
      : anchor.parentElement?.closest('.msg.assistant');
  const text = selection.toString().trim();
  if (!bubble || !text) {
    hideAskToolbar();
    return;
  }

  app.pendingAskSelection = { text, context: bubble.textContent.trim() };
  showAskToolbar(range);
}

function showAskToolbar(range) {
  const rect = range.getBoundingClientRect();
  dom.askToolbar.hidden = false;
  const width = dom.askToolbar.offsetWidth;
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - width / 2),
    window.innerWidth - width - 8
  );
  const top = rect.top - dom.askToolbar.offsetHeight - 8;
  dom.askToolbar.style.left = `${left}px`;
  dom.askToolbar.style.top = `${top < 8 ? rect.bottom + 8 : top}px`;
}

function hideAskToolbar() {
  dom.askToolbar.hidden = true;
  app.pendingAskSelection = null;
}

dom.askToolbar?.addEventListener('click', async (event) => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action !== 'card') return;
  const pending = app.pendingAskSelection;
  hideAskToolbar();
  window.getSelection()?.removeAllRanges();
  if (pending) await createCardFromAskSelection(pending.text, pending.context);
});

/**
 * Make a notecard from text selected in an Ask answer. The selection is the
 * front; the back is drafted by the model from the answer it came from — the
 * same define flow createCardFromAnnotation uses for reading highlights.
 */
async function createCardFromAskSelection(text, context) {
  if (!state.sidecar) return;
  const front = String(text ?? '').trim();
  if (!front) return;

  const existing = createDuplicateIndex(
    (state.sidecar?.flashcards ?? []).map((card) => ({
      ...card,
      kind: card.tags?.includes('vocab') ? 'term' : 'card',
    }))
  ).find({ front, back: '' }, { kinds: ['term', 'card'] });
  if (existing?.reason === 'same-term') {
    focusCard(existing.card.id);
    toast(`You already have a card for “${truncate(existing.card.front, 40)}”.`);
    return;
  }

  const card = addFlashcard({ front, back: '', annotationId: null, source: 'Ask answer', tags: [] });

  state.tab = 'cards';
  render();
  toast('Card created — drafting the back…');

  if (app.settings.hasApiKey) {
    try {
      const result = await window.api.ai.define({
        term: front,
        context: truncate(context, 8000),
        docTitle: state.doc.name,
      });
      // applyDraftedBack persists and re-emits; a back the user typed while
      // the draft was in flight wins instead.
      if (result?.text && !applyDraftedBack(card.id, result.text)) render();
    } catch (err) {
      toast(err.message, 'error', 7000);
    }
  }
}

/* ------------------------------------------------------------------ */
/* actions                                                             */
/* ------------------------------------------------------------------ */

async function focusAnnotation(id) {
  state.activeAnnotationId = id;
  state.tab = 'highlights';
  render();
  await app.highlighter?.scrollToAnnotation(id);
  app.highlighter?.repaint();
}

/** Switch to the Flashcards tab and bring one card into view. */
function focusCard(cardId) {
  app.cardSearch = '';
  state.tab = 'cards';
  render();
  const node = dom.panels.cards.querySelector(`.card-item[data-id="${cardId}"]`);
  if (!node) return;
  node.scrollIntoView({ block: 'center', behavior: 'smooth' });
  node.classList.add('is-flash');
  setTimeout(() => node.classList.remove('is-flash'), 1400);
}

/* ---------------- highlight menu ---------------- */

function onHighlightClick(id, at) {
  const annotation = getAnnotation(id);
  if (!annotation) return;
  hideTermTip();

  const card = (state.sidecar?.flashcards ?? []).find((item) => item.annotationId === id) ?? null;
  openHighlightMenu(annotation, at, {
    types: [
      ...HIGHLIGHT_TYPES.map((type) => type.label),
      ...customTypesUsed(state.sidecar?.annotations ?? []),
    ].filter((label, index, all) => all.indexOf(label) === index),
    current: typeOf(annotation),
    card,
    onType: (type) => {
      // The type is the color, so changing one changes the other.
      updateAnnotation(id, typePatch(annotation.tags, type));
      app.highlighter?.repaint();
    },
    onCard: () => createCardFromAnnotation(id),
    onOpenCard: (linked) => focusCard(linked.id),
    onNote: async () => {
      await focusAnnotation(id);
      if (!annotation.note?.trim()) {
        setTimeout(() => document.querySelector('.anno.is-active .anno-note')?.click(), 60);
      }
    },
    onDelete: () => {
      removeAnnotation(id);
      toast(card ? 'Highlight removed. Its flashcard was kept.' : 'Highlight removed.');
    },
  });
}

/* ---------------- known terms ---------------- */

function rebuildTerms() {
  if (!state.doc) {
    app.terms = [];
    return;
  }
  app.terms = buildTermIndex({
    local: state.sidecar?.flashcards ?? [],
    localReading: { id: state.doc.libraryId, name: state.doc.name },
    folderReadings: app.folderCards,
  });
}

/** Cards from every reading that shares a folder with this one. */
async function loadFolderCards(libraryId) {
  const folders = await window.api.folders.forReading(libraryId);
  const seen = new Map();
  for (const folder of folders) {
    const aggregate = await window.api.folders.aggregate(folder.id);
    for (const reading of aggregate.readings) {
      if (reading.id === libraryId || seen.has(reading.id)) continue;
      seen.set(reading.id, { id: reading.id, name: reading.name, flashcards: reading.flashcards ?? [] });
    }
  }
  if (state.doc?.libraryId !== libraryId) return; // the user moved on meanwhile
  app.folderCards = [...seen.values()];
  rebuildTerms();
  app.highlighter?.repaint();
}

function onTermHover(occurrence, node) {
  if (occurrence) showTermTip(occurrence, node);
  else hideTermTip();
}

/**
 * Several highlights can cover one word — a vocabulary highlight, the
 * reader's own mark, a study highlight. The vocabulary definition takes
 * prominence: term markers first, then a newly defined word, then the
 * reader's own highlights, then auto/background-study marks last.
 */
function onHighlightHover(highlights, node) {
  if (!highlights?.length) {
    hideTermTip();
    return;
  }
  const cards = state.sidecar?.flashcards ?? [];
  const terms = app.terms ?? [];
  const pairs = highlights
    .map((hit) => ({ hit, annotation: getAnnotation(hit.id) }))
    .filter((pair) => pair.annotation);
  if (pairs.length === 0) {
    hideTermTip();
    return;
  }
  const winner = pickHoverWinner(
    pairs.map((pair) => pair.annotation),
    cards,
    terms
  );
  const anchor = pairs.find((pair) => pair.annotation === winner)?.hit.node ?? node;
  const term = winner ? highlightTerm(winner, cards, terms) : null;
  if (term) showTermTip({ term }, anchor);
  else hideTermTip();
}

function onTermClick(occurrence) {
  hideTermTip();
  if (occurrence.term.local) focusCard(occurrence.term.cardId);
  else toast(`“${occurrence.term.front}” has a card in ${occurrence.term.readingName}.`);
}

function refreshHighlights() {
  app.highlighter?.repaint();
  render();
}

async function createCardFromAnnotation(annotationId) {
  const annotation = getAnnotation(annotationId);
  if (!annotation) return;

  const front = annotation.selector.exact.trim();

  // Making a second "Super PACs" card when "Super PAC" is already in the deck
  // helps nobody; open the one you have instead.
  const existing = createDuplicateIndex(
    (state.sidecar?.flashcards ?? []).map((card) => ({
      ...card,
      kind: card.tags?.includes('vocab') ? 'term' : 'card',
    }))
  ).find({ front, back: annotation.note ?? '' }, { kinds: ['term', 'card'] });
  if (existing?.reason === 'same-term') {
    focusCard(existing.card.id);
    toast(`You already have a card for “${truncate(existing.card.front, 40)}”.`);
    return;
  }

  const card = addFlashcard({
    front,
    back: '',
    annotationId,
    source: annotation.pageLabel ?? '',
    tags: [],
  });

  state.tab = 'cards';
  render();
  toast('Card created — write the back, or use “Draft back”.');

  if (app.settings.hasApiKey) {
    const text = await draftCardBack(card);
    // applyDraftedBack persists and re-emits, so the term index (and the
    // word's hover tooltip) picks up the definition; a back the user typed
    // while the draft was in flight wins instead.
    if (text && !applyDraftedBack(card.id, text)) render();
  }
}

/** A blank card, unattached to any highlight; the cursor lands in the front. */
function newCard() {
  if (!state.sidecar) return;
  const card = addFlashcard({ front: '', back: '', annotationId: null, source: '', tags: [] });
  state.tab = 'cards';
  render();
  requestAnimationFrame(() => {
    const node = dom.panels.cards.querySelector(`.card-item[data-id="${card.id}"]`);
    node?.scrollIntoView({ block: 'center' });
    node?.querySelector('.card-text')?.focus();
  });
}

/* ---------------- card triage ("tinder" review) ---------------- */

/**
 * Walk every card in the open reading, newest first: keep the ones worth
 * studying, discard the rest. Discarding removes the card and its linked
 * highlight — the reading keeps everything the review never touched.
 */
function startCardReview() {
  if (!state.sidecar) return;
  const ids = reviewQueue(state.sidecar.flashcards);
  if (ids.length === 0) {
    toast('No cards to review yet.');
    return;
  }
  app.cardReview = { ids, index: 0, kept: 0, discarded: 0, flipped: false };
  state.tab = 'cards';
  app.cardSearch = '';
  render();
}

function exitCardReview() {
  app.cardReview = null;
  render();
}

/** Apply one triage decision, then show the next card. */
function reviewDecide(keep) {
  const review = app.cardReview;
  if (!review || !state.sidecar) return;
  const id = review.ids[review.index];
  const card = state.sidecar.flashcards.find((item) => item.id === id);
  if (card) {
    if (keep) {
      review.kept += 1;
    } else {
      // The highlight goes with the card: a discarded card's passage was
      // judged not worth studying either.
      if (card.annotationId) removeAnnotation(card.annotationId);
      removeFlashcard(id);
      review.discarded += 1;
    }
  }
  review.index += 1;
  review.flipped = false;
  render();
}

async function draftCardBack(card) {
  if (!requireKey()) return null;
  try {
    const annotation = card.annotationId ? getAnnotation(card.annotationId) : null;
    const context = annotation ? await contextAround(annotation) : await app.viewer.getFullText();
    const result = await window.api.ai.define({
      term: card.front,
      context: truncate(context, 8000),
      docTitle: state.doc.name,
    });
    return result.text;
  } catch (err) {
    toast(err.message, 'error', 7000);
    return null;
  }
}

/** A window of text around an annotation, for grounding AI answers. */
async function contextAround(annotation, radius = 1800) {
  const text = await app.viewer.scopeText(annotation.scope);
  const start = Math.max(0, (annotation.selector.start ?? 0) - radius);
  const end = Math.min(text.length, (annotation.selector.end ?? 0) + radius);
  return text.slice(start, end);
}

async function askAbout(annotationId) {
  const annotation = getAnnotation(annotationId);
  if (!annotation) return;
  const key = `annotation:${annotationId}`;
  app.activeConversationKey = key;
  state.tab = 'ask';

  if (!getConversation(key)) {
    upsertConversation(key, {
      annotationId,
      passage: annotation.selector.exact,
      messages: [],
    });
  }
  render();

  const conversation = getConversation(key);
  if (conversation.messages.length === 0) {
    await ask(null, conversation);
  }
}

async function ask(question, conversation) {
  if (!requireKey()) return;
  // A new question stops a still-streaming answer first; its partial text
  // stays in the thread as the answer, exactly as if Stop had been hit.
  if (app.pending.chat) await app.stopAsk();

  let target = conversation;
  if (!target) {
    const key = `document:${uid('q')}`;
    target = upsertConversation(key, { passage: '', messages: [] });
    app.activeConversationKey = key;
  }

  const priorMessages = [...target.messages];
  if (question) {
    priorMessages.push({ role: 'user', content: question });
    upsertConversation(target.key, { messages: priorMessages });
  }

  app.pending.chat = true;
  app.pending.chatText = '';
  app.pending.askStreamId = null;
  app.pending.askConversationKey = target.key;
  app.pending.askPriorMessages = priorMessages;
  state.tab = 'ask';
  render();

  try {
    const passage = target.passage ? await passageContext(target) : await askDocumentContext();
    // The conversation may be gone (or the stream stopped) by now.
    if (!getConversation(target.key) || !app.pending.chat) return;

    const id = await window.api.ai.explainStream({
      docTitle: state.doc.name,
      passage,
      question,
      history: priorMessages,
      sourceLabel: askSourceLabel(target),
    });
    if (!app.pending.chat) {
      // Stopped while the stream was starting; the id matches nothing now.
      window.api.ai.explainCancel(id).catch(() => {});
      return;
    }
    app.pending.askStreamId = id;
    app.pending.askVia = 'document';
  } catch (err) {
    finishAskStream({ text: '', error: err?.message ?? String(err) });
  }
}

    upsertConversation(target.key, {
      messages: [
        ...priorMessages,
        { role: 'assistant', content: result.text, via: result.via ?? 'document' },
      ],
    });
  }
  if (error && !cancelled) toast(error, 'error', 8000);
  render();
}

/**
 * Paint the in-flight answer without a full render: rebuilding the whole Ask
 * panel per token would drop composer focus and scroll position. Token paints
 * are coalesced to one per animation frame (streamPainter) with the latest
 * text, and paragraphs settle one by one via paintStreamBubble
 * (src/ui/streamrender.js) — each completed paragraph fades in once while
 * the in-progress tail keeps streaming live — instead of the whole bubble
 * being rebuilt per token. The bubble carries the same `msg assistant`
 * classes, so text selection, the create-notecard toolbar and quote/citation
 * click handling all keep working mid-stream. Follows the scroll only while
 * the reader is already at the bottom, so reading earlier messages is never
 * yanked away.
 */
function onAskToken({ id, text }) {
  if (!app.pending.chat || id !== app.pending.askStreamId) return;
  app.pending.chatText = `${app.pending.chatText ?? ''}${text ?? ''}`;
  paintStreamingAnswer();
}

function onAskVia({ id, via }) {
  if (!app.pending.chat || id !== app.pending.askStreamId) return;
  app.pending.askVia = via ?? 'document';
}

function onAskDone({ id, text, cancelled, via }) {
  if (!app.pending.chat || id !== app.pending.askStreamId) return;
  finishAskStream({
    text: text ?? app.pending.chatText ?? '',
    cancelled: !!cancelled,
    via: via ?? app.pending.askVia ?? 'document',
  });
}

function onAskError({ id, error, partial }) {
  if (!app.pending.chat || id !== app.pending.askStreamId) return;
  finishAskStream({
    text: partial ?? app.pending.chatText ?? '',
    error,
    via: app.pending.askVia ?? 'document',
  });
}

/**
 * Settle a stream into the conversation and re-render once. The final render
 * runs the message through the same renderMarkdown path as before, so
 * citations ([p. N] / [§ "Title"]) and quote blocks get their links and
 * deep-link behavior exactly as with non-streamed answers. An empty answer
 * leaves no message behind, matching the old error path. The message keeps
 * its `via` ('document' or 'web') so the web-backed fallback's notice
 * renders for the saved answer.
 */
function finishAskStream({ text = '', error = null, cancelled = false, via = 'document' } = {}) {
  streamPainter.cancel(); // the full render below supersedes any pending frame
  const key = app.pending.askConversationKey;
  const priorMessages = app.pending.askPriorMessages ?? [];
  const finalText = String(text ?? '');
  app.pending.chat = false;
  app.pending.chatText = '';
  app.pending.askStreamId = null;
  app.pending.askConversationKey = null;
  app.pending.askPriorMessages = null;
  app.pending.askVia = null;

  const conversation = key ? getConversation(key) : null;
  if (conversation && finalText.trim()) {
    upsertConversation(key, {
      messages: [...priorMessages, { role: 'assistant', content: finalText, via }],
    });
  }
  if (error && !cancelled) toast(error, 'error', 8000);
  render();
}

const streamPainter = createStreamPainter();

function paintStreamingAnswer() {
  const host = dom.panels.ask;
  if (!host) return;
  // On the first token the Thinking placeholder becomes the bubble; before
  // PR #31's follow-up nothing ever did this swap, so the spinner spun until
  // ask:done and the answer popped in whole.
  const bubble = ensureStreamBubble(host);
  if (!bubble) return;
  streamPainter.schedule(bubble, app.pending.chatText ?? '');
  const nearBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 160;
  if (nearBottom) host.scrollTop = host.scrollHeight;
}

async function passageContext(conversation) {
  const annotation = conversation.annotationId ? getAnnotation(conversation.annotationId) : null;
  if (!annotation) return conversation.passage;
  try {
    return await contextAround(annotation, 1200);
  } catch {
    return conversation.passage;
  }
}

/**
 * Whole-document context for Ask. PDFs already carry [page N] markers from
 * getFullText(); HTML/DOCX get [§ "Section Title"] markers instead so the
 * model can cite sections the same way it cites pages.
 */
async function askDocumentContext() {
  const max = app.settings.maxContextChars;
  if (app.viewer?.type !== 'pdf' && (app.sections ?? []).length > 0) {
    const chunks = [];
    for (const section of app.sections) {
      // eslint-disable-next-line no-await-in-loop
      chunks.push(`[§ "${section.title}"]\n${await app.viewer.getSectionText(section)}`);
    }
    return truncate(chunks.join('\n\n'), max);
  }
  return truncate(await app.viewer.getFullText(), max);
}

/**
 * Where a passage-scoped question's passage comes from, for the model's
 * citations: "p. 4" for PDFs, '§ "Methods"' for HTML/DOCX.
 */
function askSourceLabel(conversation) {
  const annotation = conversation?.annotationId ? getAnnotation(conversation.annotationId) : null;
  if (!annotation) return null;
  if (app.viewer?.type === 'pdf') {
    const page = String(annotation.scope ?? '').split(':')[1];
    return page ? `p. ${page}` : null;
  }
  const start = annotation.selector?.start ?? 0;
  const section = (app.sections ?? []).find(
    (item) => start >= (item.start ?? 0) && start < (item.end ?? Number.POSITIVE_INFINITY)
  );
  return section ? `§ "${section.title}"` : null;
}

/* ---------------- summaries ---------------- */

function requireKey() {
  if (app.settings.hasApiKey) return true;
  toast('Add an OpenRouter API key in Settings first (⌘,).', 'error', 6000);
  return false;
}

/**
 * Contiguous chunks covering the whole document, each with the text to digest.
 * PDFs chunk by page range; HTML/DOCX by runs of heading sections.
 */
async function summaryChunks() {
  if (app.viewer.type === 'pdf') {
    return planPageChunks(app.viewer.pageCount).map((chunk) => ({
      label: chunk.label,
      meta: chunk,
      getText: async () => {
        const pages = [];
        for (let n = chunk.from; n <= chunk.to; n += 1) {
          // eslint-disable-next-line no-await-in-loop
          pages.push(`[page ${n}]\n${await app.viewer.scopeText(`page:${n}`)}`);
        }
        return pages.join('\n\n');
      },
    }));
  }

  const sections = app.sections?.length ? app.sections : await app.viewer.getSections();
  const body = await app.viewer.scopeText('body');
  return planSectionChunks(sections).map((chunk) => ({
    label: chunk.label,
    meta: chunk,
    getText: async () => body.slice(chunk.start, chunk.end),
  }));
}

/**
 * Whole-document summary. Short documents go in one prompt; longer ones are
 * digested chunk by chunk and then synthesized, so the result reflects the
 * last page as much as the first — a single 20-page prompt gets skimmed.
 */
async function generateOverview({ force = false } = {}) {
  if (!requireKey()) return;
  if (!force && state.sidecar.summary.overview) return;
  if (app.pending.overview) return;

  app.pending.overview = true;
  render();
  try {
    const fullText = await app.viewer.getFullText();

    if (fullText.length <= SINGLE_SHOT_MAX_CHARS) {
      const result = await window.api.ai.overview({
        title: state.doc.name,
        docType: state.doc.docType,
        text: fullText,
      });
      setOverview({
        text: result.text,
        model: result.model,
        createdAt: new Date().toISOString(),
        method: 'single',
      });
      return;
    }

    const chunks = await summaryChunks();
    const digests = [];
    for (const [index, chunk] of chunks.entries()) {
      showViewerStatus({
        kind: 'summary',
        label: chunk.label,
        step: index + 1,
        total: chunks.length,
      });
      // eslint-disable-next-line no-await-in-loop
      const text = await chunk.getText();
      if (text.replace(/\s+/g, '').length < 60) continue;
      // eslint-disable-next-line no-await-in-loop
      const digest = await window.api.ai.digest({
        docTitle: state.doc.name,
        label: chunk.label,
        text,
      });
      digests.push(digest);
      app.pending.overviewProgress = { done: digests.length, total: chunks.length };
      render();
    }

    if (digests.length === 0) throw new Error('There was no readable text to summarize.');

    showViewerStatus({ kind: 'summary-synthesis', total: digests.length });
    const result = await window.api.ai.overviewFrom({
      title: state.doc.name,
      docType: state.doc.docType,
      digests: digests.map((digest) => ({ label: digest.label, text: digest.text })),
    });

    setOverview({
      text: result.text,
      model: result.model,
      createdAt: new Date().toISOString(),
      method: 'map-reduce',
      coverage: describeCoverage(chunks.map((chunk) => chunk.meta)),
    });
  } catch (err) {
    toast(err.message, 'error', 8000);
  } finally {
    app.pending.overview = false;
    app.pending.overviewProgress = null;
    showViewerStatus(null);
    render();
  }
}

async function generateSection(section, { force = false } = {}) {
  if (!requireKey()) return;
  if (!force && getSectionSummary(section.id)) return;
  if (app.pending.sections.has(section.id)) return;

  app.pending.sections.add(section.id);
  render();
  try {
    const text = await app.viewer.getSectionText(section);
    const result = await window.api.ai.section({
      title: state.doc.name,
      sectionTitle: section.title,
      text,
    });
    setSectionSummary(section.id, {
      title: section.title,
      text: result.text,
      model: result.model,
    });
  } catch (err) {
    toast(err.message, 'error', 8000);
  } finally {
    app.pending.sections.delete(section.id);
    render();
  }
}

async function goToSection(section) {
  if (section.scope) {
    await app.viewer.scrollToScope(section.scope);
  }
  if (section.el?.scrollIntoView) {
    section.el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
}

/* ---------------- ask citations ---------------- */

/** A [p. N] citation in an Ask answer was clicked: bring that page into view. */
async function jumpToPage(page) {
  if (!app.viewer) return;
  if (app.viewer.type !== 'pdf') {
    toast('Page references only apply to PDF documents.');
    return;
  }
  const n = Math.min(Math.max(1, Math.trunc(page) || 1), app.viewer.pageCount);
  await app.viewer.scrollToScope(`page:${n}`);
}

/** A [§ "Title"] citation in an Ask answer was clicked: go to that section. */
async function jumpToSectionTitle(title) {
  const wanted = String(title ?? '').trim().toLowerCase();
  const section = (app.sections ?? []).find(
    (item) => String(item.title ?? '').trim().toLowerCase() === wanted
  );
  if (!section) {
    toast(`Couldn't find a section called “${title}”.`);
    return;
  }
  await goToSection(section);
}

/**
 * A quoted block in an Ask answer was clicked: find that text in the document
 * and scroll it into view, flashing where it is. Matching reuses the anchor
 * toolkit's phrase search (exact → case-insensitive → whitespace-tolerant →
 * leading-fragment fallback), so near-verbatim model quotes still resolve.
 */
async function jumpToQuote(quote) {
  const text = String(quote ?? '').trim();
  if (!text || !app.viewer) return;
  try {
    if (app.viewer.type === 'pdf') {
      const page = await pageContainingQuote(text);
      if (page == null) {
        toast("Couldn't find that quote in the document.");
        return;
      }
      await app.viewer.scrollToScope(`page:${page}`);
      if (!flashQuoteInScope(`page:${page}`, text)) {
        toast('Found the page, but the exact passage no longer matches the text.');
      }
      return;
    }
    if (!flashQuoteInScope('body', text)) {
      toast("Couldn't find that quote in the document.");
    }
  } catch (err) {
    console.error(err);
    toast("Couldn't find that quote in the document.");
  }
}

/**
 * Which PDF page holds the quote: the full text carries [page N] markers, so
 * one search locates the phrase and the last marker before it names the page.
 */
async function pageContainingQuote(text) {
  const full = await app.viewer.getFullText();
  // The model's context carries [page N] markers, so its quote may span one;
  // blank them (length-preserving) for the search, then read the page number
  // off the original offsets.
  const hit = findPhrase(blankPageMarkers(full), text);
  if (!hit) return null;
  let page = null;
  const marker = /\[page (\d+)\]/g;
  let match;
  while ((match = marker.exec(full)) !== null && match.index < hit.start) {
    page = Number(match[1]);
  }
  return page;
}

/**
 * Locate the quote in the scope's live text index, center it in the reader,
 * and flash its position for a couple of seconds. Returns false when the
 * text can't be resolved against the rendered DOM.
 */
function flashQuoteInScope(scope, text) {
  const parts = app.viewer.scopeParts(scope);
  const index = app.viewer.scopeIndex(scope);
  if (!parts || !index) return false;
  const hit = findPhrase(index.text, text);
  if (!hit) return false;
  const range = offsetsToRange(index, hit.start, hit.end);
  if (!range) return false;

  const rect = range.getBoundingClientRect();
  const scrollRect = dom.scroll.getBoundingClientRect();
  dom.scroll.scrollBy({
    top: rect.top - scrollRect.top - scrollRect.height / 2 + rect.height / 2,
    behavior: 'smooth',
  });

  const nodes = [];
  for (const box of rectsForRange(range, parts.origin)) {
    const node = el('div', { class: 'quote-flash' });
    node.style.left = `${box.left}px`;
    node.style.top = `${box.top}px`;
    node.style.width = `${box.width}px`;
    node.style.height = `${box.height}px`;
    parts.layer.append(node);
    nodes.push(node);
  }
  setTimeout(() => {
    for (const node of nodes) node.remove();
  }, 2200);
  return true;
}

/**
 * Persist Summary tab section edits and refresh. Summaries for sections whose
 * page range changed (or that were removed) describe the wrong pages, so they
 * are dropped; range-changed sections then regenerate automatically.
 * Title-only edits keep the existing summary text under the new title.
 */
async function saveSectionEdits(entries) {
  if (!state.sidecar) return;
  const doc = (state.sidecar.document ??= {});
  const { rangeChanged, removed, titleChanged } = diffSectionEdits(app.baseSections ?? [], entries);
  doc.customSections = entries;
  doc.customSectionsHash = doc.contentHash ?? null;
  persist();
  app.sections = applyCustomSections(app.baseSections ?? [], doc);
  for (const id of [...rangeChanged, ...removed]) removeSectionSummary(id);
  for (const id of titleChanged) {
    const section = (app.sections ?? []).find((item) => item.id === id);
    if (section && getSectionSummary(id)) setSectionSummary(id, { title: section.title });
  }
  render();
  // Without an API key there is nothing to regenerate with — the dropped
  // summaries simply wait for a manual "Summarize this section".
  if (!app.settings?.hasApiKey) return;
  for (const id of rangeChanged) {
    const section = (app.sections ?? []).find((item) => item.id === id);
    // eslint-disable-next-line no-await-in-loop
    if (section) await generateSection(section, { force: true });
  }
}

/* ---------------- quiz ---------------- */

/**
 * Every quizView assignment funnels through here so the setup screen's page
 * selection and open sections survive mode changes. A fresh document passes no
 * previous view and starts with everything selected.
 */
function quizViewWith(next, prev) {
  return {
    deselected: prev?.deselected ?? {},
    expanded: prev?.expanded ?? {},
    ...next,
  };
}

function quizPreview() {
  if (!app.viewer || !state.sidecar) return null;
  return previewQuiz(
    app.viewer,
    app.sections ?? [],
    app.quizView.requested ?? 10,
    app.quizView.deselected
  );
}

/* ---------------- background quiz jobs ---------------- */

/**
 * Quiz builds run detached in the main process, so they keep going while the
 * reader looks at another reading — or at none at all. This tracks the live
 * ones: jobId -> { libraryId, docTitle, fromTab, planned, questionsDone }.
 */
const quizJobs = new Map();
app.quizJobs = quizJobs;

/** Live folder quiz builds: jobId -> { folderId, folderName, planned, questionsDone }. */
app.folderQuizJobs = new Map();

/**
 * Serializes sidecar read-modify-write cycles per reading, so two quiz jobs
 * finishing for the same closed reading cannot clobber each other's save.
 */
const sidecarWriteChains = new Map();
function chainSidecarWrite(libraryId, fn) {
  const prev = sidecarWriteChains.get(libraryId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  sidecarWriteChains.set(libraryId, next);
  next.finally(() => {
    if (sidecarWriteChains.get(libraryId) === next) sidecarWriteChains.delete(libraryId);
  });
  return next;
}

/**
 * Section headers for a closed reading: the cached outline when fresh,
 * otherwise extracted from the PDF on demand (then cached for next time).
 * Shared by the library quiz dialog and the folder quiz coverage picker.
 */
async function closedReadingSections(libraryId) {
  const sidecar = await window.api.readSidecar(libraryId);
  const outline = sidecar.document?.outline ?? [];
  const fresh = outline.length > 0 && (sidecar.document?.outlineHash ?? null) === (sidecar.document?.contentHash ?? null);
  if (fresh) return outline;
  let doc;
  try {
    doc = await window.api.loadDocument(libraryId);
  } catch (err) {
    console.warn('[quiz] could not load document for outline:', err);
    return [];
  }
  if (doc.docType !== 'pdf' || !doc.bytes) return [];
  let sections;
  try {
    sections = await outlineSectionsForBytes(doc.bytes);
  } catch (err) {
    console.warn('[quiz] outline extraction failed:', err);
    return [];
  }
  const compact = sections.map((section) => ({
    id: section.id,
    title: section.title,
    fromPage: section.fromPage,
    toPage: section.toPage,
  }));
  // Cache for next time, serialized with the other closed-reading
  // sidecar writes so a finishing quiz job cannot clobber it.
  chainSidecarWrite(libraryId, async () => {
    const current = await window.api.readSidecar(libraryId);
    current.document.outline = compact;
    current.document.outlineHash = current.document.contentHash ?? null;
    await window.api.writeSidecar(libraryId, current);
  }).catch(() => {});
  return sections;
}
app.closedReadingSections = closedReadingSections;

/** The quiz object every builder produces, from units, an allocation, and plan totals. */
function quizJobSpec({ libraryId, docTitle, units, requested, deselected }) {
  const included = applyExclusions(units, deselected);
  const plan = planQuiz(included, requested);
  // Units the plan skipped (fewer questions asked than units) get no model
  // call at all.
  const allocation = plan.allocation
    .filter((slot) => slot.count > 0)
    .map((slot) => ({ key: slot.key, label: slot.label, count: slot.count }));
  if (allocation.length === 0) return null;
  return {
    libraryId,
    docTitle,
    units: included.map((unit) => ({
      key: unit.key,
      label: unit.label,
      notes: unit.notes.map((note) => ({ id: note.id, text: note.text, note: note.note, kind: note.kind })),
    })),
    allocation,
    requested: plan.requested,
    planned: plan.total,
    fullCoverage: plan.fullCoverage,
  };
}

function onQuizJobProgress({ jobId, questions }) {
  const job = quizJobs.get(jobId);
  if (!job) return;
  job.questionsDone = (job.questionsDone ?? 0) + (questions ?? 0);
  // Only re-render for the open reading's own jobs; other readings' cards
  // render when their quiz tab opens — except a folder showing this reading,
  // whose generating card should tick live too.
  if (job.libraryId === state.doc?.libraryId) {
    render();
    return;
  }
  const view = app.folderView;
  if (
    view?.id &&
    !dom.folder.hidden &&
    (view.aggregate?.readings ?? []).some((reading) => reading.id === job.libraryId)
  ) {
    render();
  }
}

async function onQuizJobDone({ jobId, quiz, error }) {
  const job = quizJobs.get(jobId);
  quizJobs.delete(jobId);
  if (!job) return;

  const wasTabJob = app.quizView?.quizJobId === jobId;
  if (wasTabJob) {
    app.quizView = quizViewWith({ generating: false, quizJobId: null }, app.quizView);
  }

  if (error || !quiz) {
    toast(
      wasTabJob
        ? (error ?? 'The quiz could not be generated.')
        : `Could not build the quiz for \u201c${job.docTitle}\u201d: ${error ?? 'unknown error'}`,
      'error',
      8000
    );
    render();
    return;
  }

  // Saving stays with the renderer: the open document's sidecar lives in
  // memory here, so it is saved the normal way; a closed reading's sidecar
  // is read, appended to, and written back through the main process.
  // A remake swaps the old quiz out instead of appending.
  const replaceId = job.replacesQuizId ?? null;
  try {
    if (state.doc?.libraryId === job.libraryId) {
      if (replaceId) {
        if (!replaceQuiz(replaceId, quiz)) saveQuiz(quiz);
      } else {
        saveQuiz(quiz);
      }
    } else {
      await chainSidecarWrite(job.libraryId, async () => {
        const sidecar = await window.api.readSidecar(job.libraryId);
        sidecar.quizzes ??= [];
        if (replaceId && sidecar.quizzes.some((candidate) => candidate.id === replaceId)) {
          sidecar.quizzes = sidecar.quizzes.map((candidate) => (candidate.id === replaceId ? quiz : candidate));
        } else {
          sidecar.quizzes = [...sidecar.quizzes, quiz];
        }
        await window.api.writeSidecar(job.libraryId, sidecar);
      });
    }
  } catch (err) {
    toast(`The quiz for \u201c${job.docTitle}\u201d was built but could not be saved: ${err.message}`, 'error', 8000);
    render();
    return;
  }

  // The open reading may be showing the quiz that was just replaced (taking
  // it or looking at its results): drop back to setup rather than pointing
  // at a quiz that no longer exists.
  if (replaceId && app.quizView?.quizId === replaceId) {
    app.quizView = quizViewWith({ mode: 'setup', requested: app.quizView.requested, answers: {} }, app.quizView);
  }

  // A new reading quiz may belong to a folder that is open right now; drop
  // the folder's cached reading-quiz list so the Quiz tab picks it up.
  if (app.folderView?.readingQuizzes) app.folderView.readingQuizzes = null;

  // Finished quizzes never auto-open; the toast points at the new card and
  // the user starts it when ready.
  const builtWord = job.remake ? 'remade' : 'built';
  const uncovered = (quiz.coverage ?? []).filter((slot) => slot.asked === 0);
  if (uncovered.length > 0) {
    toast(
      `Quiz for \u201c${job.docTitle}\u201d ${builtWord} \u2014 ${quiz.questions.length} questions, ` +
        `but ${uncovered.length} part${uncovered.length === 1 ? '' : 's'} could not be covered: ` +
        uncovered.map((slot) => slot.label).join(', '),
      'error',
      8000
    );
  } else {
    toast(`Quiz for \u201c${job.docTitle}\u201d ${builtWord} \u2014 ${quiz.questions.length} questions.`);
  }
  render();
}

/**
 * Start a quiz build for the open reading as a background job: it keeps
 * going even if the reader navigates away mid-build.
 */
async function startQuizGeneration() {
  if (!requireKey()) return;
  const preview = quizPreview();
  if (!preview || preview.units.length === 0) {
    toast('There are no notes to build a quiz from yet.', 'error', 5000);
    return;
  }
  const spec = quizJobSpec({
    libraryId: state.doc.libraryId,
    docTitle: state.doc.name,
    units: preview.units,
    requested: app.quizView.requested ?? preview.plan.total,
    deselected: app.quizView.deselected,
  });
  if (!spec) {
    toast('There are no notes to build a quiz from yet.', 'error', 5000);
    return;
  }

  let jobId;
  try {
    jobId = await window.api.quiz.start(spec);
  } catch (err) {
    toast(err.message, 'error', 8000);
    return;
  }
  quizJobs.set(jobId, { libraryId: spec.libraryId, docTitle: spec.docTitle, fromTab: true, planned: spec.planned, questionsDone: 0 });
  app.quizView = { ...app.quizView, mode: 'setup', generating: true, quizJobId: jobId };
  render();
}

/** Stop the in-tab quiz build; the partial quiz is scrapped. */
/**
 * Stops a live quiz job and discards its partial results. Called from the
 * "Stop" action on a generating-quiz card.
 */
async function stopQuizJob(jobId) {
  const job = quizJobs.get(jobId);
  if (!job) return;
  quizJobs.delete(jobId);
  try {
    await window.api.quiz.cancel(jobId);
  } catch {
    /* the job is already gone */
  }
  if (app.quizView?.quizJobId === jobId) {
    app.quizView = quizViewWith(
      { mode: 'setup', requested: app.quizView.requested, answers: {} },
      app.quizView
    );
  }
  render();
  toast('Quiz building stopped.');
}

/**
 * A remake reuses the old quiz's own coverage — same units, same per-unit
 * question counts — against the reading's current notes, and hands the job
 * the old quiz's questions to steer clear of, so the new quiz is mostly
 * fresh material. `replacesQuizId` tells the completion handler to swap the
 * old quiz out instead of appending.
 */
function remakeQuizJobSpec({ libraryId, docTitle, units, quiz }) {
  const byKey = new Map(units.map((unit) => [unit.key, unit]));
  const allocation = [];
  const included = [];
  for (const slot of quiz.coverage ?? []) {
    const unit = byKey.get(slot.key);
    if (!unit || unit.notes.length === 0) continue;
    allocation.push({ key: slot.key, label: slot.label, count: slot.planned });
    included.push(unit);
  }
  if (allocation.length === 0) return null;
  return {
    libraryId,
    docTitle,
    units: included.map((unit) => ({
      key: unit.key,
      label: unit.label,
      notes: unit.notes.map((note) => ({ id: note.id, text: note.text, note: note.note, kind: note.kind })),
    })),
    allocation,
    requested: quiz.requested ?? allocation.reduce((sum, slot) => sum + slot.count, 0),
    planned: allocation.reduce((sum, slot) => sum + slot.count, 0),
    fullCoverage: quiz.fullCoverage,
    avoid: (quiz.questions ?? []).map((question) => question.prompt),
    replacesQuizId: quiz.id,
  };
}

async function startQuizJobFromSpec(spec, { remakeOf }) {
  let jobId;
  try {
    jobId = await window.api.quiz.start(spec);
  } catch (err) {
    toast(err.message, 'error', 8000);
    return null;
  }
  quizJobs.set(jobId, {
    libraryId: spec.libraryId,
    docTitle: spec.docTitle,
    remake: Boolean(remakeOf),
    replacesQuizId: remakeOf ?? null,
    planned: spec.planned,
    questionsDone: 0,
  });
  return jobId;
}

/** Remake a quiz from the open reading's Quiz tab: same materials, fresh questions. */
async function startQuizRemake(quizId) {
  if (!requireKey()) return;
  const quiz = getQuiz(quizId);
  if (!quiz) return;
  const preview = quizPreview();
  const spec = remakeQuizJobSpec({
    libraryId: state.doc.libraryId,
    docTitle: state.doc.name,
    units: preview?.units ?? [],
    quiz,
  });
  if (!spec) {
    toast('There are no notes left to rebuild this quiz from.', 'error', 5000);
    return;
  }
  const jobId = await startQuizJobFromSpec(spec, { remakeOf: quiz.id });
  if (jobId) render();
}
app.remakeQuiz = startQuizRemake;

function finishQuiz() {
  const quiz = getQuiz(app.quizView.quizId);
  if (!quiz) return;
  const attempt = scoreAttempt(quiz, app.quizView.answers);
  recordAttempt(quiz.id, attempt);
  clearQuizProgress(quiz.id);
  app.quizView = quizViewWith({ mode: 'results', quizId: quiz.id, attempt }, app.quizView);
  render();
}

function retakeQuiz(quizId) {
  clearQuizProgress(quizId);
  app.quizView = quizViewWith({ mode: 'taking', quizId, index: 0, answers: {} }, app.quizView);
  state.tab = 'quiz';
  render();
}

/** Pick up a quiz left mid-taking, answers and position intact. */
function resumeQuiz(quizId) {
  const progress = getQuiz(quizId)?.inProgress;
  app.quizView = quizViewWith(
    {
      mode: 'taking',
      quizId,
      index: progress?.index ?? 0,
      answers: { ...(progress?.answers ?? {}) },
    },
    app.quizView
  );
  state.tab = 'quiz';
  render();
}

/** Jump to the first note a question was drawn from. */
async function showQuizSource(question) {
  const id = (question.sourceIds ?? []).find((candidate) => getAnnotation(candidate));
  if (!id) {
    toast('The notes behind this question are no longer in the document.', 'error', 5000);
    return;
  }
  await focusAnnotation(id);
}

/* ---------------- export ---------------- */

async function exportAnki() {
  const cards = state.sidecar?.flashcards ?? [];
  if (cards.length === 0) {
    toast('No flashcards to export yet.', 'error');
    return;
  }

  const baseName = state.doc.name.replace(/\.[^.]+$/, '');
  const outPath = await window.api.saveFileDialog({
    defaultName: `${baseName}.apkg`,
    extension: 'apkg',
    label: 'Anki deck',
  });
  if (!outPath) return;

  try {
    const result = await window.api.exportAnki({
      outPath,
      deckName: baseName,
      extraTags: ['marginalia'],
      cards: cards.map((card) => ({
        front: card.front,
        back: card.back,
        source: [state.doc.name, card.source].filter(Boolean).join(' · '),
        tags: card.tags ?? [],
      })),
    });
    const skipped = result.skipped.length ? `, ${result.skipped.length} skipped (no front)` : '';
    toast(`Exported ${result.exported} cards to “${result.deck}”${skipped}.`, 'info', 6000);
    window.api.showItemInFolder(result.path);
  } catch (err) {
    toast(err.message, 'error', 8000);
  }
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */

/**
 * Store events arrive in bursts — a studied page adds a dozen annotations and
 * cards one at a time, each emitting. Rebuilding the term index, repainting
 * and re-rendering the sidebar once per event is what made the window lock up,
 * so the work is collapsed into a single animation frame.
 */
let pending = null;

function runPendingWork() {
  if (!pending) return;
  const work = pending;
  pending = null;
  cancelAnimationFrame(work.frame);
  clearTimeout(work.timer);
  if (work.terms) rebuildTerms();
  app.highlighter?.repaint();
  render();
}

function onStoreChange(_state, reason) {
  pending = pending ?? { terms: false, frame: null, timer: null };
  if (reason === 'flashcards') pending.terms = true;
  if (pending.frame !== null || pending.timer !== null) return;

  // A frame and a timer: a minimised window is given no frames, and the one
  // requested on the way out never arrives. Without the timer this latched,
  // and the sidebar stopped redrawing for the rest of the session.
  pending.frame = requestAnimationFrame(runPendingWork);
  pending.timer = setTimeout(runPendingWork, 250);
}

/** Coming back from minimised: do whatever was waiting, now. */
function onWindowVisible() {
  if (document.visibilityState === 'hidden') return;
  runPendingWork();
  app.highlighter?.flush();
  refreshStudyChrome();
}

document.addEventListener('visibilitychange', onWindowVisible);
window.addEventListener('focus', onWindowVisible);

function render() {
  if (!dom.folder.hidden) renderFolder(dom.folder, app);
  if (!state.sidecar) return;

  dom.countHighlights.textContent = String(state.sidecar.annotations.length);
  dom.countCards.textContent = String(state.sidecar.flashcards.length);
  dom.countQuiz.textContent = String((state.sidecar.quizzes ?? []).length);

  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('is-active', tab.dataset.tab === state.tab);
  }
  for (const panel of document.querySelectorAll('.panel')) {
    panel.classList.toggle('is-active', panel.dataset.panel === state.tab);
  }

  if (state.notesOpen) renderNoteSheet(dom.notesPane, app);

  if (state.tab === 'highlights') renderHighlights(dom.panels.highlights, app);
  else if (state.tab === 'cards') renderCards(dom.panels.cards, app);
  else if (state.tab === 'summary') renderSummary(dom.panels.summary, app);
  else if (state.tab === 'quiz') renderQuiz(dom.panels.quiz, app);
  else if (state.tab === 'ask') renderAsk(dom.panels.ask, app);
}

app.ask = ask;

boot().catch((err) => {
  console.error(err);
  toast(`Startup failed: ${err.message}`, 'error', 10000);
});
