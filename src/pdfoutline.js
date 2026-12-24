import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDF_LOAD_OPTIONS } from './pdfload.js';

/**
 * Section headers for a PDF: [{ id, title, fromPage, toPage }].
 *
 * This is the same grouping the mounted viewer shows: the document outline
 * (bookmarks) when it has one, otherwise even page chunks. Extracted here so
 * both the viewer and the library's "Generate quiz…" dialog can use it —
 * the dialog needs headers for a reading that was never opened.
 */
export async function outlineSections(pdf) {
  return (await sectionsFromOutline(pdf)) ?? pageChunks(pdf);
}

async function sectionsFromOutline(pdf) {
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

function pageChunks(pdf) {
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

let workerReady = false;

/**
 * Open PDF bytes headlessly (no viewer mounted) and resolve its section
 * headers. Used by the library quiz dialog for closed readings.
 */
export async function outlineSectionsForBytes(bytes) {
  if (!workerReady) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', document.baseURI).href;
    workerReady = true;
  }
  const loadingTask = pdfjs.getDocument({ data: bytes, ...PDF_LOAD_OPTIONS });
  const pdf = await loadingTask.promise;
  try {
    return await outlineSections(pdf);
  } finally {
    await loadingTask.destroy();
  }
}
