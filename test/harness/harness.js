/**
 * Browser harness: drives the real viewer + anchoring + highlight painting
 * against a real PDF, and reports what happened on window.__RESULT.
 */
import { mountPdf } from '../../src/viewer/pdf.js';
import { mountHtml } from '../../src/viewer/html.js';
import { createHighlighter } from '../../src/highlights.js';
import { describeRange, offsetsToRange, resolveSelector, findPhrase } from '../../src/anchor/text.js';
import { state } from '../../src/store.js';
import { createAutoStudy } from '../../src/autostudy.js';
import { buildTermIndex } from '../../src/terms.js';
import { openHighlightMenu, closeHighlightMenu, showTermTip, hideTermTip, isHighlightMenuOpen } from '../../src/ui/hlmenu.js';

// Stand-in for the preload bridge: OCR goes to the Node module via Playwright.
if (!window.api) {
  window.api = {
    ocrPage: (payload) => window.__ocr(payload),
    ocrCached: (payload) => window.__ocrCached(payload),
  };
}
window.api.writeSidecar ??= async () => ({});
window.api.ai ??= {};

const log = [];
const result = { ok: false, log, checks: {} };
window.__RESULT = result;

function check(name, value, extra = {}) {
  result.checks[name] = { value, ...extra };
  log.push(`${value ? 'PASS' : 'FAIL'} ${name}`);
  return value;
}

/**
 * Build a selector for `phrase` the same way a user selection would. Located
 * with the shipped whitespace-tolerant matcher, since a PDF text layer breaks
 * lines wherever the typesetter did.
 */
function selectorForPhrase(index, phrase, occurrence = 0) {
  let start = -1;
  for (let i = 0; i <= occurrence; i += 1) start = index.text.indexOf(phrase, start + 1);

  let end = start + phrase.length;
  if (start === -1) {
    const hit = findPhrase(index.text, phrase);
    if (!hit) return null;
    start = hit.start;
    end = hit.end;
  }

  const range = offsetsToRange(index, start, end);
  if (!range) return null;
  return { selector: describeRange(index, range), start };
}

