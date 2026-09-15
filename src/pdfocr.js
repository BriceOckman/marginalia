/**
 * Shared PDF text/OCR helpers, used by both the on-screen viewer
 * (src/viewer/pdf.js) and headless background study (src/bgtext.js).
 *
 * Everything here only touches `document` and `window.api` inside functions,
 * never at import time, so node:test can import modules that depend on this
 * one without a DOM.
 */

/** The width a page is rasterised at for OCR. */
export const OCR_TARGET_WIDTH = 1700;

/** pdf.js TextContent -> plain string, honouring end-of-line markers. */
export function textContentToString(textContent) {
  let out = '';
  for (const item of textContent.items) {
    if (typeof item.str !== 'string') continue;
    out += item.str;
    if (item.hasEOL) out += '\n';
  }
  return out;
}

/** A page counts as scanned when its PDF text layer is empty or nearly so. */
export function isScannedPage(textContent) {
  return textContentToString(textContent).replace(/\s+/g, '').length < 20;
}

/**
 * The size a page is rasterised at for OCR, from its scale-1 size —
 * computed without rasterising anything.
 */
export function ocrRasterSize(base) {
  const scale = Math.min(3, Math.max(1.5, OCR_TARGET_WIDTH / base.width));
  return {
    scale,
    width: Math.floor(base.width * scale),
    height: Math.floor(base.height * scale),
  };
}

/** PNG bytes, encoded off the main thread. `toDataURL` blocks it for ~100ms. */
export function encodePng(canvas) {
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

/** The OCR result as plain text, so anchors made from page text resolve exactly. */
export function ocrLayerText(ocr) {
  return ocr.lines.map((line) => `${line.text} `).join('');
}

/**
 * Rasterize one pdf.js page and recognize it, answering from the main-process
 * on-disk cache when the page was recognized before (keyed by libraryId +
 * contentHash + page + raster size), so a document never pays for OCR twice.
 *
 * onStart/onDone bracket the billable recognition call only — cache hits
 * return without touching them — so each caller can keep its own
 * in-flight count and status display.
 */
export async function recognizePage({ libraryId, contentHash, pageNumber, pdfPage, raster, onStart, onDone }) {
  const cached = await window.api.ocrCached?.({
    libraryId,
    contentHash,
    page: pageNumber,
    width: raster.width,
    height: raster.height,
  });
  if (cached) return cached;

  const viewport = pdfPage.getViewport({ scale: raster.scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  await pdfPage.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport }).promise;
  const bytes = await encodePng(canvas);

  onStart?.();
  try {
    return await window.api.ocrPage({
      libraryId,
      contentHash,
      page: pageNumber,
      bytes,
      width: canvas.width,
      height: canvas.height,
    });
  } finally {
    // Free the pixels now rather than at the next collection: a run over a
    // long document would otherwise hold dozens of them.
    canvas.width = 0;
    canvas.height = 0;
    onDone?.();
  }
}
