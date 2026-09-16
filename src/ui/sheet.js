/**
 * The reader's Notes tab: one rich-text sheet per reading, filed into
 * page-labeled sections. Notes taken while viewing page N land in page N's
 * section; a passage selected in the document can be attached as a linked
 * quote, and clicking the quote jumps back to it.
 *
 * Lightweight formatting only (bold/italic/underline, headings, lists,
 * links) via contenteditable + document.execCommand — no editor library.
 *
 * The render is idempotent: the editor autosaves on every keystroke, and a
 * store emit (including the debounced 'saved' after our own save) must not
 * rebuild the editors from under the caret. Rebuilds only happen when the
 * section set changes or no editor has focus.
 */
import DOMPurify from 'dompurify';

import { rangeToOffsets, selectorFromText, resolveSelector, rectsForRange } from '../anchor/text.js';
import {
  state,
  getNoteSheet,
  ensureNoteSection,
  saveNoteSection,
  addNoteQuote,
} from '../store.js';
import { debounce, el, openModal, toast } from '../util.js';

/* ------------------------------------------------------------------ */
/* sanitizing                                                          */
/* ------------------------------------------------------------------ */

const SHEET_TAGS = [
  'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's',
  'h1', 'h2', 'h3', 'ul', 'ol', 'li',
  'a', 'blockquote', 'figure', 'figcaption',
];

let purifyHooked = false;

function cleanSheetHtml(dirty) {
  if (!purifyHooked) {
    purifyHooked = true;
    // Links in the sheet open in the browser (the app's window-open handler
    // sends http(s) targets to the OS), never navigating the app away.
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A' && node.getAttribute('href')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noreferrer noopener');
      }
    });
  }
  return DOMPurify.sanitize(dirty, {
    ALLOWED_TAGS: SHEET_TAGS,
    ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'data-quote-id'],
  });
}

/* ------------------------------------------------------------------ */
/* toolbar                                                             */
/* ------------------------------------------------------------------ */

const TOOLS = [
  { cmd: 'bold', label: 'B', title: 'Bold', css: 'font-weight: 700;' },
  { cmd: 'italic', label: 'I', title: 'Italic', css: 'font-style: italic;' },
  { cmd: 'underline', label: 'U', title: 'Underline', css: 'text-decoration: underline;' },
  { cmd: 'h1', label: 'H1', title: 'Heading' },
  { cmd: 'h2', label: 'H2', title: 'Subheading' },
  { cmd: 'bullets', label: '• List', title: 'Bullet list' },
  { cmd: 'numbered', label: '1. List', title: 'Numbered list' },
  { cmd: 'link', label: 'Link', title: 'Add a link to the selected text' },
  { cmd: 'quote', label: 'Quote', title: 'Attach the selected document passage as a linked quote' },
];

function runTool(app, host, cmd) {
  const editor = activeEditor(host) ?? currentPageEditor(host, app);
  if (cmd === 'quote') {
    if (editor) attachQuote(app, editor);
    return;
  }
  if (!editor) return;
  editor.focus();
  switch (cmd) {
    case 'bold':
    case 'italic':
    case 'underline':
      document.execCommand(cmd, false, null);
      break;
    case 'h1':
    case 'h2':
      document.execCommand('formatBlock', false, cmd);
      break;
    case 'bullets':
      document.execCommand('insertUnorderedList', false, null);
      break;
    case 'numbered':
      document.execCommand('insertOrderedList', false, null);
      break;
    case 'link':
      insertLink(editor);
      break;
    default:
      return;
  }
  scheduleSave(editor);
}

/** The focused sheet editor, if any. */
function activeEditor(host) {
  const node = host.contains(document.activeElement) ? document.activeElement : null;
  return node?.classList?.contains('sheet-editor') ? node : null;
}

/** The editor for the page currently in view (the one new notes belong to). */
function currentPageEditor(host, app) {
  const page = app.viewer?.currentPage?.() ?? null;
  const card = host.querySelector(`.sheet-section[data-page="${page ?? ''}"]`);
  return card?.querySelector('.sheet-editor') ?? host.querySelector('.sheet-editor');
}