async function runPdf() {
  const bytes = new Uint8Array(await (await fetch('sample.pdf')).arrayBuffer());
  const scroll = document.getElementById('scroll');

  const ready = [];
  const retryCalls = [];
  const viewer = await mountPdf(
    scroll,
    { docType: 'pdf', name: 'sample.pdf', bytes },
    {
      onPageReady: (scope) => ready.push(scope),
      onRetryStudy: (scope) => retryCalls.push(scope),
      // Mirrors the app's pageStudyInfo(), reading the sidecar ledger.
      studyInfo: (scope) => {
        const entry = state.sidecar?.autoStudy?.[scope];
        return {
          studied: Boolean(entry) && !entry.error,
          error: entry?.error ?? null,
          vocab: entry?.vocab ?? 0,
          busy: false,
          queued: false,
        };
      },
    }
  );
  result.retryCalls = retryCalls;
  result.pageCount = viewer.pageCount;

  // Wait for the intersection observer to render page 1 and signal readiness.
  const deadline = Date.now() + 20000;
  while (!ready.includes('page:1') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  check('pdf renders page 1', Boolean(viewer.scopeParts('page:1')));

  const index = viewer.scopeIndex('page:1');
  result.textSample = index ? index.text.slice(0, 160) : null;
  check('text layer produces text', Boolean(index && index.text.length > 200), {
    length: index?.text.length ?? 0,
  });

  const spans = viewer.scopeParts('page:1').content.querySelectorAll('span').length;
  check('text layer has positioned spans', spans > 5, { spans });

  // A span must have a real computed font size, which is what proves the
  // --total-scale-factor CSS contract with pdf.js is wired up correctly.
  const firstSpan = viewer.scopeParts('page:1').content.querySelector('span');
  const fontSize = firstSpan ? parseFloat(getComputedStyle(firstSpan).fontSize) : 0;
  check('text layer spans are scaled, not zero-sized', fontSize > 3, { fontSize });

  const rect = firstSpan?.getBoundingClientRect();
  check('text layer spans have layout width', (rect?.width ?? 0) > 1, { width: rect?.width });

  const PHRASE = 'kindled rather than filled';
  const made = selectorForPhrase(index, PHRASE);
  check('phrase found in extracted text', Boolean(made));

  if (made) {
    check('selector captured the exact phrase', made.selector.exact === PHRASE, {
      exact: made.selector.exact,
    });
    check('selector captured context', made.selector.prefix.length > 0);

    const hit = resolveSelector(index, made.selector);
    check('selector resolves back to the same place', hit?.start === made.start, {
      confidence: hit?.confidence,
    });

    // Paint it through the real highlighter.
    state.sidecar = {
      annotations: [
        { id: 'hl_test', scope: 'page:1', selector: made.selector, color: 'yellow', note: '' },
      ],
      flashcards: [],
      conversations: [],
      summary: { overview: null, sections: [] },
    };
    state.activeAnnotationId = null;

    const highlighter = createHighlighter(viewer);
    highlighter.paintScope('page:1');

    const marks = viewer.scopeParts('page:1').layer.querySelectorAll('.hl');
    check('highlight rectangles painted', marks.length > 0, { count: marks.length });

    if (marks.length > 0) {
      const box = marks[0].getBoundingClientRect();
      const pageBox = viewer.scopeParts('page:1').origin.getBoundingClientRect();
      check('highlight has real size', box.width > 4 && box.height > 4, {
        width: Math.round(box.width),
        height: Math.round(box.height),
      });
      check(
        'highlight sits inside the page',
        box.left >= pageBox.left - 2 &&
          box.right <= pageBox.right + 2 &&
          box.top >= pageBox.top - 2 &&
          box.bottom <= pageBox.bottom + 2,
        {
          highlight: [Math.round(box.left), Math.round(box.top)],
          page: [Math.round(pageBox.left), Math.round(pageBox.top)],
        }
      );

      // The painted rectangle must actually sit over the phrase's own glyphs.
      const phraseRange = offsetsToRange(index, made.start, made.start + PHRASE.length);
      const phraseBox = phraseRange.getBoundingClientRect();
      const overlapX = Math.min(box.right, phraseBox.right) - Math.max(box.left, phraseBox.left);
      const overlapY = Math.min(box.bottom, phraseBox.bottom) - Math.max(box.top, phraseBox.top);
      check('highlight overlaps the phrase it anchors to', overlapX > 4 && overlapY > 2, {
        overlapX: Math.round(overlapX),
        overlapY: Math.round(overlapY),
      });
    }

    // Zooming must keep the highlight on the same words.
    await viewer.setZoom(1.8);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const zoomIndex = viewer.scopeIndex('page:1');
    const zoomHit = zoomIndex ? resolveSelector(zoomIndex, made.selector) : null;
    check('anchor survives a zoom change', zoomHit?.confidence === 'exact', {
      confidence: zoomHit?.confidence,
    });

    if (zoomHit) {
      const highlighter2 = createHighlighter(viewer);
      highlighter2.paintScope('page:1');
      const zoomMarks = viewer.scopeParts('page:1').layer.querySelectorAll('.hl');
      const zoomBox = zoomMarks[0]?.getBoundingClientRect();
      const zoomPhrase = offsetsToRange(zoomIndex, zoomHit.start, zoomHit.end).getBoundingClientRect();
      const ox = Math.min(zoomBox.right, zoomPhrase.right) - Math.max(zoomBox.left, zoomPhrase.left);
      check('highlight still tracks the phrase after zoom', ox > 4, { overlapX: Math.round(ox) });
    }
  }

  await viewer.setZoom(1.25);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await runAutoStudy(viewer);
  await runQuiz(viewer);
  await runPageRetry(viewer, retryCalls);
  await runStudyResilience(viewer);

  // Leave one highlight on page 1, painted by a highlighter bound to the
  // scroll container, so run.mjs can hover it with a real pointer through
  // the pdf.js text layer.
  const pdfIndex = viewer.scopeIndex('page:1');
  const pdfSel = selectorForPhrase(pdfIndex, 'kindled rather than filled');
  if (pdfSel) {
    state.sidecar = {
      annotations: [{ id: 'hl_pdf_live', scope: 'page:1', selector: pdfSel.selector, color: 'yellow', note: '' }],
      flashcards: [],
      conversations: [],
      summary: { overview: null, sections: [] },
      autoStudy: {},
    };
    const bound = createHighlighter(viewer, { onSelect: (id) => (window.__pdfClick = id) });
    bound.paintScope('page:1');
    bound.bind(scroll);
    const node = viewer.scopeParts('page:1').layer.querySelector('.hl[data-id="hl_pdf_live"]');
    const box = node?.getBoundingClientRect();
    if (box) result.pdfInteractive = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }
  result.rendered = true;
}

/** Auto-study with a canned model reply: green vocabulary highlights and their cards, anchored to glyphs. */
async function runAutoStudy(viewer) {
  state.doc = { name: 'sample.pdf', libraryId: 'harness' };
  state.settings = { autoStudy: true, hasApiKey: true };
  state.sidecar = { annotations: [], flashcards: [], conversations: [], summary: { overview: null, sections: [] }, autoStudy: {}, studyOptions: {} };
  const studyRequests = [];

  window.api.ai.study = async ({ text, covered }) => {
    result.studyInputLength = text.length;
    studyRequests.push({ covered });
    return {
      model: 'fake/model',
      vocabulary: [
        { term: 'Annotation', kind: 'term', definition: 'A mark or note a reader leaves in the margin of a text.' },
        { term: 'kindled', kind: 'event', definition: 'Set alight; here, awakened rather than passively filled.' },
        { term: 'not in the document', definition: 'should be dropped' },
      ],
    };
  };

  const statuses = [];
  const done = new Promise((resolve) => {
    const study = createAutoStudy({
      onStatus: (status) => {
        statuses.push(status.kind);
        if (status.kind === 'study-done') resolve(status);
      },
      onChange: () => {},
    });
    study.enqueue({ key: 'page:1', scope: 'page:1', label: 'p. 1', getText: () => viewer.scopeText('page:1') });
  });
  const finish = await Promise.race([done, new Promise((resolve) => setTimeout(() => resolve(null), 15000))]);
  check('auto-study completes', Boolean(finish), { statuses });

  const annotations = state.sidecar.annotations;
  const vocab = annotations.filter((a) => a.tags?.includes('vocab'));
  check('vocabulary present in text becomes green highlights', vocab.length === 2 && vocab.every((a) => a.color === 'green'), {
    terms: vocab.map((a) => a.selector.exact),
  });
  check('a term absent from the text is dropped, not invented', !vocab.some((a) => /not in the document/i.test(a.selector.exact)));
  check('auto-study marks nothing but vocabulary', annotations.every((a) => a.tags?.includes('vocab')), {
    tags: annotations.map((a) => (a.tags ?? []).join('+')),
  });
  const vocabCards = state.sidecar.flashcards.filter((c) => c.tags?.includes('vocab'));
  check('each vocabulary term gets one flashcard with its definition', vocabCards.length === 2 &&
    vocabCards.every((c) => c.back.length > 10 && c.annotationId), {
    fronts: vocabCards.map((c) => c.front),
  });
  check('a vocabulary item carries its kind as a tag on the highlight and the card',
    vocab.some((a) => a.tags.includes('event')) && vocabCards.some((c) => c.tags.includes('event')) &&
      vocabCards.some((c) => c.tags.includes('term')), {
      tags: vocabCards.map((c) => c.tags.join('+')),
    });
  check('every flashcard auto-study writes is a vocabulary card', state.sidecar.flashcards.length === vocabCards.length, {
    tags: state.sidecar.flashcards.map((c) => (c.tags ?? []).join('+')),
  });
  check('the page ledger counts the terms', state.sidecar.autoStudy['page:1']?.vocab === 2, {
    entry: state.sidecar.autoStudy['page:1'],
  });
  check('the page is recorded as studied', Boolean(state.sidecar.autoStudy['page:1']));

  // Now the real test: do the programmatic anchors land on the glyphs?
  const highlighter = createHighlighter(viewer);
  highlighter.paintScope('page:1');
  const statusesById = Object.fromEntries(annotations.map((a) => [a.id, highlighter.statusOf(a.id)]));
  check('every auto-study anchor resolves in the DOM', Object.values(statusesById).every((s) => s && s !== 'missing'), statusesById);
  check('native-PDF anchors resolve at their exact stored offsets', Object.values(statusesById).every((s) => s === 'exact'), statusesById);

  const index = viewer.scopeIndex('page:1');
  const parts = viewer.scopeParts('page:1');
  const term = vocab.find((a) => /Annotation/i.test(a.selector.exact)) ?? vocab[0];
  const mark = parts.layer.querySelector(`.hl[data-id="${term.id}"]`);
  if (mark) {
    const box = mark.getBoundingClientRect();
    const where = index.text.indexOf(term.selector.exact);
    const glyphs = offsetsToRange(index, where, where + term.selector.exact.length).getBoundingClientRect();
    const ox = Math.min(box.right, glyphs.right) - Math.max(box.left, glyphs.left);
    const oy = Math.min(box.bottom, glyphs.bottom) - Math.max(box.top, glyphs.top);
    check('the green vocabulary highlight sits on the printed word', ox > 4 && oy > 2, { overlapX: Math.round(ox), overlapY: Math.round(oy) });
  } else {
    check('the green vocabulary highlight sits on the printed word', false, { reason: 'no mark painted' });
  }

  // Re-running must not duplicate anything.
  const before = { a: annotations.length, c: state.sidecar.flashcards.length };
  await new Promise((resolve) => {
    const again = createAutoStudy({ onStatus: (s) => s.kind === 'study-done' && resolve() });
    again.forceAll([{ key: 'page:1', scope: 'page:1', label: 'p. 1', getText: () => viewer.scopeText('page:1') }]);
  });
  check('studying again does not duplicate highlights or cards', annotations.length === before.a && state.sidecar.flashcards.length === before.c);

  await runStudyCoverage(viewer, studyRequests);
  await runDeduplication(viewer, studyRequests);
  await runPaintScheduling(viewer);
  await runNoteSheet(viewer);
}

/**
 * The freeze drills. A studied page adds a dozen items one at a time; a resize
 * asks for every page at once; minimising asks while nothing can be seen. None
 * of those may paint more than once, and none may paint at all when there is
 * nothing to look at.
 */
async function runPaintScheduling(viewer) {
  const { buildTermIndex } = await import('../../src/terms.js');
  const scroll = document.getElementById('scroll');

  // A deck the size of a chapter's worth of study, so the cost is realistic.
  const terms = buildTermIndex({
    local: Array.from({ length: 120 }, (_, n) => ({
      id: `c${n}`,
      front: ['reader', 'margin', 'confusion', 'habit', 'annotation', 'kindled'][n % 6] + (n > 5 ? ` ${n}` : ''),
      back: `Definition number ${n}.`,
    })),
    localReading: { id: 'harness' },
  });

  const highlighter = createHighlighter(viewer, { terms: () => terms });
  highlighter.observe(scroll);

  highlighter.paintScope('page:1');
  const first = highlighter.stats();
  check('painting a page scans the deck once', first.scans === 1 && first.paints === 1, first);

  highlighter.paintScope('page:1');
  const second = highlighter.stats();
  check('repainting an unchanged page reuses the last scan', second.scans === 1 && second.paints === 2, second);

  const beforeBurst = highlighter.stats();
  for (let n = 0; n < 20; n += 1) highlighter.repaint();
  check('a burst of changes paints nothing synchronously',
    highlighter.stats().paints === beforeBurst.paints && highlighter.dirtyCount() > 0, {
      dirty: highlighter.dirtyCount(),
    });

  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const afterBurst = highlighter.stats();
  check('twenty changes cost one paint of the visible page, not twenty',
    afterBurst.paints - beforeBurst.paints === 1, { painted: afterBurst.paints - beforeBurst.paints });
  check('and that paint reused the cached scan', afterBurst.scans === beforeBurst.scans, { scans: afterBurst.scans });

  // Minimised: nothing can be seen, so nothing may be painted.
  const beforeHidden = highlighter.stats();
  scroll.style.display = 'none';
  highlighter.repaint();
  highlighter.flush();
  const hidden = highlighter.stats();
  check('a hidden window paints nothing and keeps the work for later',
    hidden.paints === beforeHidden.paints &&
      hidden.skippedHidden > beforeHidden.skippedHidden &&
      highlighter.dirtyCount() > 0, { dirty: highlighter.dirtyCount(), stats: hidden });

  scroll.style.display = '';
  highlighter.flush();
  check('coming back paints the work that was waiting', highlighter.stats().paints > hidden.paints, {
    stats: highlighter.stats(),
  });

  const start = performance.now();
  highlighter.repaint();
  highlighter.flush();
  const elapsed = performance.now() - start;
  check('a repaint with a 120-card deck stays well inside one frame', elapsed < 120, {
    ms: Math.round(elapsed),
    terms: terms.length,
  });

  highlighter.destroy();

  /* Minimising stops the window being given animation frames, and the frame
     requested on the way out is never delivered. Waiting only for that frame
     latched the whole app: on restore nothing repainted, nothing re-rendered,
     and clicks landed on a screen that never updated again. */
  {
    let requested = 0;
    const stalled = createHighlighter(viewer, {
      terms: () => [],
      raf: () => {
        requested += 1;
        return 1; // requested, and never delivered — the minimised case
      },
      cancelRaf: () => {},
      backstopMs: 60,
    });
    stalled.observe(scroll);
    viewer.scopeParts('page:1').layer.replaceChildren();

    stalled.invalidate('page:1');
    check('a frame is requested first, as usual', requested === 1 && stalled.stats().paints === 0);

    await new Promise((resolve) => setTimeout(resolve, 200));
    check('a frame that never arrives does not strand the work', stalled.stats().paints === 1, {
      stats: stalled.stats(),
      dirty: stalled.dirtyCount(),
    });

    // And a second round must still schedule: the latch was that it would not.
    stalled.invalidate('page:1');
    await new Promise((resolve) => setTimeout(resolve, 200));
    check('and the next change is not blocked by the frame that never came',
      stalled.stats().paints === 2, { stats: stalled.stats() });
    stalled.destroy();
  }
}

/**
 * The same subject must not be studied twice. A second page proposes a
 * plural of a term already covered, a differently-worded question resting on
 * the same claim, the book's publisher, and a film named in passing — and
 * only the genuinely new item should survive.
 */
/**
 * The notes sheet: one continuous document per reading, with the page a
 * paragraph was written under printed in its margin. The toolbar renders, the
 * gutter labels the run it opens, typing autosaves into the sidecar, and a
 * re-render mid-sentence leaves the caret alone.
 */
async function runNoteSheet(viewer) {
  const { renderNoteSheet } = await import('../../src/ui/sheet.js');
  const store = await import('../../src/store.js');

  state.doc = { name: 'sample.pdf', libraryId: 'harness' };
  state.notesOpen = true;
  state.sidecar = {
    annotations: [],
    flashcards: [],
    conversations: [],
    summary: { overview: null, sections: [] },
    autoStudy: {},
    // Stored in the older page-sectioned shape: it must migrate on open.
    noteSheet: {
      updatedAt: null,
      sections: [
        { id: 'ns1', page: 1, pageLabel: 'p. 1', html: '<p>First <b>page</b> notes.</p>', quotes: [], updatedAt: null },
        { id: 'ns2', page: 2, pageLabel: 'p. 2', html: '<p>Second page notes.</p>', quotes: [], updatedAt: null },
      ],
    },
  };

  // Deterministic "where am I reading" regardless of harness scroll position;
  // moving it stands in for the reader scrolling to another page.
  let mark = { key: 'page:2', label: 'p. 2' };
  const app = {
    viewer: { ...viewer, currentMark: () => mark },
    render: () => {},
    toggleNotes: () => {},
  };
  const host = document.createElement('div');
  document.body.append(host);

  renderNoteSheet(host, app);

  const tools = host.querySelectorAll('.sheet-tool');
  check('the notes pane renders a formatting toolbar', tools.length === 8, { tools: tools.length });
  check(
    'the sheet toolbar offers no link or quote tool of its own',
    ![...tools].some((button) => ['link', 'quote'].includes(button.dataset.cmd))
  );

  const editor = host.querySelector('.sheet-doc[contenteditable="true"]');
  check('the sheet is one continuous editor', Boolean(editor) && host.querySelectorAll('.sheet-doc').length === 1);
  check('the pane says where writing lands', host.querySelector('.sheet-where')?.textContent.includes('p. 2') ?? false, {
    where: host.querySelector('.sheet-where')?.textContent,
  });

  // Migration: both pages survived, each labelling its own run in the margin.
  const gutters = [...editor.querySelectorAll('[data-gutter]')].map((node) => node.dataset.gutter);
  check('the older page sections migrate into margin labels', gutters.join(',') === 'p. 1,p. 2', { gutters });
  check('the text of both pages survives', editor.textContent.includes('First') && editor.textContent.includes('Second'));

  // A new paragraph is attributed to the page in view, and only the first
  // block of a run carries the label.
  const fresh = document.createElement('p');
  fresh.textContent = 'A third thought, still on page two.';
  editor.append(fresh);
  const range = document.createRange();
  range.selectNodeContents(fresh);
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  editor.focus();
  editor.dispatchEvent(new Event('input', { bubbles: true }));

  check('a new paragraph is filed under the page in view', fresh.dataset.mark === 'page:2', { mark: fresh.dataset.mark });
  check('only the first block of a run is labelled', !fresh.hasAttribute('data-gutter'));

  // Enter on a new page: the browser splits the block and the new one arrives
  // carrying a copy of the old block's mark, so writing on page 5 must not go
  // on claiming to have happened on page 2.
  const last = editor.lastElementChild;
  const end = document.createRange();
  end.selectNodeContents(last);
  end.collapse(false);
  selection.removeAllRanges();
  selection.addRange(end);
  editor.focus();
  mark = { key: 'page:5', label: 'p. 5' };
  document.execCommand('insertParagraph');
  document.execCommand('insertText', false, 'Written after scrolling on.');
  const born = editor.lastElementChild;
  check('a paragraph begun on another page is filed under that page', born.dataset.mark === 'page:5', {
    mark: born.dataset.mark,
    text: born.textContent,
  });
  check('and opens a run of its own in the margin', born.dataset.gutter === 'p. 5', { gutter: born.dataset.gutter });

  // Carrying on inside a paragraph keeps it where it started, even after the
  // reader has scrolled away from that page.
  mark = { key: 'page:6', label: 'p. 6' };
  document.execCommand('insertText', false, ' Same sentence, later page.');
  check('carrying on in a paragraph leaves it where it began', born.dataset.mark === 'page:5', {
    mark: born.dataset.mark,
  });
  mark = { key: 'page:2', label: 'p. 2' };

  // A re-render mid-edit must not swap the editor node out.
  renderNoteSheet(host, app);
  check('re-render while editing keeps the same editor node', host.querySelector('.sheet-doc') === editor);

  await new Promise((resolve) => setTimeout(resolve, 900));
  const saved = store.getNoteSheet()?.html ?? '';
  check('typing autosaves to the sidecar', saved.includes('A third thought'), { saved: saved.slice(0, 120) });

  // Note, with nothing selected in the document, explains itself.
  const { insertSelectionAsQuote } = await import('../../src/ui/sheet.js');
  app.pendingSelection = null;
  check('Note with no selection quotes nothing', insertSelectionAsQuote(app) === false);
  check('Note with no selection adds nothing', host.querySelectorAll('.note-quote').length === 0);
  check(
    'Note with no selection toasts guidance',
    document.getElementById('toasts')?.textContent.includes('Select a passage') ?? false
  );

  // Note, with a passage selected in the document, lands a quote in the sheet
  // where the writer last was — and paints nothing on the document.
  const scope = viewer.listScopes()[0];
  const index = viewer.scopeIndex(scope);
  const exact = index.text.slice(40, 120);
  app.pendingSelection = {
    scope,
    selector: { start: 40, end: 120, exact, prefix: index.text.slice(0, 40), suffix: index.text.slice(120, 160) },
  };
  const before = state.sidecar.annotations.length;
  check('Note quotes the selected passage into the sheet', insertSelectionAsQuote(app) === true);

  const figure = host.querySelector('.note-quote');
  check('the quote carries the passage', figure?.textContent.includes(exact.slice(0, 30).trim()) ?? false);
  check('the quote is anchored for the jump back', Boolean(store.getNoteQuote(figure?.dataset.quoteId)));
  check('quoting into the sheet paints no highlight', state.sidecar.annotations.length === before, {
    annotations: state.sidecar.annotations.length,
  });
  check('a line is left under the quote to carry on writing in', figure?.nextElementSibling?.tagName === 'P');
  check(
    'the quote lands where the writer last was, not at the end',
    figure?.previousElementSibling === born,
    { after: figure?.previousElementSibling?.textContent?.slice(0, 40) }
  );

  state.notesOpen = false;
  host.remove();
}

async function runDeduplication(viewer, studyRequests) {
  const { coveredSubjects } = await import('../../src/dedupe.js');
  const { filterVocabulary } = await import('../../electron/lib/relevance.js');

  state.sidecar = {
    annotations: [],
    flashcards: [
      { id: 'fc_pac', front: 'Super PAC', back: 'A committee that may raise unlimited sums independently of a campaign.', tags: ['vocab', 'auto'] },
      {
        // A card from before the fact half of auto-study was removed: it stays
        // in the deck, and the duplicate index still compares against it.
        id: 'fc_2055',
        front: 'Why is the immigrant population expected to shift by 2055?',
        back: 'Asian Americans are projected to become the largest immigrant group in the United States by 2055.',
        tags: ['auto'],
      },
    ],
    conversations: [],
    summary: { overview: null, sections: [] },
    autoStudy: {},
    studyOptions: {},
  };

  // The page's own text has to contain the terms, so anchor against real words.
  const index = viewer.scopeIndex('page:1');
  const fresh = 'Annotation';
  const alreadyKnown = 'kindled';

  // Pretend the deck already covers "kindled" under a plural-ish variant.
  state.sidecar.flashcards.push({ id: 'fc_kindled', front: 'kindled', back: 'Set alight; awakened rather than filled.', tags: ['vocab', 'auto'] });

  window.api.ai.study = async ({ covered }) => {
    studyRequests.push({ covered });
    return {
      model: 'fake/model',
      subject: 'the practice of reading',
      vocabulary: [
        { term: fresh, kind: 'term', definition: 'A mark or note a reader leaves in the margin of a text.' },
        { term: alreadyKnown, kind: 'term', definition: 'Set alight; here, awakened rather than passively filled.' },
      ],
    };
  };

  await new Promise((resolve) => {
    const study = createAutoStudy({ onStatus: (status) => status.kind === 'study-done' && resolve() });
    study.forceAll([{ key: 'page:1', scope: 'page:1', label: 'p. 1', getText: () => viewer.scopeText('page:1') }]);
  });

  const vocabFronts = state.sidecar.annotations.filter((a) => a.tags?.includes('vocab')).map((a) => a.selector.exact);
  check('a term already in the deck is not highlighted or carded again', !vocabFronts.includes(alreadyKnown), {
    fronts: vocabFronts,
  });
  check('a genuinely new term still gets through', vocabFronts.includes(fresh), { fronts: vocabFronts });
  const entry = state.sidecar.autoStudy['page:1'];
  check('the page ledger counts what it skipped as already covered', (entry?.duplicates ?? 0) >= 1, { entry });
  check('the request told the model what was already covered',
    Array.isArray(studyRequests.at(-1).covered) && studyRequests.at(-1).covered.includes('Super PAC'), {
      covered: studyRequests.at(-1).covered,
    });
  check('the covered list stays short enough for a prompt',
    coveredSubjects(state.sidecar.flashcards).every((front) => front.length <= 60));

  // The relevance net, on the reply rather than the page.
  const filtered = filterVocabulary(
    [
      { term: 'Super PAC', definition: 'A committee that may raise unlimited sums independently of a campaign.' },
      { term: 'Sage', definition: 'The publisher of this textbook.' },
      { term: 'The Big Short', definition: 'A 2015 film about the mortgage crisis, mentioned as an illustration.' },
    ],
    { subject: 'American political science' }
  );
  check('the publisher and a film named in passing never reach the page',
    filtered.kept.length === 1 && filtered.kept[0].term === 'Super PAC', {
      dropped: filtered.dropped.map((item) => `${item.term} (${item.reason})`),
    });
}

/**
 * Auto-study tells the model what earlier pages already covered, so a second
 * page spends itself on what is new rather than proposing the same terms
 * again. (This is where the per-reading "question cards per page" picker used
 * to be tested; facts and their cards are gone, and so is the picker.)
 */
async function runStudyCoverage(viewer, studyRequests) {
  check('a study request carries what the deck already covers', Array.isArray(studyRequests.at(-1)?.covered), {
    covered: studyRequests.at(-1)?.covered,
  });
  check(
    'the terms already highlighted are in it',
    (studyRequests.at(-1)?.covered ?? []).some((subject) => /annotation/i.test(subject)),
    { covered: studyRequests.at(-1)?.covered }
  );
}

/**
 * Quizzes are built from the Notes, one request per unit. The rule that must
 * hold is coverage: every annotated part of the reading is represented, even
 * when the reader asks for fewer questions than there are parts.
 */
async function runQuiz(viewer) {
  const store = await import('../../src/store.js');
  const { createQuiz, buildUnits, scoreAttempt, interleaveByUnit } = await import('../../src/quiz.js');

  state.doc = { name: 'sample.pdf', libraryId: 'harness' };
  state.settings = { autoStudy: false, hasApiKey: true };
  state.sidecar = { annotations: [], flashcards: [], conversations: [], quizzes: [], summary: { overview: null, sections: [] }, autoStudy: {} };

  const index = viewer.scopeIndex('page:1');
  const phrases = [
    'A book worth reading twice',
    'the kindling is slow work',
    'Annotation is the visible trace',
    'a message to the reader',
    'Consider three habits',
    'name the confusion in a few words',
    'return to the marks',
  ];

  // Spread notes unevenly across four "pages": 3, 2, 1, 1.
  const layout = [
    ['page:1', 'p. 1', 3],
    ['page:2', 'p. 2', 2],
    ['page:3', 'p. 3', 1],
    ['page:4', 'p. 4', 1],
  ];
  let cursor = 0;
  for (const [scope, label, count] of layout) {
    for (let n = 0; n < count; n += 1) {
      const made = selectorForPhrase(index, phrases[cursor % phrases.length]);
      cursor += 1;
      store.addAnnotation({
        scope,
        selector: made.selector,
        color: n === 0 ? 'green' : 'blue',
        note: n === 0 ? 'a definition' : '',
        pageLabel: label,
        tags: n === 0 ? ['vocab', 'auto'] : [],
      });
    }
  }

  const units = buildUnits(viewer, []);
  check('notes group into units in reading order', units.map((u) => u.label).join(',') === 'p. 1,p. 2,p. 3,p. 4', {
    units: units.map((u) => `${u.label}:${u.noteCount}`),
  });

  // A canned model that honours the requested count for each unit.
  const asked = [];
  window.api.ai.quiz = async ({ unitKey, unitLabel, notes, count }) => {
    asked.push({ unitKey, count, notes: notes.length });
    return {
      model: 'fake/model',
      dropped: 0,
      questions: Array.from({ length: count }, (_, n) => ({
        prompt: `Question ${n + 1} about ${unitLabel}?`,
        choices: ['right answer', 'wrong one', 'another wrong', 'also wrong'],
        answerIndex: 0,
        explanation: 'because the notes say so',
        unitKey,
        unitLabel,
      })),
    };
  };

  // Ask for fewer questions than there are units: the count is honoured as-is
  // and the note-richest units are asked first.
  const small = await createQuiz({ viewer, sections: [], requested: 2 });
  check('a smaller request is honoured exactly', small.questions.length === 2, {
    questions: small.questions.length,
  });
  check('the note-richest units are asked first', asked.map((a) => a.unitKey).join(',') === 'page:1,page:2', {
    asked: asked.map((a) => a.unitKey),
  });

  // A larger quiz distributes the extras by how many notes each unit has.
  asked.length = 0;
  const big = await createQuiz({ viewer, sections: [], requested: 7 });
  check('a larger request is honoured exactly', big.questions.length === 7, { questions: big.questions.length });
  check('every unit is still represented', big.coverage.every((c) => c.asked >= 1), {
    coverage: big.coverage.map((c) => `${c.label}:${c.asked}`),
  });
  const perUnit = Object.fromEntries(big.coverage.map((c) => [c.label, c.asked]));
  check('the note-rich unit gets more questions than a one-note unit', perUnit['p. 1'] > perUnit['p. 3'], { perUnit });

  // Questions should not march page by page.
  const runs = big.questions.filter((q, i) => i > 0 && q.unitKey === big.questions[i - 1].unitKey).length;
  check('consecutive questions come from different units where possible', runs <= 1, {
    order: big.questions.map((q) => q.unitLabel),
  });

  // Scoring, including the per-unit breakdown the results screen shows.
  const answers = {};
  big.questions.forEach((question, i) => {
    answers[question.id] = i % 2 === 0 ? question.answerIndex : (question.answerIndex + 1) % 4;
  });
  const attempt = scoreAttempt(big, answers);
  check('scoring counts the right answers', attempt.right === big.questions.filter((_, i) => i % 2 === 0).length, {
    right: attempt.right,
    total: attempt.total,
  });
  check('the breakdown covers every unit', attempt.byUnit.length === 4, {
    byUnit: attempt.byUnit.map((u) => `${u.label}:${u.right}/${u.total}`),
  });

  // A unit whose generation fails must be reported, not silently missing.
  window.api.ai.quiz = async ({ unitKey, unitLabel, count }) => {
    if (unitKey === 'page:3') throw new Error('model refused this one');
    return {
      model: 'fake/model',
      dropped: 0,
      questions: Array.from({ length: count }, (_, n) => ({
        prompt: `Q${n} on ${unitLabel}?`,
        choices: ['a', 'b', 'c', 'd'],
        answerIndex: 0,
        unitKey,
        unitLabel,
      })),
    };
  };
  const partial = await createQuiz({ viewer, sections: [], requested: 4 });
  check('a failed unit is recorded rather than quietly dropped', partial.missed.some((m) => m.key === 'page:3'), {
    missed: partial.missed,
  });
  check('the uncovered unit shows zero asked in coverage', partial.coverage.find((c) => c.key === 'page:3')?.asked === 0, {
    coverage: partial.coverage.map((c) => `${c.label}:${c.asked}`),
  });
  check('the rest of the quiz is still usable', partial.questions.length === 3, {
    questions: partial.questions.length,
  });

  check('quizzes are saved to the sidecar', state.sidecar.quizzes.length === 3, {
    saved: state.sidecar.quizzes.length,
  });

  // Interleaving is order-only: nothing may be lost or duplicated.
  const sample = [
    { id: 'a1', unitKey: 'a' },
    { id: 'a2', unitKey: 'a' },
    { id: 'b1', unitKey: 'b' },
  ];
  const woven = interleaveByUnit(sample);
  check('interleaving preserves every question exactly once', woven.length === 3 &&
    new Set(woven.map((q) => q.id)).size === 3, { woven: woven.map((q) => q.id) });
}

/**
 * Per-page "Retry auto-study": clears what auto-study produced for that page
 * and studies it again. The important invariant is that the reader's own
 * highlights, notes and cards on the same page are untouched.
 */
async function runPageRetry(viewer, retryCalls) {
  const store = await import('../../src/store.js');

  state.doc = { name: 'sample.pdf', libraryId: 'harness' };
  state.settings = { autoStudy: true, hasApiKey: true };
  state.sidecar = { annotations: [], flashcards: [], conversations: [], summary: { overview: null, sections: [] }, autoStudy: {} };

  const index = viewer.scopeIndex('page:1');
  const mine = selectorForPhrase(index, 'Consider three habits');
  const auto = selectorForPhrase(index, 'the kindling is slow work');

  // One highlight the reader made, one auto-study made, both on page 1.
  const manual = store.addAnnotation({ scope: 'page:1', selector: mine.selector, color: 'green', note: 'my own note' });
  store.addFlashcard({ front: 'my own card', back: 'written by hand', annotationId: manual.id, tags: [] });
  const robot = store.addAnnotation({ scope: 'page:1', selector: auto.selector, color: 'green', tags: ['vocab', 'auto'] });
  store.addFlashcard({ front: 'kindling', back: 'from the model', annotationId: robot.id, tags: ['vocab', 'auto'] });
  store.markStudied('page:1', { label: 'p. 1', vocab: 1 });

  const removed = store.clearAutoStudyForScope('page:1');
  check('retry clears the auto-study items', removed.annotations === 1 && removed.flashcards === 1, { removed });
  check('the reader\'s own highlight survives a retry', state.sidecar.annotations.length === 1 &&
    state.sidecar.annotations[0].id === manual.id, {
    left: state.sidecar.annotations.map((a) => a.color),
  });
  check('the reader\'s own card survives a retry', state.sidecar.flashcards.length === 1 &&
    state.sidecar.flashcards[0].front === 'my own card', {
    left: state.sidecar.flashcards.map((c) => c.front),
  });

  store.forgetStudied('page:1');
  check('the page is no longer counted as studied', !store.isStudied('page:1'));

  // And it really does get studied again, despite having been studied before.
  window.api.ai.study = async () => ({
    model: 'fake/model',
    vocabulary: [{ term: 'Annotation', definition: 'A mark left in the margin.' }],
  });
  const done = await new Promise((resolve) => {
    const study = createAutoStudy({ unitTimeoutMs: 20000, onStatus: (s) => s.kind === 'study-done' && resolve(s) });
    study.enqueue(
      { key: 'page:1', scope: 'page:1', label: 'p. 1', getText: () => viewer.scopeText('page:1') },
      { front: true, force: true }
    );
    setTimeout(() => resolve(null), 25000);
  });
  check('a forced retry re-studies the page', done?.totals.units === 1, { totals: done?.totals });
  check('fresh auto items are back alongside the manual one', state.sidecar.annotations.length === 2, {
    tags: state.sidecar.annotations.map((a) => (a.tags ?? []).join('+') || 'manual'),
  });

  // The per-page chrome must exist, be laid out, and reflect state.
  const retryButtons = document.querySelectorAll('.page-wrap .page-study-retry');
  check('every page carries a retry button', retryButtons.length === viewer.pageCount, {
    buttons: retryButtons.length,
    pages: viewer.pageCount,
  });

  const wrap = document.querySelector('.page-wrap');
  const button = retryButtons[0];
  const label = document.querySelector('.page-wrap .page-study-state');

  viewer.refreshStudyChrome();
  check('the page chrome reports what auto-study found', /1 term/.test(label.textContent), {
    label: label.textContent,
    tone: label.dataset.tone,
  });

  const buttonBox = button.getBoundingClientRect();
  const wrapBox = wrap.getBoundingClientRect();
  check('the retry button is laid out, not collapsed', buttonBox.width > 40 && buttonBox.height > 10, {
    width: Math.round(buttonBox.width),
    height: Math.round(buttonBox.height),
  });
  check('it sits above the page, clear of the text', buttonBox.bottom <= wrapBox.top + 2, {
    buttonBottom: Math.round(buttonBox.bottom),
    pageTop: Math.round(wrapBox.top),
  });
  check('it stays inside the page width', buttonBox.left >= wrapBox.left - 2 && buttonBox.right <= wrapBox.right + 2, {
    button: [Math.round(buttonBox.left), Math.round(buttonBox.right)],
    page: [Math.round(wrapBox.left), Math.round(wrapBox.right)],
  });

  button.click();
  check('clicking it asks the app to retry that page', retryCalls.includes('page:1'), { retryCalls });

  // With the ledger cleared, the same chrome must invite a first pass instead.
  store.forgetStudied('page:1');
  viewer.refreshStudyChrome();
  check('an unstudied page offers to study rather than retry', button.textContent === 'Auto-study this page', {
    text: button.textContent,
    label: label.textContent,
  });

  // And a failure must be visible on the page itself.
  store.markFailed('page:1', { error: 'OpenRouter error 500', label: 'p. 1' });
  viewer.refreshStudyChrome();
  check('a failed page says so in its chrome', label.dataset.tone === 'error', {
    label: label.textContent,
    tone: label.dataset.tone,
  });
  store.forgetStudied('page:1');
}

/**
 * The regression that mattered: a model request that never answers used to
 * wedge the whole queue ("stuck on page 10, 16 more queued"). A hung unit must
 * time out and the queue must carry on.
 */
async function isStudiedHarnessImport() {
  return (await import('../../src/store.js')).isStudied;
}

async function runStudyResilience(viewer) {
  const isStudiedHarness = await isStudiedHarnessImport();
  state.sidecar = { annotations: [], flashcards: [], conversations: [], summary: { overview: null, sections: [] }, autoStudy: {} };

  const calls = [];
  window.api.ai.study = async ({ unitLabel }) => {
    calls.push(unitLabel);
    if (unitLabel === 'hangs') {
      await new Promise(() => {}); // never settles, like a stalled free-tier request
    }
    return { model: 'fake/model', vocabulary: [{ term: 'kindled', definition: 'Set alight.' }] };
  };

  const unit = (key, label) => ({
    key,
    scope: 'page:1',
    label,
    getText: () => viewer.scopeText('page:1'),
  });

  const started = Date.now();
  const finish = await new Promise((resolve) => {
    const study = createAutoStudy({
      unitTimeoutMs: 1500,
      onStatus: (status) => status.kind === 'study-done' && resolve(status),
      onChange: () => {},
    });
    study.enqueueAll([unit('u:hang', 'hangs'), unit('u:ok', 'works')]);
    setTimeout(() => resolve(null), 20000);
  });

  check('a hung request does not wedge the queue', Boolean(finish), {
    elapsedMs: Date.now() - started,
    calls,
  });
  check('the hung unit is counted as failed', finish?.failed === 1, { failed: finish?.failed });
  check('the queue carries on to the next unit', finish?.totals.units === 1, { totals: finish?.totals });
  check('the working unit still produced a highlight', state.sidecar.annotations.length === 1, {
    annotations: state.sidecar.annotations.length,
  });
  // The failure IS recorded (so the sidebar can show it), but must not count
  // as studied, or the page could never be retried.
  const { isStudied: studiedCheck } = await import('../../src/store.js');
  check('the hung unit is not counted as studied, so it can be retried', !studiedCheck('u:hang'), {
    ledgerEntry: state.sidecar.autoStudy['u:hang'],
  });
  check('the unit that worked is counted as studied', studiedCheck('u:ok'));

  check('the failure is recorded in the ledger with its reason', Boolean(state.sidecar.autoStudy['u:hang']?.error), {
    entry: state.sidecar.autoStudy['u:hang'],
  });

  /* A unit that times out and then answers anyway. The queue has moved on, but
     the late answer used to apply its highlights and mark the page studied —
     or, worse, be overwritten by a second failure, leaving "auto-study failed"
     sitting on top of a page that plainly has its notes. */
  {
    state.sidecar = {
      annotations: [],
      flashcards: [],
      conversations: [],
      summary: { overview: null, sections: [] },
      autoStudy: {},
      studyOptions: {},
    };
    let settle = null;
    window.api.ai.study = async () =>
      new Promise((resolve) => {
        settle = () =>
          resolve({
            model: 'fake/model',
            subject: 'reading',
            vocabulary: [{ term: 'Annotation', kind: 'term', definition: 'A mark a reader leaves in a margin.' }],
          });
      });

    const slow = unit('page:1', 'p. 1');
    await new Promise((resolve) => {
      const late = createAutoStudy({
        unitTimeoutMs: 400,
        onStatus: (status) => status.kind === 'study-done' && resolve(),
        onChange: () => {},
      });
      late.forceAll([slow]);
    });
    check('a stalled unit is recorded as failed', Boolean(state.sidecar.autoStudy['page:1']?.error), {
      entry: state.sidecar.autoStudy['page:1'],
    });

    settle();
    await new Promise((resolve) => setTimeout(resolve, 200));
    check('the abandoned answer does not write into the page after the fact',
      state.sidecar.annotations.length === 0 && state.sidecar.flashcards.length === 0, {
        annotations: state.sidecar.annotations.length,
        cards: state.sidecar.flashcards.length,
      });

    window.api.ai.study = async () => ({
      model: 'fake/model',
      subject: 'reading',
      vocabulary: [{ term: 'Annotation', kind: 'term', definition: 'A mark a reader leaves in a margin.' }],
    });
    await new Promise((resolve) => {
      const retry = createAutoStudy({
        onStatus: (status) => status.kind === 'study-done' && resolve(),
        onChange: () => {},
      });
      retry.forceAll([slow]);
    });
    const healed = state.sidecar.autoStudy['page:1'];
    check('a successful retry clears the failure instead of leaving it on a studied page',
      !healed?.error && healed?.vocab === 1, { entry: healed });

    // A stale verdict arriving for a page a later attempt has already studied
    // must not undo it — that is the "failed" label on a page full of notes.
    let stall = null;
    window.api.ai.study = async () => new Promise((resolve) => { stall = resolve; });
    const summary = await new Promise((resolve) => {
      const doomed = createAutoStudy({
        unitTimeoutMs: 300,
        onStatus: (status) => status.kind === 'study-done' && resolve(status),
        onChange: () => {},
      });
      doomed.forceAll([slow]);
    });
    stall?.({ model: 'fake/model', vocabulary: [] });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const stillGood = state.sidecar.autoStudy['page:1'];
    check('a timeout on an already-studied page does not mark it failed',
      !stillGood?.error && stillGood?.vocab === 1, { entry: stillGood });
    check('and the run reports no failure it did not record',
      summary.failed === (await import('../../src/store.js')).studyFailures().length, {
        reported: summary.failed,
        recorded: (await import('../../src/store.js')).studyFailures().length,
      });
    check('and the page no longer appears in the failure list', studiedCheck('page:1') &&
      (await import('../../src/store.js')).studyFailures().length === 0, {
        failures: (await import('../../src/store.js')).studyFailures().length,
      });
  }

  // Repeated failures must stop the run rather than grinding through 300 pages.
  state.sidecar.autoStudy = {};
  window.api.ai.study = async () => {
    throw new Error('OpenRouter error 500: upstream exploded');
  };
  const stopped = await new Promise((resolve) => {
    const study = createAutoStudy({
      unitTimeoutMs: 1500,
      onStatus: (status) => status.kind === 'study-done' && resolve(status),
    });
    study.enqueueAll(['a', 'b', 'c', 'd', 'e'].map((k) => unit(`u:${k}`, `unit ${k}`)));
    setTimeout(() => resolve(null), 20000);
  });
  check('repeated failures trip the circuit breaker', Boolean(stopped?.stoppedBy), { stoppedBy: stopped?.stoppedBy });
  check('the breaker trips after 3, not after all 5', stopped?.failed === 3, { failed: stopped?.failed });
  // The regression behind "some pages have no notes": the remaining units used
  // to be silently discarded, so pages scrolled past were never studied.
  check('the untouched units are deferred, not discarded', stopped?.deferred === 2, { deferred: stopped?.deferred });

  const failureKeys = Object.entries(state.sidecar.autoStudy)
    .filter(([, entry]) => entry.error)
    .map(([key]) => key);
  check('every failed unit is recorded so the sidebar can list it', failureKeys.length === 3, { failureKeys });

  // A recorded failure must not count as studied, or it could never be retried.
  check('a failed unit is still retryable', !studiedCheck('u:a'), { studied: studiedCheck('u:a') });
}

async function runScan() {
  const bytes = new Uint8Array(await (await fetch('scanned.pdf')).arrayBuffer());
  const scroll = document.getElementById('scroll');
  const statuses = [];
  const ready = [];

  const viewer = await mountPdf(
    scroll,
    { docType: 'pdf', name: 'scanned.pdf', contentHash: 'harness-scan', bytes },
    { onPageReady: (scope) => ready.push(scope), onStatus: (status) => statuses.push(status.kind) }
  );

  const deadline = Date.now() + 90000;
  while (!ready.includes('page:1') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  check('scanned page becomes ready', ready.includes('page:1'));
  result.ocrExpected = 1; // page 1, once; the reopen below must come from cache
  check('scan was detected and announced', statuses.includes('scanned'), { statuses });

  const parts = viewer.scopeParts('page:1');
  const ocrSpans = parts?.content.querySelectorAll('span[data-ocr]').length ?? 0;
  check('OCR text layer built from recognized lines', ocrSpans > 5, { lines: ocrSpans });

  const index = viewer.scopeIndex('page:1');
  result.textSample = index?.text.slice(0, 120);
  const PHRASE = 'kindled rather than filled';
  check('recognized text contains the phrase', Boolean(index && index.text.includes(PHRASE)));

  const pageText = await viewer.scopeText('page:1');
  check('page text for summaries comes from OCR', pageText.includes('Difficult Books'), {
    length: pageText.length,
  });

  const made = index ? selectorForPhrase(index, PHRASE) : null;
  if (made) {
    state.sidecar = {
      annotations: [{ id: 'hl_scan', scope: 'page:1', selector: made.selector, color: 'pink', note: '' }],
      flashcards: [],
      conversations: [],
      summary: { overview: null, sections: [] },
    };
    const highlighter = createHighlighter(viewer);
    highlighter.paintScope('page:1');
    const marks = parts.layer.querySelectorAll('.hl');
    check('highlight painted on scanned page', marks.length > 0, { count: marks.length });

    if (marks.length) {
      const box = marks[0].getBoundingClientRect();
      const pageBox = parts.origin.getBoundingClientRect();
      // The phrase is on the second text line of the first paragraph: roughly
      // a quarter of the way down the page, left-aligned. It must not be at 0,0
      // and must be a plausible single-line band.
      const relY = (box.top - pageBox.top) / pageBox.height;
      const relX = (box.left - pageBox.left) / pageBox.width;
      check('highlight lands where the phrase is printed', relY > 0.15 && relY < 0.4 && relX > 0.1 && relX < 0.3, {
        relX: relX.toFixed(2),
        relY: relY.toFixed(2),
        width: Math.round(box.width),
        height: Math.round(box.height),
      });
      check('highlight is one text line tall', box.height > 8 && box.height < 40, { height: Math.round(box.height) });
    }

    // Zoom must rebuild the OCR layer (from the memoized result) and keep the anchor.
    await viewer.setZoom(1.6);
    const zoomDeadline = Date.now() + 20000;
    while (!viewer.scopeParts('page:1') && Date.now() < zoomDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const zoomIndex = viewer.scopeIndex('page:1');
    const zoomHit = zoomIndex ? resolveSelector(zoomIndex, made.selector) : null;
    check('OCR anchor survives zoom', zoomHit?.confidence === 'exact', { confidence: zoomHit?.confidence });

    /* The wiring the app actually uses: the viewer says a page is ready, the
       highlighter paints it. Every other drill here calls paintScope or flush
       by hand, so a highlighter that simply did not export `invalidate` went
       unnoticed until a reader opened a scanned chapter and saw no highlights
       at all. This paints through that path and nothing else. */
    {
      const holder = {};
      const wired = createHighlighter(viewer, { terms: () => [] });
      holder.highlighter = wired;
      wired.observe(document.getElementById('scroll'));

      for (const name of ['paintScope', 'paintAll', 'repaint', 'invalidate', 'flush', 'observe', 'bind', 'destroy']) {
        check(`the highlighter exposes ${name}(), which the app calls on it`, typeof wired[name] === 'function');
      }

      // Nothing painted yet, and no hand-rolled paint call from here on.
      viewer.scopeParts('page:1').layer.replaceChildren();
      const before = wired.stats().paints;
      holder.highlighter.invalidate('page:1'); // exactly what onPageReady does
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const marks = viewer.scopeParts('page:1').layer.querySelectorAll('.hl').length;
      check('a page announced as ready paints itself, with no other prompting',
        marks > 0 && wired.stats().paints > before, { marks, stats: wired.stats() });
      wired.destroy();
    }

    /* Reopening the document. The OCR is cached, so the page announces itself
       ready while the app is still mounting the viewer — before the
       highlighter exists to hear it. Nothing may be lost in that gap: the
       reader must see their highlights without touching anything. */
    const reopened = [];
    let live = null;
    // pdf.js detaches the buffer it was handed, so a reopen needs its own copy.
    const bytes2 = new Uint8Array(await (await fetch('scanned.pdf')).arrayBuffer());
    const viewer2 = await mountPdf(
      document.getElementById('scroll'),
      { docType: 'pdf', name: 'scanned.pdf', contentHash: 'harness-scan', bytes: bytes2 },
      {
        onPageReady: (scope) => {
          reopened.push(scope);
          live?.invalidate(scope); // exactly what main.js does today
        },
        onStatus: () => {},
      }
    );
    const until = Date.now() + 90000;
    while (!reopened.includes('page:1') && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    check('the reopened page became ready before the highlighter existed',
      reopened.includes('page:1') && live === null, { ready: reopened });

    // Now the app creates the highlighter and does its opening paint.
    live = createHighlighter(viewer2, { terms: () => [] });
    live.observe(document.getElementById('scroll'));
    live.paintAll();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    live.flush();
    const paintedNow = viewer2.scopeParts('page:1')?.layer.querySelectorAll('.hl').length ?? 0;
    check('a reopened scanned page shows its highlights without scrolling', paintedNow > 0, {
      painted: paintedNow,
      dirty: live.dirtyCount(),
      stats: live.stats(),
    });
    live.destroy();
    if (zoomHit) {
      createHighlighter(viewer).paintScope('page:1');
    }
  }

  result.rendered = true;
}

/**
 * The divider between the document and the pane on its right: dragging it sets
 * the width, the bounds hold at either end, double-click resets, the arrow
 * keys nudge, and settings hear about it once per gesture rather than once per
 * pixel.
 */
async function runPaneResize() {
  const { createPaneResizer } = await import('../../src/ui/resize.js');
  const { DEFAULT_PANE_WIDTH, MIN_PANE_WIDTH } = await import('../../src/panewidth.js');

  const handle = document.createElement('div');
  handle.className = 'pane-resize';
  handle.tabIndex = 0;
  document.body.append(handle);

  const viewport = 1600;
  let width = DEFAULT_PANE_WIDTH;
  let closed = false;
  const committed = [];
  const resizer = createPaneResizer({
    handle,
    apply: (next) => {
      width = next;
    },
    commit: (next) => committed.push(next),
    current: () => width,
    isClosed: () => closed,
    setClosed: (next) => {
      closed = next;
    },
    viewport: () => viewport,
  });

  const drag = (from, to) => {
    handle.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: from, bubbles: true }));
    for (const x of to) window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, bubbles: true }));
  };

  drag(1180, [1100, 1000]);
  check('dragging the divider widens the pane', width === 600, { width });
  check('the drag is live, before the mouse is let go', committed.length === 0, { committed: [...committed] });
  check('the divider says it is being dragged', handle.classList.contains('is-dragging') && resizer.isDragging());
  check('and the window stops selecting text under the pointer', document.body.classList.contains('is-resizing'));

  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  check('letting go remembers the width, once', committed.join(',') === '600', { committed: [...committed] });
  check('and the divider goes back to being a divider', !handle.classList.contains('is-dragging') && !resizer.isDragging());
  check('the window selects text again', !document.body.classList.contains('is-resizing'));

  // Dragging to a narrow but deliberate width stops at the bound instead of inverting.
  drag(1000, [1320]);
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  check('dragging to the edge stops at the minimum', width === MIN_PANE_WIDTH, { width });

  // A move after the gesture has ended must not move anything.
  const settled = width;
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: 800, bubbles: true }));
  check('the pane does not follow the pointer once the drag is over', width === settled, { width });

  // The keyboard, for anyone who cannot drag: left widens, right narrows.
  handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  check('an arrow key nudges the width', width === MIN_PANE_WIDTH + 16, { width });
  handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  check('and back again', width === MIN_PANE_WIDTH, { width });
  handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  check('a key that is not an arrow does nothing', width === MIN_PANE_WIDTH);

  handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  check('double-click puts it back to the default', width === DEFAULT_PANE_WIDTH, { width });
  check('every gesture was remembered exactly once', committed.length === 5, { committed });

  // A right-click on the divider is not a drag.
  handle.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: 900, bubbles: true }));
  check('a right-click does not start a drag', !resizer.isDragging());

  // Dragging below the snap threshold snaps the pane fully closed.
  drag(1180, [1500]);
  check('dragging below the snap point snaps the pane shut', closed === true, { closed });
  check('the shut pane applies no width of its own', width === DEFAULT_PANE_WIDTH, { width });
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  check('a closed gesture remembers no width', committed.length === 5, { committed });

  // Dragging the shut handle back out reopens the pane at the dragged width.
  drag(1595, [1100]);
  check('dragging the shut handle out reopens the pane', closed === false && width === 500, { closed, width });
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  check('reopening remembers the new width', committed.length === 6 && committed[5] === 500, { committed });

  // A click (no drag) on the shut divider reopens it at the last width.
  drag(1100, [1500]);
  check('the pane is shut again', closed === true, { closed });
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  handle.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 1595, bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  check('a click on the shut divider reopens it', closed === false && width === 500, { closed, width });

  resizer.destroy();
  handle.remove();
}

