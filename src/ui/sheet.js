/**
 * The reading's notes sheet, shown in the pane that takes over the right side
 * of the reader while the Notes button in the header is on.
 *
 * One continuous document, not markdown: the writer types, and each paragraph
 * is quietly attributed to where they were reading — page 4 of a PDF, or the
 * heading in view in an HTML/DOCX reading — with that label printed in the
 * margin beside the first paragraph of each run.
 *
 * A passage comes in from the document rather than from this pane: select it
 * in the reading and press Note, and it arrives as a quote where the caret
 * last was, still anchored, so clicking it later jumps back to the passage.
 *
 * The render is idempotent. The editor autosaves as you type, and a store emit
 * (including the debounced 'saved' after our own write) must never rebuild the
 * editor from under the caret.
 */
import { resolveSelector, rectsForRange } from '../anchor/text.js';
import {
  state,
  getNoteSheet,
  getNoteQuote,
  addNoteQuote,
  saveNoteSheet,
  rememberNoteMark,
  noteSheetRuns,
} from '../store.js';
import { el, toast } from '../util.js';

import { createSheetEditor } from './sheeteditor.js';

/** Where notes written right now belong: the page, or the heading, in view. */
function currentMark(app) {
  try {
    const mark = app.viewer?.currentMark?.();
    if (mark?.key) return { key: String(mark.key), label: String(mark.label ?? mark.key) };
  } catch {
    /* a viewer mid-render has nothing to report */
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* quotes: attach + jump                                               */
/* ------------------------------------------------------------------ */

function placeCaret(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/**
 * Pull the passage selected in the document into the sheet.
 *
 * Called from the selection toolbar's Note button while this pane is open. It
 * works from the selection the toolbar already captured (`app.pendingSelection`)
 * rather than from the live selection, which clicking the button collapses,
 * and it drops the quote where the writer last had the caret in the sheet —
 * the caret is not in the sheet at that moment, which is why the editor
 * remembers its last block.
 *
 * Nothing is painted on the document: a passage quoted into the sheet is not a
 * highlight, it is a note that happens to start in someone else's words.
 */
export function insertSelectionAsQuote(app) {
  if (!sheet) {
    toast('Open Notes first, then press Note to quote a passage into it.');
    return false;
  }

  const pending = app.pendingSelection;
  const text = pending?.selector?.exact?.replace(/\s+/g, ' ').trim() ?? '';
  if (!pending?.scope || !text) {
    toast('Select a passage in the document first, then press Note.');
    return false;
  }
  if (text.length < 3) {
    toast('Select a longer passage.');
    return false;
  }

  const id = addNoteQuote({ text: text.slice(0, 280), scope: pending.scope, selector: pending.selector });
  if (!id) return false;

  const editor = sheet.editor;
  const mark = currentMark(app);
  const figure = el(
    'figure',
    { class: 'note-quote', 'data-quote-id': id, ...(mark ? { 'data-mark': mark.key } : {}) },
    el('blockquote', {}, `“${text.slice(0, 280)}”`),
    el('figcaption', {}, mark ? `${mark.label} · click to jump back` : 'click to jump back')
  );

  // Where the writer was last writing, so a quote lands in the flow of the
  // thought rather than at the bottom of the page.
  const block = sheet.lastBlock?.() ?? editor.lastElementChild;
  if (block) block.after(figure);
  else editor.append(figure);

  // Leave a line under it, with the caret in it, ready to be written in.
  const after = el('p', {}, el('br'));
  figure.after(after);
  editor.focus();
  placeCaret(after);
  sheet.afterEdit();
  after.scrollIntoView({ block: 'nearest' });
  return true;
}

async function jumpToQuote(app, quote) {
  const viewer = app.viewer;
  if (!viewer) return;
  try {
    // Rendering first: a virtualized page may not have a text index yet.
    await viewer.scrollToScope(quote.scope);
  } catch {
    /* keep going; the resolve below will simply fail */
  }

  let index = null;
  try {
    index = viewer.scopeIndex(quote.scope);
  } catch {
    index = null;
  }
  const hit = index ? resolveSelector(index, quote.selector) : null;
  if (!hit?.range) {
    toast('That passage could not be found in this document.');
    return;
  }

  const parts = viewer.scopeParts(quote.scope);
  const rects = parts ? rectsForRange(hit.range, parts.origin) : [];
  const scrollEl = document.getElementById('viewer-scroll');
  if (!rects.length || !scrollEl) return;

  const first = rects[0];
  // rects are relative to the scope origin (the page wrap); translate to the
  // scroll container before scrolling.
  const originTop = parts.origin.getBoundingClientRect().top;
  const scrollTop = scrollEl.getBoundingClientRect().top;
  scrollEl.scrollTo({
    top: scrollEl.scrollTop + (originTop + first.top) - scrollTop - 140,
    behavior: 'smooth',
  });

  const flash = el('div', { class: 'quote-flash' });
  flash.style.left = `${first.left}px`;
  flash.style.top = `${first.top}px`;
  flash.style.width = `${Math.max(first.width, 4)}px`;
  flash.style.height = `${first.height}px`;
  parts.layer.append(flash);
  setTimeout(() => flash.remove(), 1400);
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */

let sheet = null; // the live editor for the open reading

function wordCount(editor) {
  const words = editor.textContent.trim().split(/\s+/).filter(Boolean).length;
  return words === 1 ? '1 word' : `${words} words`;
}

function buildPane(host, app) {
  const stored = getNoteSheet();

  const editorApi = createSheetEditor({
    html: stored.html,
    placeholder: 'Take notes on this reading…',
    onSave: (html) => saveNoteSheet(html),
    markFor: () => {
      const mark = currentMark(app);
      if (mark) rememberNoteMark(mark.key, mark.label);
      return mark;
    },
    labelOf: (mark) => getNoteSheet()?.marks?.[mark] ?? null,
  });

  const where = el('span', { class: 'sheet-where' });
  const count = el('span', { class: 'sheet-count' });

  const head = el(
    'header',
    { class: 'sheet-head' },
    el('div', { class: 'sheet-title' }, 'Notes', where),
    el('div', { style: 'flex:1' }),
    count,
    el('button', {
      class: 'btn btn-icon sheet-close',
      title: 'Close notes (⌘⇧N)',
      text: '×',
      onclick: () => app.toggleNotes(false),
    })
  );

  const scroll = el('div', { class: 'sheet-scroll' }, editorApi.editor);
  const root = el('div', { class: 'sheet-root' }, head, editorApi.toolbar, scroll);

  host.replaceChildren(root);
  host.dataset.sheetDoc = state.doc?.libraryId ?? '';

  sheet = { ...editorApi, where, count };
  refreshChrome(app);
  return sheet;
}

/** The "writing under p. 4" hint and the word count: no editor rebuild. */
function refreshChrome(app) {
  if (!sheet) return;
  const mark = currentMark(app);
  sheet.where.textContent = mark ? `· writing under ${mark.label}` : '';
  sheet.count.textContent = wordCount(sheet.editor);
}

export function renderNoteSheet(host, app) {
  const stored = getNoteSheet();
  if (!stored || !state.doc) {
    host.replaceChildren();
    sheet = null;
    return;
  }

  // Clicks on a quote jump to its passage. Wired once: the host outlives the
  // editor inside it.
  if (!host.dataset.quotesWired) {
    host.dataset.quotesWired = '1';
    host.addEventListener('click', (event) => {
      const figure = event.target.closest?.('.note-quote');
      if (!figure || !host.contains(figure)) return;
      const quote = getNoteQuote(figure.dataset.quoteId);
      if (quote) jumpToQuote(app, quote);
    });
  }

  const sameDoc = host.dataset.sheetDoc === (state.doc.libraryId ?? '');
  if (!sameDoc || !sheet || !host.firstChild || !host.contains(sheet.editor)) {
    buildPane(host, app);
    return;
  }
  // Mid-sentence: touch nothing but the chrome.
  refreshChrome(app);
}

/** Called while the reader scrolls: the margin hint follows the page in view. */
export function noteSheetFollowScroll(app) {
  if (state.notesOpen) refreshChrome(app);
}

/** The sheet as runs of blocks under their margin labels. */
export function noteSheetOutline() {
  return noteSheetRuns(getNoteSheet()?.html ?? '');
}
