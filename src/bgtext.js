// Headless PDF text: the same page-text pipeline the viewer uses
// (pdf.js text layer, with OCR for scanned pages), but without rendering
// anything to the screen. This is what lets background-study work on a
// document that was never opened.
//
// Usage:
//   const doc = await window.api.loadDocument(libraryId); // { bytes, contentHash, libraryId, name, … }
//   const text = await openHeadlessPdf(doc, { onOcrStatus });
//   await text.pageText(12);
//   text.destroy();

import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDF_LOAD_OPTIONS } from './pdfload.js';
import {
  isScannedPage,
  ocrLayerText,
  ocrRasterSize,
  recognizePage,
  textContentToString,
} from './pdfocr.js';

/**
 * Resolved lazily so this module stays import-safe outside the renderer
 * (node:test imports it through bgstudy.js). Called once per open.
 */
let assetBase = null;
function ensurePdfjs() {
  if (!assetBase) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', document.baseURI).href;
    assetBase = new URL('./', document.baseURI).href;
  }
  return assetBase;
}

export async function openHeadlessPdf(doc, { onOcrStatus } = {}) {
  if (doc.docType !== 'pdf' || !doc.bytes) {
    throw new Error('Headless text is only supported for PDFs.');
  }
  const ASSET_BASE = ensurePdfjs();
  const loadingTask = pdfjs.getDocument({
    data: doc.bytes,
    ...PDF_LOAD_OPTIONS,
    cMapUrl: `${ASSET_BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSET_BASE}standard_fonts/`,
    wasmUrl: `${ASSET_BASE}wasm/`,
  });
  const pdf = await loadingTask.promise;

  const textCache = new Map(); // pageNumber -> plain text
  const ocrResults = new Map(); // pageNumber -> Promise<ocr result> (scanned pages only)
  const baseSizes = new Map(); // pageNumber -> { width, height } at scale 1
  let destroyed = false;
  let ocrInFlight = 0;

  async function baseSize(pageNumber) {
    if (!baseSizes.has(pageNumber)) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      baseSizes.set(pageNumber, { width: viewport.width, height: viewport.height });
    }
    return baseSizes.get(pageNumber);
  }

  /**
   * Recognize a page once and memoize it. The main process answers from its
   * on-disk cache when the page was recognized before, so re-studying a
   * document never pays for OCR twice.
   */
  function ocrForPage(pageNumber) {
    if (!ocrResults.has(pageNumber)) {
      ocrResults.set(
        pageNumber,
        (async () => {
          // The raster size is computed without rasterising anything, so a
          // cache hit never pays for pixels.
          const raster = ocrRasterSize(await baseSize(pageNumber));
          const page = await pdf.getPage(pageNumber);
          return recognizePage({
            libraryId: doc.libraryId,
            contentHash: doc.contentHash,
            pageNumber,
            pdfPage: page,
            raster,
            onStart: () => {
              ocrInFlight += 1;
              onOcrStatus?.({ kind: 'ocr', page: pageNumber, total: pdf.numPages, pending: ocrInFlight });
            },
            onDone: () => {
              ocrInFlight -= 1;
              onOcrStatus?.({ kind: 'ocr-done', page: pageNumber, pending: ocrInFlight });
            },
          });
        })()
      );
    }
    return ocrResults.get(pageNumber);
  }

  async function pageText(pageNumber) {
    if (destroyed) throw new Error('Headless PDF is closed.');
    if (textCache.has(pageNumber)) return textCache.get(pageNumber);
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = isScannedPage(content) ? ocrLayerText(await ocrForPage(pageNumber)) : textContentToString(content);
    textCache.set(pageNumber, text);
    return text;
  }

  return {
    pageCount: pdf.numPages,
    pageText,
    destroy() {
      destroyed = true;
      textCache.clear();
      ocrResults.clear();
      baseSizes.clear();
      loadingTask.destroy?.();
    },
  };
}