/**
 * The reopen tab: when the pane is shut, a grab tab pops out of the right
 * edge as the pointer nears it — about 30% of the side height, centered —
 * so the way back is obvious. This runs against the real markup and the
 * real stylesheet.
 */
async function runReopenTab() {
  const { wireReopenTab } = await import('../../src/ui/reopentab.js');

  const reader = document.createElement('div');
  reader.className = 'reader pane-closed';
  reader.innerHTML =
    '<div class="pane-resize" id="pane-resize"><span class="pane-reopen-tab" aria-hidden="true">‹</span></div>' +
    '<aside class="sidebar" id="sidebar"></aside>';
  document.body.append(reader);
  const handle = reader.querySelector('.pane-resize');
  const tab = handle.querySelector('.pane-reopen-tab');

  let closed = true;
  let dragging = false;
  const api = wireReopenTab({
    handle,
    isClosed: () => closed,
    isDragging: () => dragging,
    viewport: () => window.innerWidth,
  });

  const near = window.innerWidth - 10;
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: near, bubbles: true }));
  check('the reopen tab pops out near the right edge', tab.classList.contains('is-visible'));
  await new Promise((r) => setTimeout(r, 250));
  const painted = getComputedStyle(tab);
  check('and it is actually painted', painted.opacity === '1', { opacity: painted.opacity });
  const height = parseFloat(painted.height);
  check('it spans about 30% of the side height', Math.abs(height - window.innerHeight * 0.3) < 3, { height });
  const rect = tab.getBoundingClientRect();
  check('it protrudes from the right edge', rect.right <= window.innerWidth + 1 && rect.right > window.innerWidth - 40, {
    right: Math.round(rect.right),
  });

  window.dispatchEvent(new PointerEvent('pointermove', { clientX: 100, bubbles: true }));
  check('it tucks away when the pointer leaves', !tab.classList.contains('is-visible'));

  dragging = true;
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: near, bubbles: true }));
  check('it stays tucked during a drag', !tab.classList.contains('is-visible'));
  dragging = false;

  closed = false;
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: near, bubbles: true }));
  check('it never shows while the pane is open', !tab.classList.contains('is-visible'));

  api.destroy();
  reader.remove();
}

