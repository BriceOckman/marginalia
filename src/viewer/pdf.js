// The legacy build carries core-js polyfills for very recent JS features that
// the modern build assumes. It keeps the app working on any Electron/Chromium
// version rather than only the newest, at the cost of a slightly larger bundle.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildIndex } from '../anchor/text.js';
import { el } from '../util.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', document.baseURI).href;

const ASSET_BASE = new URL('./', document.baseURI).href;

/**
 * Renders a PDF into `scroll`, one page at a time as pages come into view.
 * Exposes the adapter interface the rest of the app uses: scopes, text
 * indexes, sections and scrolling.
 */
export async function mountPdf(scroll, doc, { onPageReady, onStatus, onRetryStudy, studyInfo } = {}) {
  const loadingTask = pdfjs.getDocument({
    data: doc.bytes,
    cMapUrl: `${ASSET_BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSET_BASE}standard_fonts/`,
    wasmUrl: `${ASSET_BASE}wasm/`,
  });
  const pdf = await loadingTask.promise;

  let scale = 1.25;
  const pages = new Map(); // pageNumber -> { wrap, canvas, textLayerDiv, hlLayer, viewport, rendered, index }
  const textCache = new Map(); // pageNumber -> plain text
  const ocrResults = new Map(); // pageNumber -> Promise<ocr result> (scanned pages only)
  let destroyed = false;
  let announcedScan = false;

  scroll.replaceChildren();
  const pagesHost = el('div', { class: 'pdf-pages' });
  scroll.append(pagesHost);

  /* ---------- page scaffolding ---------- */

  async function baseViewport(pageNumber) {
    const page = await pdf.getPage(pageNumber);
    return page.getViewport({ scale: 1 });
  }

  // Measure every page up front so the scrollbar is right from the start, but
  // let the worker batch the requests rather than round-tripping per page.
  const baseSizes = await Promise.all(
    Array.from({ length: pdf.numPages }, async (_, i) => {
      const viewport = await baseViewport(i + 1);
      return { width: viewport.width, height: viewport.height };
    })
  );

  function sizeWrap(pageNumber) {
    const entry = pages.get(pageNumber);
    const base = baseSizes[pageNumber - 1];
    const width = Math.round(base.width * scale);
    const height = Math.round(base.height * scale);
    entry.wrap.style.width = `${width}px`;
    entry.wrap.style.height = `${height}px`;
    entry.wrap.style.setProperty('--total-scale-factor', String(scale));
    entry.wrap.style.setProperty('--scale-round-x', '1px');
    entry.wrap.style.setProperty('--scale-round-y', '1px');
  }

  for (let n = 1; n <= pdf.numPages; n += 1) {
    const hlLayer = el('div', { class: 'highlight-layer', 'data-anchor-skip': true });
    const textLayerDiv = el('div', { class: 'text-layer' });
    const canvas = el('canvas');
    const badge = el('span', { class: 'page-ocr-badge', hidden: true });
    const studyLabel = el('span', { class: 'page-study-state' });
    const retryButton = el('button', {
      class: 'page-study-retry',
      type: 'button',
      title: 'Discard what auto-study found on this page and run it again',
      text: 'Retry auto-study',
      onclick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        onRetryStudy?.(`page:${n}`);
      },
    });
    const chrome = el(
      'div',
      { class: 'page-chrome', 'data-anchor-skip': true },
      badge,
      studyLabel,
      retryButton
    );

    const wrap = el(
      'div',
      { class: 'page-wrap', 'data-page': n },
      el('span', { class: 'page-label', text: `${n} / ${pdf.numPages}`, 'data-anchor-skip': true }),
      chrome,
      canvas,
      hlLayer,
      textLayerDiv
    );
    pages.set(n, {
      wrap,
      canvas,
      textLayerDiv,
      hlLayer,
      badge,
      studyLabel,
      retryButton,
      rendered: false,
      ready: false,
      index: null,
      task: null,
      token: null,
    });
    pagesHost.append(wrap);
    sizeWrap(n);
  }

  /* ---------- rendering ---------- */

  async function renderPage(pageNumber) {
    const entry = pages.get(pageNumber);
    if (!entry || entry.rendered || destroyed) return;
    entry.rendered = true;
    const token = Symbol('render');
    entry.token = token;
    const stale = () => destroyed || entry.token !== token || !entry.rendered;

    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const ratio = window.devicePixelRatio || 1;

    entry.canvas.width = Math.floor(viewport.width * ratio);
    entry.canvas.height = Math.floor(viewport.height * ratio);
    entry.canvas.style.width = `${Math.floor(viewport.width)}px`;
    entry.canvas.style.height = `${Math.floor(viewport.height)}px`;

    const context = entry.canvas.getContext('2d', { alpha: false });
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    entry.task = page.render({ canvasContext: context, viewport });
    try {
      await entry.task.promise;
    } catch (err) {
      if (err?.name !== 'RenderingCancelledException') throw err;
      return;
    }
    if (stale()) return;

    entry.textLayerDiv.replaceChildren();
    entry.textLayerDiv.style.width = `${Math.floor(viewport.width)}px`;
    entry.textLayerDiv.style.height = `${Math.floor(viewport.height)}px`;

    const textContent = await page.getTextContent();
    if (stale()) return;

    if (isScanned(textContent)) {
      // No text in the file: recognize it from the pixels and lay it over the image.
      entry.wrap.classList.add('is-ocr');
      entry.badge.textContent = 'recognizing text…';
      entry.badge.hidden = false;
      if (!announcedScan) {
        announcedScan = true;
        onStatus?.({ kind: 'scanned' });
      }
      const ocr = await ocrForPage(pageNumber);
      if (stale()) return;
      textCache.set(pageNumber, ocrLayerText(ocr));
      buildOcrLayer(entry, ocr, viewport);
      entry.badge.textContent = 'scanned · text recognized';
    } else {
      textCache.set(pageNumber, textContentToString(textContent));
      const textLayer = new pdfjs.TextLayer({
        textContentSource: textContent,
        container: entry.textLayerDiv,
        viewport,
      });
      await textLayer.render();
      if (stale()) return;
      // pdf.js marks line ends with <br>, which carries no text. Swap in a
      // zero-size newline so the DOM text matches getTextContent() exactly and
      // programmatic anchors (auto-study) resolve at their stored offsets.
      for (const br of entry.textLayerDiv.querySelectorAll('br')) {
        const eol = document.createElement('span');
        eol.className = 'eol';
        eol.textContent = '\n';
        br.replaceWith(eol);
      }
    }

    entry.index = null; // rebuilt on demand against the new DOM
    entry.viewport = viewport;
    entry.ready = true;
    // A listener that throws must not take the rest of the render with it:
    // a broken highlighter once left every page blank and the chrome stale.
    try {
      onPageReady?.(`page:${pageNumber}`);
    } catch (err) {
      console.error('[viewer] onPageReady listener failed', err);
    }
    onStatus?.({ kind: 'chrome' });
  }

  /* ---------- OCR for scanned pages ---------- */

  const OCR_TARGET_WIDTH = 1700;

  /** A page counts as scanned when its PDF text layer is empty or nearly so. */
  function isScanned(textContent) {
    return textContentToString(textContent).replace(/\s+/g, '').length < 20;
  }

  /** The size a page is rasterised at for OCR, without rasterising it. */
  function ocrCanvasSize(pageNumber) {
    const base = baseSizes[pageNumber - 1];
    const ocrScale = Math.min(3, Math.max(1.5, OCR_TARGET_WIDTH / base.width));
    return {
      scale: ocrScale,
      width: Math.floor(base.width * ocrScale),
      height: Math.floor(base.height * ocrScale),
    };
  }

  /** PNG bytes, encoded off the main thread. `toDataURL` blocks it for ~100ms. */
  function encodePng(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error('Could not encode the page image for recognition.'));
          return;
        }
        blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
      }, 'image/png');
    });
  }

  /**
   * Recognize a page once, and memoize it so that zooming, summaries and the
   * text layer all share one recognition pass.
   *
   * A page that has been recognized before is answered from the cache without
   * rasterising anything. That matters more than it sounds: producing the
   * image means rendering the page at OCR resolution and encoding a megabyte
   * of PNG, and auto-study asks every page in the document for its text. Doing
   * that work only to be handed a cached answer cost seconds per page and made
   * the whole app stutter for the length of a study run.
   */
  function ocrForPage(pageNumber) {
    if (!ocrResults.has(pageNumber)) {
      ocrResults.set(
        pageNumber,
        (async () => {
          const { scale, width, height } = ocrCanvasSize(pageNumber);

          const cached = await window.api.ocrCached?.({
            libraryId: doc.libraryId,
            contentHash: doc.contentHash,
            page: pageNumber,
            width,
            height,
          });
          if (cached) return cached;

          const page = await pdf.getPage(pageNumber);
          const viewport = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          await page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport })
            .promise;
          const bytes = await encodePng(canvas);

          ocrInFlight += 1;
          onStatus?.({ kind: 'ocr', page: pageNumber, total: pdf.numPages, pending: pendingOcr() });
          try {
            return await window.api.ocrPage({
              libraryId: doc.libraryId,
              contentHash: doc.contentHash,
              page: pageNumber,
              bytes,
              width: canvas.width,
              height: canvas.height,
            });
          } finally {
            // Free the pixels now rather than at the next collection: a run
            // over a long document would otherwise hold dozens of them.
            canvas.width = 0;
            canvas.height = 0;
            ocrInFlight -= 1;
            onStatus?.({ kind: 'ocr-done', page: pageNumber, pending: pendingOcr() });
          }
        })()
      );
    }
    return ocrResults.get(pageNumber);
  }

  let ocrInFlight = 0;
  function pendingOcr() {
    return ocrInFlight;
  }

  /** The OCR layer's DOM text, so anchors made from page text resolve exactly. */
  function ocrLayerText(ocr) {
    return ocr.lines.map((line) => `${line.text} `).join('');
  }

  /**
   * One absolutely-positioned span per recognized line, sized from the OCR
   * bounding box and horizontally scaled to fit — the same contract pdf.js's
   * own text layer uses, so anchoring and highlight geometry work unchanged.
   */
  function buildOcrLayer(entry, ocr, viewport) {
    const { width: W, height: H } = ocr;
    const spans = [];
    for (const line of ocr.lines) {
      const { x0, y0, x1, y1 } = line.bbox;
      const span = document.createElement('span');
      span.textContent = `${line.text} `;
      span.dataset.ocr = '1';
      span.style.left = `${((x0 / W) * 100).toFixed(3)}%`;
      span.style.top = `${((y0 / H) * 100).toFixed(3)}%`;
      const lineHeightPx = ((y1 - y0) / H) * viewport.height;
      span.style.setProperty('--font-height', String(lineHeightPx / scale));
      span.dataset.targetWidth = String(((x1 - x0) / W) * viewport.width);
      spans.push(span);
    }
    entry.textLayerDiv.append(...spans);
    // Second pass: measure natural widths, then squeeze/stretch to the bbox.
    for (const span of spans) {
      const natural = span.getBoundingClientRect().width;
      const target = Number(span.dataset.targetWidth);
      if (natural > 0 && target > 0) {
        span.style.setProperty('--scale-x', (target / natural).toFixed(4));
      }
    }
  }

  function unrenderPage(pageNumber) {
    const entry = pages.get(pageNumber);
    if (!entry || !entry.rendered) return;
    entry.task?.cancel?.();
    entry.token = null;
    entry.rendered = false;
    entry.ready = false;
    entry.index = null;
    entry.textLayerDiv.replaceChildren();
    const context = entry.canvas.getContext('2d');
    context?.clearRect(0, 0, entry.canvas.width, entry.canvas.height);
    entry.canvas.width = 0;
    entry.canvas.height = 0;
  }

  // Render pages near the viewport; drop pages far away so long PDFs stay light.
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const pageNumber = Number(entry.target.dataset.page);
        if (entry.isIntersecting) renderPage(pageNumber).catch(console.error);
      }
    },
    { root: scroll, rootMargin: '900px 0px' }
  );
  for (const { wrap } of pages.values()) observer.observe(wrap);

  /* ---------- text ---------- */

  function textContentToString(textContent) {
    let out = '';
    for (const item of textContent.items) {
      if (typeof item.str !== 'string') continue;
      out += item.str;
      if (item.hasEOL) out += '\n';
    }
    return out;
  }

  async function pageText(pageNumber) {
    if (textCache.has(pageNumber)) return textCache.get(pageNumber);
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = isScanned(content)
      ? ocrLayerText(await ocrForPage(pageNumber))
      : textContentToString(content);
    textCache.set(pageNumber, text);
    return text;
  }

  let fullTextPromise = null;
  function getFullText() {
    if (!fullTextPromise) {
      fullTextPromise = (async () => {
        const chunks = [];
        for (let n = 1; n <= pdf.numPages; n += 1) {
          // eslint-disable-next-line no-await-in-loop
          chunks.push(`\n\n[page ${n}]\n${await pageText(n)}`);
        }
        return chunks.join('');
      })();
    }
    return fullTextPromise;
  }

  /* ---------- sections ---------- */

  let sectionsPromise = null;

  async function resolveOutline() {
    const outline = await pdf.getOutline();
    if (!outline || outline.length === 0) return null;

    const flat = [];
    const walk = async (items, depth) => {
      for (const item of items) {
        let pageNumber = null;
        try {
          const dest =
            typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
          if (Array.isArray(dest) && dest[0]) {
            pageNumber = (await pdf.getPageIndex(dest[0])) + 1;
          }
        } catch {
          pageNumber = null;
        }
        if (pageNumber) flat.push({ title: item.title.trim(), page: pageNumber, depth });
        if (item.items?.length && depth < 1) await walk(item.items, depth + 1);
      }
    };
    await walk(outline, 0);

    flat.sort((a, b) => a.page - b.page);
    if (flat.length === 0) return null;

    return flat.map((item, i) => ({
      id: `outline:${i}:${item.page}`,
      title: item.title || `Page ${item.page}`,
      fromPage: item.page,
      toPage: i + 1 < flat.length ? Math.max(item.page, flat[i + 1].page - 1) : pdf.numPages,
      scope: `page:${item.page}`,
    }));
  }

  function pageChunks() {
    const size = pdf.numPages <= 12 ? 1 : Math.ceil(pdf.numPages / 12);
    const out = [];
    for (let start = 1; start <= pdf.numPages; start += size) {
      const end = Math.min(pdf.numPages, start + size - 1);
      out.push({
        id: `pages:${start}-${end}`,
        title: start === end ? `Page ${start}` : `Pages ${start}–${end}`,
        fromPage: start,
        toPage: end,
        scope: `page:${start}`,
      });
    }
    return out;
  }

  function getSections() {
    if (!sectionsPromise) {
      sectionsPromise = (async () => (await resolveOutline()) ?? pageChunks())();
    }
    return sectionsPromise;
  }

  async function getSectionText(section) {
    const chunks = [];
    for (let n = section.fromPage; n <= section.toPage; n += 1) {
      // eslint-disable-next-line no-await-in-loop
      chunks.push(await pageText(n));
    }
    return chunks.join('\n');
  }

  /* ---------- adapter surface ---------- */

  function scopeOf(node) {
    const wrap = node instanceof Element ? node.closest('.page-wrap') : node.parentElement?.closest('.page-wrap');
    return wrap ? `page:${wrap.dataset.page}` : null;
  }

  function scopeElement(scope) {
    const pageNumber = Number(String(scope).split(':')[1]);
    return pages.get(pageNumber) ?? null;
  }

  return {
    type: 'pdf',
    pageCount: pdf.numPages,

    listScopes: () => Array.from(pages.keys()).map((n) => `page:${n}`),

    /** Container used as the coordinate origin and highlight host for a scope. */
    scopeParts(scope) {
      const entry = scopeElement(scope);
      // `ready` (not `rendered`) means the text layer exists and can be anchored against.
      if (!entry || !entry.ready) return null;
      return { origin: entry.wrap, layer: entry.hlLayer, content: entry.textLayerDiv };
    },

    scopeIndex(scope) {
      const entry = scopeElement(scope);
      if (!entry || !entry.ready) return null;
      if (!entry.index) entry.index = buildIndex(entry.textLayerDiv);
      return entry.index;
    },

    invalidateIndex(scope) {
      const entry = scopeElement(scope);
      if (entry) entry.index = null;
    },

    /**
     * Repaint the per-page study state (counts, errors, "Studying…") from
     * whatever the app reports for each scope.
     */
    refreshStudyChrome() {
      if (!studyInfo) return;
      for (const [pageNumber, entry] of pages) {
        const info = studyInfo(`page:${pageNumber}`) ?? {};
        const { vocab = 0, facts = 0, cards = 0, studied, error, busy, queued: isQueued } = info;

        if (busy) {
          entry.studyLabel.textContent = 'Studying…';
          entry.studyLabel.dataset.tone = 'busy';
        } else if (error) {
          entry.studyLabel.textContent = 'auto-study failed';
          entry.studyLabel.dataset.tone = 'error';
        } else if (isQueued) {
          entry.studyLabel.textContent = 'queued';
          entry.studyLabel.dataset.tone = 'muted';
        } else if (studied) {
          entry.studyLabel.textContent =
            vocab + facts === 0
              ? 'nothing to study here'
              : `${vocab} vocab · ${facts} facts${cards ? ` · ${cards} cards` : ''}`;
          entry.studyLabel.dataset.tone = vocab + facts === 0 ? 'muted' : 'ok';
        } else {
          entry.studyLabel.textContent = 'not studied';
          entry.studyLabel.dataset.tone = 'muted';
        }

        entry.retryButton.disabled = Boolean(busy);
        entry.retryButton.textContent = studied || error ? 'Retry auto-study' : 'Auto-study this page';
      }
    },

    scopeForNode: scopeOf,

    labelFor(scope) {
      return `p. ${String(scope).split(':')[1]}`;
    },

    async scrollToScope(scope) {
      const entry = scopeElement(scope);
      if (!entry) return;
      await renderPage(Number(String(scope).split(':')[1]));
      entry.wrap.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },

    getFullText,
    getSections,
    getSectionText,
    scopeText: (scope) => pageText(Number(String(scope).split(':')[1])),

    getZoom: () => scale,
    async setZoom(next) {
      scale = Math.min(3, Math.max(0.5, next));
      const visible = Array.from(pages.entries()).filter(([, entry]) => entry.rendered);
      for (const [n] of visible) unrenderPage(n);
      for (const n of pages.keys()) sizeWrap(n);
      for (const [n] of visible) {
        // eslint-disable-next-line no-await-in-loop
        await renderPage(n);
      }
      return scale;
    },

    destroy() {
      destroyed = true;
      observer.disconnect();
      for (const [n] of pages) unrenderPage(n);
      loadingTask.destroy?.();
      scroll.replaceChildren();
    },
  };
}