function insertLink(editor) {
  const selection = window.getSelection();
  const saved = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  if (!saved || saved.collapsed) {
    toast('Select some text first, then add a link.');
    return;
  }
  openModal((close) => {
    const input = el('input', {
      type: 'url',
      placeholder: 'https://…',
      style: 'width: 320px; max-width: 80vw;',
    });
    const go = () => {
      const url = input.value.trim();
      close();
      if (!url) return;
      editor.focus();
      selection.removeAllRanges();
      selection.addRange(saved);
      document.execCommand('createLink', false, url);
      scheduleSave(editor);
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') go();
    });
    return el(
      'div',
      { style: 'display: flex; gap: 8px; align-items: center;' },
      input,
      el('button', { class: 'btn', text: 'Add link', onclick: go }),
      el('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: close })
    );
  });
}

/* ------------------------------------------------------------------ */
/* quotes: attach + jump                                               */
/* ------------------------------------------------------------------ */

function attachQuote(app, editor) {
  const viewer = app.viewer;
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || range.collapsed || !viewer) {
    toast('Select a passage in the document first, then attach it as a quote.');
    return;
  }
  const scope = viewer.scopeForNode(range.commonAncestorContainer);
  if (!scope) {
    toast('Select a passage in the document first, then attach it as a quote.');
    return;
  }
  let index = null;
  try {
    index = viewer.scopeIndex(scope);
  } catch {
    index = null;
  }
  if (!index) {
    toast('That passage is not readable right now.');
    return;
  }
  const { start, end } = rangeToOffsets(index, range);
  if (end - start < 3) {
    toast('Select a longer passage.');
    return;
  }
  const selector = selectorFromText(index.text, start, end);
  const text = index.text.slice(start, end).replace(/\s+/g, ' ').trim();
  const sectionId = editor.closest('.sheet-section')?.dataset.sectionId;
  const id = addNoteQuote(sectionId, { text: text.slice(0, 280), scope, selector });
  if (!id) return;

  const pageLabel = editor.closest('.sheet-section')?.querySelector('.sheet-page-label')?.textContent ?? '';
  editor.append(
    el(
      'figure',
      { class: 'note-quote', 'data-quote-id': id },
      el('blockquote', {}, `“${text.slice(0, 280)}”`),
      el('figcaption', {}, `${pageLabel} · click to jump to the passage`)
    ),
    el('p', {}, el('br'))
  );
  editor.classList.toggle('is-empty', !editor.textContent.trim());
  scheduleSave(editor);
  toast('Quote attached — click it later to jump back to the passage.');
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
  if (rects.length && scrollEl) {
    const first = rects[0];
    // rects are relative to the scope origin (the page wrap); translate to
    // the scroll container before scrolling.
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
}

/* ------------------------------------------------------------------ */
/* saving                                                              */
/* ------------------------------------------------------------------ */

/* One debounce timer per section: alternating between two sections must not
 * drop either one's save. */
const saveTimers = new Map();