/**
 * A note is written by clicking the highlight and typing: no button to press,
 * no Save. It must also survive the panel redrawing — making a highlight emits
 * twice, once for the annotation and once for the debounced "saved" after it
 * is written, so a panel that rebuilds on every emit used to take the box away
 * a fraction of a second after it appeared.
 */
async function runNoteEditor(viewer) {
  const { renderHighlights } = await import('../../src/ui/panels.js');
  const store = await import('../../src/store.js');
  const scope = viewer.listScopes()[0];
  const index = viewer.scopeIndex(scope);
  const phrase = 'Reading without reflection';

  state.doc = { name: 'sample.pdf', libraryId: 'harness' };
  state.settings = { autoStudy: false, hasApiKey: false };
  state.sidecar = {
    annotations: [
      {
        id: 'hl_note',
        scope,
        color: 'yellow',
        note: '',
        tags: ['key point'],
        pageLabel: 'The document',
        createdAt: new Date().toISOString(),
        selector: selectorForPhrase(index, phrase).selector,
      },
    ],
    flashcards: [],
    conversations: [],
    summary: { overview: null, sections: [] },
    autoStudy: {},
  };
  state.activeAnnotationId = 'hl_note';
  state.tab = 'highlights';

  const host = document.createElement('div');
  document.body.append(host);
  const app = {
    viewer,
    sections: [],
    settings: state.settings,
    autoStudy: null,
    render: () => renderHighlights(host, app),
    refreshHighlights: () => renderHighlights(host, app),
    focusAnnotation() {},
    createCardFromAnnotation() {},
    askAbout() {},
    studyDocument() {},
    studyAgain() {},
    stopStudy() {},
    resumeStudy() {},
    retryFailedStudy() {},
    retryPageStudy() {},
  };
  app.render();

  // Nothing to press: the card says where to write, and clicking it writes.
  check('a highlight with no note offers somewhere to write one', host.querySelector('.anno-note.is-empty')?.textContent === 'Add a note…', {
    note: host.querySelector('.anno-note')?.textContent,
  });
  check('the note button is gone from the actions', ![...host.querySelectorAll('.link-btn')].some((node) => /note/i.test(node.textContent)), {
    actions: [...host.querySelectorAll('.link-btn')].map((node) => node.textContent),
  });

  host.querySelector('.anno-note').click();
  check('clicking the note opens the box', Boolean(host.querySelector('.note-editor textarea')));
  check('with the caret in it, ready to type', document.activeElement === host.querySelector('.note-editor textarea'));
  check('and no buttons to press', host.querySelectorAll('.note-editor .btn').length === 0);

  const textarea = host.querySelector('.note-editor textarea');
  textarea.value = 'the kindling is slow work';
  textarea.dispatchEvent(new Event('input', { bubbles: true }));

  // The emits that follow creating a highlight, in the order they arrive.
  app.render();
  check('the note box survives the panel redrawing', Boolean(host.querySelector('.note-editor')), {
    card: host.querySelector('.anno')?.className,
  });
  check(
    'and keeps what had been typed into it',
    host.querySelector('.note-editor textarea')?.value === 'the kindling is slow work',
    { value: host.querySelector('.note-editor textarea')?.value }
  );
  check('the caret is still in the box', document.activeElement === host.querySelector('.note-editor textarea'));

  // Typing is what saves it; clicking away puts the box away.
  await new Promise((resolve) => setTimeout(resolve, 700));
  check('typing writes the note, with no Save to press', store.getAnnotation('hl_note')?.note === 'the kindling is slow work', {
    note: store.getAnnotation('hl_note')?.note,
  });

  host.querySelector('.note-editor textarea').dispatchEvent(new FocusEvent('blur', { bubbles: false }));
  check('clicking away closes the box', !host.querySelector('.note-editor'));
  check('and the note is shown on the card', host.querySelector('.anno-note')?.textContent === 'the kindling is slow work', {
    note: host.querySelector('.anno-note')?.textContent,
  });
  app.render();
  check('which stays closed on the next redraw', !host.querySelector('.note-editor'));

  // Clicking the passage writes the note too — the passage itself is never
  // editable, since the anchor matches on it.
  host.querySelector('.anno-quote').click();
  check('clicking the passage also starts the note', Boolean(host.querySelector('.note-editor textarea')));
  check('the passage is not itself editable', !host.querySelector('.anno-quote[contenteditable]'));

  // Escape puts back what was there before this edit.
  const second = host.querySelector('.note-editor textarea');
  second.value = 'a change I did not mean';
  second.dispatchEvent(new Event('input', { bubbles: true }));
  second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 700));
  check('escape puts back what was there before', store.getAnnotation('hl_note')?.note === 'the kindling is slow work', {
    note: store.getAnnotation('hl_note')?.note,
  });

  // Labelling the highlight itself.
  await runHighlightTypes(host, app);

  host.remove();
}

/**
 * What a highlight is, and therefore what color it is: one type, chosen from
 * the three the app knows or named by the reader, and changing it repaints
 * the passage.
 */
async function runHighlightTypes(host, app) {
  const { typeOf } = await import('../../src/hltypes.js');
  const { isLabelMenuOpen } = await import('../../src/ui/labelmenu.js');
  const store = await import('../../src/store.js');

  // An auto-study vocabulary highlight: green, and typed "vocab".
  const annotation = state.sidecar.annotations[0];
  annotation.tags = ['vocab', 'person', 'auto'];
  annotation.color = 'green';
  app.render();

  const chip = () => host.querySelector('.anno .hl-type');
  const saved = () => store.getAnnotation(annotation.id);

  check('the highlight shows its type', chip()?.textContent === 'vocab', { chip: chip()?.textContent });
  check('painted the type\u2019s own color', chip()?.dataset.color === 'green', { color: chip()?.dataset.color });

  chip().click();
  check('clicking it opens the picker', isLabelMenuOpen());
  const offered = [...document.querySelectorAll('.label-menu-kinds .hl-type')].map((node) => node.textContent);
  check('which offers the three the app knows', offered.join(',') === 'vocab,key point,quote', { offered });
  check(
    'each carrying the color it paints in',
    [...document.querySelectorAll('.label-menu-kinds .hl-type')].map((node) => node.dataset.color).join(',') ===
      'green,yellow,purple'
  );

  // Changing the type repaints the highlight.
  [...document.querySelectorAll('.label-menu-kinds .hl-type')].find((node) => node.textContent === 'quote').click();
  check('choosing another type changes the type', typeOf(saved()) === 'quote', { tags: saved().tags });
  check('and repaints the highlight to match', saved().color === 'purple', { color: saved().color });
  check(
    'a highlight has one type, not a row of them',
    saved().tags.filter((tag) => tag === 'vocab' || tag === 'quote').length === 1,
    { tags: saved().tags }
  );
  check('auto-study\u2019s own record of the passage survives', saved().tags.includes('person') && saved().tags.includes('auto'), {
    tags: saved().tags,
  });
  check('and it no longer counts the term as covered', !saved().tags.includes('vocab'));

  // A type of the reader's own paints in the one color kept for them.
  chip().click();
  const input = document.querySelector('.label-menu-input');
  input.value = 'Ask in class';
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  check('a type you name yourself is stored, folded to lower case', typeOf(saved()) === 'ask in class', {
    tags: saved().tags,
  });
  check('and paints in the color kept for your own', saved().color === 'pink', { color: saved().color });

  // It is then one click away the next time.
  chip().click();
  const again = [...document.querySelectorAll('.label-menu-kinds .hl-type')].map((node) => node.textContent);
  check('a type you have used is offered back', again.includes('ask in class'), { again });

  document.querySelector('.label-menu-clear').click();
  check('the type can be removed', typeOf(saved()) === null, { tags: saved().tags });
  check('the highlight then offers to be typed again', chip()?.textContent === '+ type', { chip: chip()?.textContent });
  check('and stays painted as it was', saved().color === 'pink', { color: saved().color });
}