function scheduleSave(editor) {
  const sectionId = editor.closest('.sheet-section')?.dataset.sectionId;
  if (!sectionId) return;
  let save = saveTimers.get(sectionId);
  if (!save) {
    save = debounce((html) => saveNoteSection(sectionId, cleanSheetHtml(html)), 700);
    saveTimers.set(sectionId, save);
  }
  save(editor.innerHTML);
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */

let scrollWired = false;
let sheetHost = null;

function currentPageOf(app) {
  try {
    return app.viewer?.currentPage?.() ?? null;
  } catch {
    return null;
  }
}

/** Move the "current page" badge without rebuilding the editors. */
function refreshCurrentBadge(host, app) {
  const page = currentPageOf(app);
  for (const card of host.querySelectorAll('.sheet-section')) {
    const isCurrent = card.dataset.page === String(page ?? '');
    card.classList.toggle('is-current', isCurrent);
    const badge = card.querySelector('.sheet-current-badge');
    if (badge) badge.hidden = !isCurrent;
  }
}

/**
 * The page in view grew a section while the reader scrolled: rebuild so
 * there is somewhere to type, unless the reader is mid-sentence.
 */
function maybeGrowForPage(host, app) {
  const page = currentPageOf(app);
  const hasCard = Boolean(host.querySelector(`.sheet-section[data-page="${page ?? ''}"]`));
  if (hasCard) {
    refreshCurrentBadge(host, app);
    return;
  }
  if (activeEditor(host)) {
    // Mid-thought: just move the badge; the new section appears on blur.
    refreshCurrentBadge(host, app);
    return;
  }
  buildSheet(host, app);
}

function buildSheet(host, app) {
  const sheet = getNoteSheet();
  if (!sheet) return;
  const viewer = app.viewer;

  // There is always somewhere to type: the section for the page in view.
  const page = currentPageOf(app);
  const label = page != null && viewer?.labelFor ? viewer.labelFor(`page:${page}`) : 'Notes';
  ensureNoteSection(page, label);

  const root = el('div', { class: 'sheet-root' });

  const toolbar = el('div', { class: 'sheet-toolbar', role: 'toolbar' });
  for (const tool of TOOLS) {
    const button = el('button', {
      class: 'sheet-tool',
      text: tool.label,
      title: tool.title,
      ...(tool.css ? { style: tool.css } : {}),
    });
    // mousedown (not click): keep the caret where it is in the editor.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => runTool(app, host, tool.cmd));
    toolbar.append(button);
  }
  root.append(toolbar);
  root.append(
    el('p', { class: 'sheet-hint' }, 'Notes are filed under the page you’re viewing. Select a passage in the document and hit Quote to link it.')
  );

  const sections = getNoteSheet().sections;
  for (const section of sections) {
    const card = el(
      'div',
      {
        class: `sheet-section${section.page === page ? ' is-current' : ''}`,
        'data-section-id': section.id,
        'data-page': section.page ?? '',
      },
      el(
        'div',
        { class: 'sheet-section-head' },
        el('span', { class: 'sheet-page-label', text: section.pageLabel }),
        el('span', { class: 'sheet-current-badge', text: 'current page', hidden: section.page !== page })
      )
    );
    const editor = el('div', {
      class: 'sheet-editor',
      contenteditable: 'true',
      spellcheck: 'true',
      'data-placeholder': `Notes for ${section.pageLabel}…`,
      // Re-sanitize on render: the sidecar is a plain file the user can edit.
      html: cleanSheetHtml(section.html),
    });
    editor.classList.toggle('is-empty', !editor.textContent.trim());
    editor.addEventListener('input', () => {
      editor.classList.toggle('is-empty', !editor.textContent.trim());
      scheduleSave(editor);
    });
    editor.addEventListener('blur', () => {
      saveNoteSection(section.id, cleanSheetHtml(editor.innerHTML));
      // The reader may have scrolled to a fresh page while typing.
      maybeGrowForPage(host, app);
    });
    card.append(editor);
    root.append(card);
  }

  host.replaceChildren(root);
  host.dataset.sheetIds = sections.map((section) => section.id).join(',');
  host.dataset.sheetDoc = state.doc?.libraryId ?? '';

  const current = root.querySelector('.sheet-section.is-current .sheet-editor');
  current?.scrollIntoView({ block: 'nearest' });

  if (!scrollWired) {
    scrollWired = true;
    const scrollEl = document.getElementById('viewer-scroll');
    let timer = null;
    scrollEl?.addEventListener(
      'scroll',
      () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (sheetHost && state.tab === 'notes') maybeGrowForPage(sheetHost, app);
        }, 450);
      },
      { passive: true }
    );
  }
}

export function renderNoteSheet(host, app) {
  sheetHost = host;
  const sheet = getNoteSheet();
  if (!sheet || !state.doc) {
    host.replaceChildren();
    return;
  }

  // Clicks on quote figures jump to the passage. Attached once: the host
  // element itself survives rebuilds.
  if (!host.dataset.quotesWired) {
    host.dataset.quotesWired = '1';
    host.addEventListener('click', (event) => {
      const figure = event.target.closest('.note-quote');
      if (!figure || !host.contains(figure)) return;
      const quoteId = figure.dataset.quoteId;
      const quote = getNoteSheet()?.sections.flatMap((section) => section.quotes).find((item) => item.id === quoteId);
      if (quote) jumpToQuote(app, quote);
    });
  }

  const ids = sheet.sections.map((section) => section.id).join(',');
  const sameDoc = host.dataset.sheetDoc !== undefined && host.dataset.sheetDoc === (state.doc?.libraryId ?? '');
  const focused = Boolean(activeEditor(host));
  if (!sameDoc) {
    // Section ids are per-document; drop pending saves for the old one.
    // (A pending timer that fires late looks its section up in the new
    // document's sheet and no-ops, but there is no reason to keep it.)
    saveTimers.clear();
  }
  if (!sameDoc || host.dataset.sheetIds !== ids || !host.firstChild) {
    // Our own autosave (or any unrelated store emit) must not rebuild the
    // editors from under the caret. When the reader is mid-edit we do not
    // touch the DOM at all; the blur handler picks up new sections.
    if (focused && sameDoc) return;
    buildSheet(host, app);
    return;
  }
  if (!focused) refreshCurrentBadge(host, app);
}