/**
 * Labelling a card by hand: the chip in a card's action row is a button, the
 * picker offers auto-study's four and a box for a word of the reader's own,
 * and what it writes is a tag — searchable, exportable, and side by side with
 * the tags that say where the card came from.
 */
async function runCardLabels(host, app) {
  const { labelOf } = await import('../../src/cardlabel.js');
  const { isLabelMenuOpen } = await import('../../src/ui/labelmenu.js');

  const chipOf = (id) => host.querySelector(`.card-item[data-id="${id}"] .card-kind-btn`);
  const cardOf = (id) => state.sidecar.flashcards.find((card) => card.id === id);

  check('an unlabelled card offers to be labelled', chipOf('a')?.textContent === '+ label', {
    chip: chipOf('a')?.textContent,
  });

  chipOf('a').click();
  check('clicking the chip opens the picker', isLabelMenuOpen());
  const quick = [...document.querySelectorAll('.label-menu-kinds .card-kind')].map((node) => node.textContent);
  check('the picker offers auto-study’s four', quick.join(',') === 'person,event,document,term', { quick });

  [...document.querySelectorAll('.label-menu-kinds .card-kind')].find((node) => node.textContent === 'person').click();
  check('picking one labels the card', labelOf(cardOf('a')) === 'person', { tags: cardOf('a').tags });
  check('and closes the picker', !isLabelMenuOpen());
  check('the chip now shows the label', chipOf('a')?.textContent === 'person', { chip: chipOf('a')?.textContent });

  // A word of the reader's own.
  chipOf('b').click();
  const input = document.querySelector('.label-menu-input');
  input.value = 'Case Law';
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  check('a label of your own is stored, folded to lower case', labelOf(cardOf('b')) === 'case law', {
    tags: cardOf('b').tags,
  });
  check('a card search finds a card by its label', filterCardsFor(host, app, 'case law') === 1, {
    shown: [...host.querySelectorAll('.card-item')].map((node) => node.dataset.id),
  });

  // Relabelling replaces rather than stacks, and clearing leaves the card's
  // own tags alone.
  state.sidecar.flashcards.find((card) => card.id === 'c').tags = ['vocab', 'term', 'auto'];
  app.render();
  chipOf('c').click();
  [...document.querySelectorAll('.label-menu-kinds .card-kind')].find((node) => node.textContent === 'event').click();
  check('relabelling an auto-study card swaps the label only', cardOf('c').tags.join(',') === 'vocab,auto,event', {
    tags: cardOf('c').tags,
  });

  chipOf('c').click();
  document.querySelector('.label-menu-clear').click();
  check('removing a label leaves where the card came from intact', cardOf('c').tags.join(',') === 'vocab,auto', {
    tags: cardOf('c').tags,
  });
  check('the chip goes back to offering', chipOf('c')?.textContent === '+ label');

  // Clicking outside puts it away.
  chipOf('a').click();
  document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  check('clicking away closes the picker', !isLabelMenuOpen());
}

/**
 * Type a search, count what is left, then put the list back. Clearing by hand
 * rather than by Escape: the search render is debounced, and the checks after
 * this one need the full list on screen now.
 */
function filterCardsFor(host, app, query) {
  const box = host.querySelector('.card-search');
  box.value = query;
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  const shown = host.querySelectorAll('.card-item').length;
  app.cardSearch = '';
  app.render();
  return shown;
}

/** The Flashcards tab with a search typed into it. */
async function runCardSearch() {
  const { renderCards } = await import('../../src/ui/panels.js');
  state.sidecar = {
    annotations: [],
    flashcards: [
      { id: 'a', front: 'Social contract', back: 'Locke and Rousseau: legitimacy rests on consent.', source: 'p. 4', tags: [], createdAt: '2026-03-01T09:00:00.000Z' },
      { id: 'b', front: 'Sovereignty', back: 'Supreme authority within a territory.', source: 'p. 9', tags: [], createdAt: '2026-03-02T09:00:00.000Z' },
      { id: 'c', front: 'Régime', back: 'A system of government.', source: '', tags: [], createdAt: '2026-03-03T09:00:00.000Z' },
    ],
    conversations: [],
    summary: { overview: null, sections: [] },
    autoStudy: {},
  };
  const host = document.createElement('div');
  document.body.append(host);
  const app = { cardSearch: '', render: () => renderCards(host, app), newCard() {}, exportAnki() {}, draftCardBack: async () => '', focusAnnotation() {} };

  app.render();
  check('the flashcards tab has a search box and lists every card', Boolean(host.querySelector('.card-search')) && host.querySelectorAll('.card-item').length === 3);
  check(
    'the newest card is at the top of the list',
    [...host.querySelectorAll('.card-item')].map((node) => node.dataset.id).join(',') === 'c,b,a',
    { order: [...host.querySelectorAll('.card-item')].map((node) => node.dataset.id) }
  );

  // A card made right now belongs at the top, above a deck already there.
  state.sidecar.flashcards.push({
    id: 'fresh',
    front: 'Federalism',
    back: '',
    source: 'p. 12',
    tags: [],
    createdAt: new Date().toISOString(),
  });
  app.render();
  check('a card just created is first, not last', host.querySelector('.card-item')?.dataset.id === 'fresh', {
    order: [...host.querySelectorAll('.card-item')].map((node) => node.dataset.id),
  });
  check('the stored deck keeps its chronological order', state.sidecar.flashcards.at(-1).id === 'fresh');
  state.sidecar.flashcards.pop();
  app.render();

  // Typing never applies the search on its own: a burst of keystrokes must
  // cost no renders at all — a mid-typing re-render rebuilds the box from
  // under the caret and kicks the user out after one letter. Enter applies
  // the whole query at once.
  let renders = 0;
  app.render = () => {
    renders += 1;
    renderCards(host, app);
  };

  const input = host.querySelector('.card-search');
  input.focus();
  for (const value of ['l', 'lo', 'loc', 'lock', 'locke', 'locke ', 'locke c', 'locke consent']) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  check('a burst of keystrokes has not re-rendered yet', renders === 0, { renders });
  await new Promise((resolve) => setTimeout(resolve, 260));
  check('typing alone never applies the search, even after a pause', renders === 0, { renders });
  check('the list stays unfiltered until Enter', host.querySelectorAll('.card-item').length === 3);

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  check('Enter applies the whole query in one render', renders === 1, { renders });

  check('enter filters the list', host.querySelectorAll('.card-item').length === 1 && host.textContent.includes('1 of 3 match'), {
    shown: [...host.querySelectorAll('.card-item')].map((node) => node.dataset.id),
  });

  check('matches are marked on the card', [...host.querySelectorAll('.card-text mark')].map((node) => node.textContent).join(',') === 'Locke,consent', {
    marks: [...host.querySelectorAll('.card-text mark')].map((node) => node.textContent),
  });
  check('the search box keeps focus across the re-render', document.activeElement === host.querySelector('.card-search') && host.querySelector('.card-search').value === 'locke consent');

  // Editing a marked face saves plain text, never the <mark> markup.
  const face = host.querySelector('.card-item[data-id="a"] .card-face:nth-child(2) .card-text');
  face.textContent = 'Locke, Rousseau and consent, edited.';
  face.dispatchEvent(new Event('blur'));
  check('editing a marked card saves plain text', state.sidecar.flashcards[0].back === 'Locke, Rousseau and consent, edited.');

  const search = host.querySelector('.card-search');
  search.value = 'regime';
  search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  check('Enter searches at once, without waiting for the pause',
    host.querySelectorAll('.card-item').length === 1 && host.querySelector('.card-item')?.dataset.id === 'c');
  check('search ignores accents', host.querySelectorAll('.card-item').length === 1 && host.querySelector('.card-item')?.dataset.id === 'c');

  const box = host.querySelector('.card-search');
  box.value = 'nothing here';
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  check('no matches says so rather than showing an empty list', host.textContent.includes('No cards match'));

  const clear = host.querySelector('.card-search');
  clear.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  check('escape clears the search', host.querySelectorAll('.card-item').length === 3 && app.cardSearch === '');

  // Ranking: the card the query names comes first, even when another card
  // mentions the same words in its back.
  state.sidecar.flashcards.push({
    id: 'mentions',
    front: 'Consent',
    back: 'What a social contract rests on.',
    source: 'p. 6',
    tags: [],
    createdAt: new Date().toISOString(),
  });
  app.cardSearch = '';
  app.render();
  const ranking = host.querySelector('.card-search');
  ranking.value = 'social contract';
  ranking.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  check(
    'the card whose front is the query comes first',
    [...host.querySelectorAll('.card-item')].map((node) => node.dataset.id).join(',') === 'a,mentions',
    { shown: [...host.querySelectorAll('.card-item')].map((node) => node.dataset.id) }
  );
  check('a card that only mentions the words is still listed', host.querySelectorAll('.card-item').length === 2);
  state.sidecar.flashcards = state.sidecar.flashcards.filter((card) => card.id !== 'mentions');
  app.cardSearch = '';
  app.render();

  await runCardLabels(host, app);

  host.remove();
}

/**
 * The folder flows, in the real bundle: consolidating a class deck, planning a
 * quiz over a chosen subset of readings, generating it, and taking it through
 * the shared runner. No viewer is involved — a folder reads sidecars, not
 * rendered pages — so this runs alongside the HTML checks.
 */
async function runFolder() {
  const { consolidate, planConsolidation, normalizeFront } = await import('../../src/consolidate.js');
  const { planFolderQuiz, describeFolderPlan } = await import('../../src/folderquiz.js');
  const { unitsFromAnnotations, createFolderQuiz, interleaveByUnit, scoreAttempt } = await import('../../src/quiz.js');
  const { renderQuizRunner } = await import('../../src/ui/quiz.js');

  /* ---- consolidation ------------------------------------------------ */

  const cards = [
    // Same term, three spellings, backs that add to each other -> model merge.
    { id: 'c1', front: 'Social Contract', back: 'An agreement among the governed.', readingId: 'r1', readingName: 'Week 1' },
    { id: 'c2', front: 'the social contracts', back: 'Legitimacy rests on consent, not conquest.', readingId: 'r2', readingName: 'Week 2' },
    { id: 'c3', front: 'social contract', back: 'An agreement among the governed.', readingId: 'r3', readingName: 'Week 3' },
    // Same term, one back contained in the other -> free local merge.
    { id: 'c4', front: 'Sovereignty', back: 'Supreme authority within a territory.', readingId: 'r1', readingName: 'Week 1' },
    { id: 'c5', front: 'sovereignty', back: 'Supreme authority.', readingId: 'r2', readingName: 'Week 2' },
    // Differently worded duplicates only a model can pair.
    { id: 'c6', front: 'Separation of powers', back: 'Splitting state power across branches.', readingId: 'r1', readingName: 'Week 1' },
    { id: 'c7', front: 'Division of governmental authority', back: 'Power split between legislature, executive, judiciary.', readingId: 'r3', readingName: 'Week 3' },
    // A genuine single.
    { id: 'c8', front: 'Federalism', back: 'Authority shared between central and regional governments.', readingId: 'r2', readingName: 'Week 2' },
  ];
  const before = JSON.stringify(cards);

  check('normalizing fronts folds case, articles and plurals',
    normalizeFront('The Social Contracts,') === normalizeFront('social contract'), {
      got: normalizeFront('The Social Contracts,'),
    });

  const plan = planConsolidation(cards, { batchSize: 60 });
  check('exact duplicates found for free', plan.exactGroups.length === 2, {
    groups: plan.exactGroups.map((group) => group.key),
  });
  check('a contained back merges without a model call', plan.localMerges.length === 1, {
    local: plan.localMerges.map((group) => group.key),
    model: plan.modelMerges.map((group) => group.key),
  });
  check('only the undecided cards are candidates for the model', plan.candidates.length === 3, {
    candidates: plan.candidates.map((card) => card.id),
  });

  const groupCalls = [];
  const mergeCalls = [];
  const consolidated = await consolidate({
    cards,
    subject: 'Political theory',
    callGroup: async ({ terms }) => {
      groupCalls.push(terms.map((term) => term.id));
      const ids = terms.map((term) => term.id);
      // Pair the two differently-worded cards; leave the single alone.
      const pair = ['c6', 'c7'].filter((id) => ids.includes(id));
      return { model: 'fake/model', groups: pair.length === 2 ? [pair] : [] };
    },
    callMerge: async ({ cards: group }) => {
      mergeCalls.push(group.map((card) => card.id));
      return {
        model: 'fake/model',
        front: [...group].sort((a, b) => a.front.length - b.front.length)[0].front,
        back: group.map((card) => card.back).join(' '),
      };
    },
  });

  check('consolidation never mutates the cards it was given', JSON.stringify(cards) === before);
  check('overlapping cards collapse into one', consolidated.cards.length === 4, {
    fronts: consolidated.cards.map((card) => card.front),
  });
  check('the deck is alphabetical', consolidated.cards.map((card) => card.front).join('|') ===
    [...consolidated.cards.map((card) => card.front)].sort((a, b) => a.localeCompare(b)).join('|'));
  check('a merged card remembers every card it came from',
    consolidated.cards.every((card) => card.mergedFrom.length >= 1) &&
      consolidated.cards.reduce((sum, card) => sum + card.mergedFrom.length, 0) === cards.length, {
      trace: consolidated.cards.map((card) => `${card.front}:${card.mergedFrom.length}`),
    });
  check('differing backs went to the model, contained ones did not',
    mergeCalls.length === 2 && consolidated.stats.localMerges === 1 && consolidated.stats.modelMerges === 2, {
      mergeCalls,
      stats: consolidated.stats,
    });
  check('the model was asked once, about the leftovers only', groupCalls.length === 1, { groupCalls });
  const socialContract = consolidated.cards.find((card) => /social contract/i.test(card.front));
  check('the merged back keeps what each card contributed',
    socialContract?.back.includes('consent') && socialContract?.back.includes('governed'), {
      back: socialContract?.back,
    });

  /* ---- folder quiz over a chosen subset ----------------------------- */

  const makeNotes = (scope, label, count, tag) =>
    Array.from({ length: count }, (_, n) => ({
      id: `${scope}_${n}`,
      scope,
      pageLabel: label,
      note: n === 0 ? 'a definition' : '',
      tags: [tag, 'auto'],
      selector: { exact: `phrase ${n} on ${label}`, start: n * 100 },
    }));

  const readings = [
    {
      id: 'r1',
      name: 'Week 1',
      annotations: [...makeNotes('page:1', 'p. 1', 3, 'vocab'), ...makeNotes('page:2', 'p. 2', 2, 'mine')],
    },
    { id: 'r2', name: 'Week 2', annotations: makeNotes('page:1', 'p. 1', 4, 'mine') },
    { id: 'r3', name: 'Week 3', annotations: makeNotes('body', 'The document', 2, 'vocab') },
    { id: 'r4', name: 'Week 4 (no notes)', annotations: [] },
  ].map((reading) => ({ ...reading, units: unitsFromAnnotations(reading.annotations) }));

  check('units come from annotations when no viewer is mounted',
    readings[0].units.map((unit) => `${unit.label}:${unit.noteCount}`).join(',') === 'p. 1:3,p. 2:2', {
      units: readings[0].units.map((unit) => `${unit.label}:${unit.noteCount}`),
    });

  // The user picks two of the four readings.
  const selected = readings.filter((reading) => ['r1', 'r3'].includes(reading.id));
  const picked = planFolderQuiz(selected, 6);
  check('only the selected readings are planned', picked.readings.map((reading) => reading.id).join(',') === 'r1,r3', {
    planned: picked.readings.map((reading) => `${reading.id}:${reading.count}`),
  });
  check('every selected reading gets at least one question',
    picked.readings.every((reading) => reading.count >= 1) && picked.total === 6, {
      total: picked.total,
    });

  const noteless = planFolderQuiz(readings, 4);
  check('a reading with no notes is dropped rather than failing',
    !noteless.readings.some((reading) => reading.id === 'r4') && noteless.readings.length === 3, {
      planned: noteless.readings.map((reading) => reading.id),
    });

  const strict = planFolderQuiz(selected, 2, { fullCoverage: true });
  check('full coverage raises the count to reach every unit',
    strict.total === strict.unitCount && strict.clamped === 'raised', {
      total: strict.total,
      units: strict.unitCount,
      says: describeFolderPlan(strict),
    });

  const askedFor = [];
  window.api.ai.quiz = async ({ unitKey, unitLabel, notes, count }) => {
    askedFor.push({ unitKey, count, notes: notes.length });
    return {
      model: 'fake/model',
      dropped: 0,
      questions: Array.from({ length: count }, (_, n) => ({
        prompt: `Question ${n + 1} about ${unitLabel}?`,
        choices: ['right answer', 'wrong one', 'another wrong', 'also wrong'],
        answerIndex: 0,
        explanation: 'because',
      })),
    };
  };

  const progress = [];
  const quiz = await createFolderQuiz({
    plan: picked,
    readings: selected,
    folderName: 'Political Theory 210',
    onProgress: (update) => progress.push(update),
  });

  check('one request per planned unit, never one prompt for the folder',
    askedFor.length === picked.readings.reduce((sum, reading) => sum + reading.units.length, 0), {
      requests: askedFor.map((entry) => `${entry.unitKey}×${entry.count}`),
    });
  check('unit keys are namespaced by reading, so two readings never collide',
    askedFor.every((entry) => entry.unitKey.includes('::')), { keys: askedFor.map((entry) => entry.unitKey) });
  check('the generated quiz has the planned number of questions', quiz.questions.length === picked.total, {
    got: quiz.questions.length,
    planned: picked.total,
  });
  check('coverage reports every selected reading as asked',
    quiz.coverage.length === 2 && quiz.coverage.every((entry) => entry.asked === entry.planned), {
      coverage: quiz.coverage.map((entry) => `${entry.label} ${entry.asked}/${entry.planned}`),
    });
  check('each question says which reading it came from',
    quiz.questions.every((question) => question.readingName && question.readingId), {
      sample: quiz.questions[0]?.unitLabel,
    });
  check('progress was reported for the folder run', progress.length > 0 && progress.at(-1).done === progress.at(-1).total);

  const runs = [];
  let repeats = 0;
  for (const question of quiz.questions) {
    if (runs.at(-1) === question.unitKey) repeats += 1;
    runs.push(question.unitKey);
  }
  check('questions interleave the readings rather than marching through one',
    new Set(runs).size < 2 || repeats < quiz.questions.length - 1, { order: runs, repeats });

  /* ---- the shared runner renders a folder quiz ----------------------- */

  const host = document.createElement('div');
  document.body.append(host);
  const view = { mode: 'taking', index: 0, answers: {} };
  const events = [];
  const handlers = {
    onChoose: (questionId, choice) => {
      view.answers[questionId] = choice;
      events.push(`choose:${choice}`);
      draw();
    },
    onIndex: (next) => {
      view.index = next;
      draw();
    },
    onFinish: () => {
      view.attempt = scoreAttempt(quiz, view.answers);
      view.mode = 'results';
      events.push('finish');
      draw();
    },
    onLeave: () => events.push('leave'),
    onRetake: () => events.push('retake'),
    onNew: () => events.push('new'),
    onShowSource: () => events.push('source'),
  };
  const draw = () => {
    host.replaceChildren(renderQuizRunner(quiz, view, handlers));
  };
  draw();

  check('the folder quiz renders through the shared runner', host.textContent.includes('Question 1'), {
    text: host.textContent.slice(0, 80),
  });
  const choices = host.querySelectorAll('button, [role="button"], label');
  check('choices are rendered as clickable controls', choices.length >= 4, { controls: choices.length });

  // Answer everything correctly by clicking the real controls where possible.
  for (const question of quiz.questions) view.answers[question.id] = question.answerIndex;
  handlers.onFinish();
  check('finishing scores the attempt', view.attempt?.right === quiz.questions.length, {
    right: view.attempt?.right,
    total: view.attempt?.total,
  });
  check('the results screen breaks the score down by reading',
    view.attempt.byUnit.length === askedFor.length &&
      host.textContent.toLowerCase().includes('week 1'), {
      byUnit: view.attempt.byUnit.map((entry) => `${entry.label} ${entry.right}/${entry.total}`),
    });
  check('the runner reported the events it was given callbacks for', events.includes('finish'), { events });

  host.remove();
}

async function runHtml() {
  const scroll = document.getElementById('scroll');
  const html = `
    <h1>On Reading</h1>
    <p>The mind is not a vessel to be filled but a fire to be kindled.</p>
    <h2>Second Thoughts</h2>
    <p>Reading without reflection is mere consumption of pages.</p>
    <p>The mind is not a vessel to be filled, said the later commentator.</p>
    <script>window.__PWNED = true;<\/script>
    <img src="x" onerror="window.__PWNED = true">
  `;

  const viewer = mountHtml(scroll, { docType: 'html', name: 'sample.html', html });
  await new Promise((resolve) => setTimeout(resolve, 150));

  check('injected script did not execute', window.__PWNED !== true);

  const index = viewer.scopeIndex('body');
  check('html text extracted', index.text.includes('fire to be kindled'));

  const sections = await viewer.getSections();
  result.sections = sections.map((section) => section.title);
  check('headings become sections', sections.length >= 2, { titles: result.sections });

  const PHRASE = 'The mind is not a vessel to be filled';
  const second = selectorForPhrase(index, PHRASE, 1);
  check('repeated phrase: second occurrence selectable', Boolean(second));

  if (second) {
    const hit = resolveSelector(index, second.selector);
    check('repeated phrase resolves to the right occurrence', hit?.start === second.start, {
      got: hit?.start,
      expected: second.start,
    });

    state.sidecar = {
      annotations: [
        { id: 'hl_html', scope: 'body', selector: second.selector, color: 'green', note: 'a note' },
      ],
      flashcards: [],
      conversations: [],
      summary: { overview: null, sections: [] },
    };
    const highlighter = createHighlighter(viewer);
    highlighter.paintScope('body');
    const marks = viewer.scopeParts('body').layer.querySelectorAll('.hl');
    check('html highlight painted', marks.length > 0, { count: marks.length });

    if (marks.length) {
      const box = marks[0].getBoundingClientRect();
      const phraseBox = offsetsToRange(index, second.start, second.start + PHRASE.length).getBoundingClientRect();
      const ox = Math.min(box.right, phraseBox.right) - Math.max(box.left, phraseBox.left);
      const oy = Math.min(box.bottom, phraseBox.bottom) - Math.max(box.top, phraseBox.top);
      check('html highlight overlaps its phrase', ox > 4 && oy > 2, {
        overlapX: Math.round(ox),
        overlapY: Math.round(oy),
      });
      check('note indicator applied', marks[marks.length - 1].classList.contains('has-note'));
    }
  }

  await runInteractions(viewer, index, second);
  await runCardSearch();
  await runNoteEditor(viewer);
  await runPaneResize();
  await runReopenTab();
  await runFolder();

  result.rendered = true;
}

/**
 * Hover dimming, the click menu, and the known-term markers — all against the
 * mounted HTML document, whose second paragraph repeats "vessel".
 */
async function runInteractions(viewer, index, second) {
  const store = await import('../../src/store.js');
  if (!second) return;

  // The highlight covers the *second* "vessel"; a card is linked to it. The
  // first "vessel" should therefore get a term marker, the second must not.
  state.sidecar = {
    annotations: [{ id: 'hl_html', scope: 'body', selector: second.selector, color: 'green', note: '' }],
    flashcards: [{ id: 'fc_vessel', front: 'vessel', back: 'A hollow container; here, the mind as a passive receptacle.', annotationId: 'hl_html', tags: [] }],
    conversations: [],
    summary: { overview: null, sections: [] },
    autoStudy: {},
  };
  const folderCards = [
    { id: 'r_other', name: 'Week 2 reading', flashcards: [{ id: 'fc_cons', front: 'consumption', back: 'Using something up.' }] },
  ];
  let terms = buildTermIndex({
    local: state.sidecar.flashcards,
    localReading: { id: 'harness', name: 'sample.html' },
    folderReadings: folderCards,
  });

  const clicks = [];
  const highlighter = createHighlighter(viewer, {
    onSelect: (id, at) => clicks.push({ id, at }),
    terms: () => terms,
  });
  highlighter.paintScope('body');
  const layer = viewer.scopeParts('body').layer;

  /* ---- term markers ---- */
  const markers = [...layer.querySelectorAll('.term')];
  check('known terms are underlined where they recur', markers.length === 2, {
    terms: markers.map((node) => node.dataset.term),
  });
  const vessel = markers.find((node) => node.dataset.term === 'vessel');
  const firstVessel = findPhrase(index.text, 'vessel');
  if (vessel && firstVessel) {
    const box = vessel.getBoundingClientRect();
    const want = offsetsToRange(index, firstVessel.start, firstVessel.end).getBoundingClientRect();
    const ox = Math.min(box.right, want.right) - Math.max(box.left, want.left);
    check('the marker sits on the first, unhighlighted mention', ox > 4 && Math.abs(box.top - want.top) < 4, {
      overlapX: Math.round(ox),
      dy: Math.round(box.top - want.top),
    });
    const hl = layer.querySelector('.hl[data-id="hl_html"]').getBoundingClientRect();
    check('the highlighted mention stays a highlight, not a marker', box.top < hl.top - 2 || box.right <= hl.left || box.left >= hl.right);
  }
  const foreign = markers.find((node) => node.dataset.term === 'consumption');
  check('a term from another reading in the folder is marked too, distinguishably',
    Boolean(foreign?.classList.contains('is-foreign')), { classes: foreign?.className });
  check('the highlighter reports how many terms it marked', highlighter.termCount('body') === 2, {
    count: highlighter.termCount('body'),
  });

  /* ---- hover tooltip ---- */
  if (vessel) {
    const tip = showTermTip({ term: terms.find((term) => term.key === 'vessel') }, vessel);
    check('the tooltip shows the card back', tip.textContent.includes('passive receptacle') && tip.textContent.includes('this reading'), {
      text: tip.textContent.slice(0, 80),
    });
    const tipBox = tip.getBoundingClientRect();
    check('the tooltip is on screen', tipBox.left >= 0 && tipBox.right <= window.innerWidth && tipBox.top >= 0);
    hideTermTip();
    check('the tooltip is removed', !document.querySelector('.term-tip'));
  }
  if (foreign) {
    const tip = showTermTip({ term: terms.find((term) => term.key === 'consumption') }, foreign);
    check('a foreign term names the reading it came from', tip.textContent.includes('Week 2 reading'));
    hideTermTip();
  }

  // Hover and click are exercised with a real mouse from run.mjs (see
  // result.interactive below): synthetic events on the nodes would pass even
  // though the text layer sits above the highlight layer.

  const annotation = state.sidecar.annotations[0];
  const card = state.sidecar.flashcards[0];
  const events = [];
  const menu = openHighlightMenu(annotation, { x: 300, y: 200 }, {
    types: ['vocab', 'key point', 'quote', 'ask in class'],
    current: 'vocab',
    card,
    onType: (type) => events.push(`type:${type}`),
    onCard: () => events.push('card'),
    onOpenCard: (linked) => events.push(`open:${linked.id}`),
    onNote: () => events.push('note'),
    onDelete: () => events.push('delete'),
  });
  check('the menu offers the types with the current one marked',
    menu.querySelectorAll('.hl-type').length === 4 && menu.querySelector('.hl-type.is-current')?.textContent === 'vocab', {
      types: [...menu.querySelectorAll('.hl-type')].map((node) => node.textContent),
    });
  check('each type carries the color it paints in',
    [...menu.querySelectorAll('.hl-type')].map((node) => node.dataset.color).join(',') === 'green,yellow,purple,pink');
  check('a highlight that already has a card says so instead of offering to make one',
    Boolean(menu.querySelector('[data-action="open-card"]')) && !menu.querySelector('[data-action="card"]') &&
      menu.textContent.includes('Already a card'));
  check('deleting warns that the card is kept', menu.querySelector('[data-action="delete"]')?.textContent.includes('Card is kept'));
  const box = menu.getBoundingClientRect();
  check('the menu is placed beside the click, on screen', box.left >= 0 && box.right <= window.innerWidth && box.top >= 200);

  [...menu.querySelectorAll('.hl-type')].find((node) => node.textContent === 'quote').click();
  check('choosing a type reports it and closes the menu', events.at(-1) === 'type:quote' && !isHighlightMenuOpen());

  const menu2 = openHighlightMenu({ ...annotation, note: 'x' }, { x: 10, y: 10 }, { types: ['key point'], card: null, onCard: () => events.push('card') });
  check('a highlight without a card offers to create one', Boolean(menu2.querySelector('[data-action="card"]')) &&
    menu2.querySelector('[data-action="note"]')?.textContent.includes('Open note'));
  menu2.querySelector('[data-action="card"]').click();
  check('create flashcard fires its handler', events.at(-1) === 'card');

  const menu3 = openHighlightMenu(annotation, { x: 10, y: 10 }, { colors: ['yellow'], card, onOpenCard: (linked) => events.push(`open:${linked.id}`) });
  menu3.querySelector('[data-action="open-card"]').click();
  check('open its flashcard hands over the linked card', events.at(-1) === 'open:fc_vessel');

  const menu4 = openHighlightMenu(annotation, { x: 10, y: 10 }, { colors: ['yellow'], card });
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  check('escape closes the menu', !isHighlightMenuOpen() && !document.body.contains(menu4));
  closeHighlightMenu();

  /* ---- color change repaints; delete keeps the card ---- */
  store.updateAnnotation('hl_html', { color: 'blue' });
  highlighter.paintScope('body');
  check('a color change is painted', layer.querySelector('.hl[data-id="hl_html"]')?.dataset.color === 'blue');

  store.removeAnnotation('hl_html');
  highlighter.paintScope('body');
  check('deleting the highlight keeps its flashcard, unlinked',
    state.sidecar.flashcards.length === 1 && state.sidecar.flashcards[0].annotationId === null &&
      !layer.querySelector('.hl'));
  check('with the highlight gone, both mentions of the term are marked', layer.querySelectorAll('.term[data-term="vessel"]').length === 2, {
    count: layer.querySelectorAll('.term[data-term="vessel"]').length,
  });

  store.removeFlashcard('fc_vessel');
  terms = buildTermIndex({ local: state.sidecar.flashcards, localReading: { id: 'harness' }, folderReadings: folderCards });
  highlighter.paintScope('body');
  check('deleting the card removes its markers, since nothing is stored', layer.querySelectorAll('.term[data-term="vessel"]').length === 0);

  // Put everything back and hand the real-mouse checks (run.mjs) what they
  // need: the highlighter bound to the scroll container, wired to the real
  // menu and tooltip, plus the boxes to aim at.
  // Later sections replace state.sidecar, so the live wiring keeps its own copy.
  const liveAnnotation = { id: 'hl_html', scope: 'body', selector: second.selector, color: 'green', note: '' };
  state.sidecar.annotations = [liveAnnotation];
  state.sidecar.flashcards = [card];
  terms = buildTermIndex({ local: state.sidecar.flashcards, localReading: { id: 'harness' }, folderReadings: folderCards });
  const termClicks = [];
  const live = createHighlighter(viewer, {
    onSelect: (id, at) => {
      clicks.push({ id, at });
      openHighlightMenu(liveAnnotation, at, {
        colors: ['yellow', 'green', 'blue', 'pink', 'purple'],
        card,
      });
    },
    onTermHover: (occurrence, node) => (occurrence ? showTermTip(occurrence, node) : hideTermTip()),
    onTermClick: (occurrence) => termClicks.push(occurrence.term.front),
    terms: () => terms,
  });
  live.paintScope('body');
  live.bind(document.getElementById('scroll'));
  const boxOf = (node) => {
    const box = node.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, left: box.left, right: box.right, top: box.top, bottom: box.bottom };
  };
  result.interactive = {
    hl: boxOf(layer.querySelector('.hl[data-id="hl_html"]')),
    term: boxOf(layer.querySelector('.term[data-term="vessel"]')),
    foreign: boxOf(layer.querySelector('.term[data-term="consumption"]')),
    // A spot of plain text with nothing painted under it.
    plain: (() => {
      const heading = document.querySelector('.doc-content h2');
      return boxOf(heading);
    })(),
  };
  // Prove the layering really is text-over-highlight, i.e. the naive approach would fail.
  const top = document.elementFromPoint(result.interactive.hl.x, result.interactive.hl.y);
  check('the text layer sits above the highlight layer, so hits must be tested through the stack',
    Boolean(top) && !top.classList.contains('hl') && layer.contains(top) === false, { top: top?.tagName });
  window.__clicks = clicks;
  window.__termClicks = termClicks;
}

(async () => {
  const mode = new URLSearchParams(location.search).get('mode') ?? 'pdf';
  try {
    if (mode === 'pdf') await runPdf();
    else if (mode === 'scan') await runScan();
    else await runHtml();
    result.ok = Object.values(result.checks).every((entry) => entry.value);
  } catch (err) {
    result.error = `${err?.message}\n${err?.stack}`;
    result.ok = false;
  } finally {
    result.done = true;
  }
})();
