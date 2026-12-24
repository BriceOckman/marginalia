import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createWorker, PSM } from 'tesseract.js';

import { assertInside } from './paths.js';

const require = createRequire(import.meta.url);

/**
 * OCR for scanned PDFs. Runs Tesseract in the main process (a worker thread),
 * fully offline: the English model ships with the app via @tesseract.js-data.
 * Results are cached per page, keyed by the document's content hash, so a
 * page is only ever recognized once.
 */

let workerPromise = null;
let activeConfig = null;

const RECOGNIZE_TIMEOUT_MS = 90000;

/**
 * A tesseract.js worker handles one job at a time. The viewer renders several
 * pages at once and the summary walks every page, so recognize() calls must be
 * queued — running them concurrently on one worker wedges both.
 */
let ocrChain = Promise.resolve();

function serializeOcr(fn) {
  const run = ocrChain.then(fn);
  ocrChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/** Never let a stuck worker block the queue: time out and rebuild it. */
async function recognizeGuarded(buffer) {
  const worker = await getWorker(pendingConfig);
  let timer = null;
  try {
    return await Promise.race([
      worker.recognize(buffer, {}, { blocks: true, text: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('OCR timed out on this page.')), RECOGNIZE_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    // A timed-out or errored worker can be left in a bad state; start fresh.
    workerPromise = null;
    worker.terminate().catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

let pendingConfig = null;

function langPathDefault() {
  return path.dirname(require.resolve('@tesseract.js-data/eng/4.0.0/eng.traineddata.gz'));
}

async function defaultCacheDir() {
  const { cacheDir } = await import('./settings.js');
  const dir = path.join(cacheDir(), 'ocr');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function getWorker(config) {
  if (!workerPromise) {
    activeConfig = config;
    workerPromise = (async () => {
      const worker = await createWorker('eng', 1, {
        langPath: config.langPath,
        cachePath: config.cacheDir,
        gzip: true,
        logger: () => {},
      });
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
        preserve_interword_spaces: '1',
      });
      return worker;
    })();
  }
  return workerPromise;
}

export async function terminateOcr() {
  if (!workerPromise) return;
  const worker = await workerPromise;
  workerPromise = null;
  await worker.terminate();
}

function cacheFile(cacheDir, contentHash, page) {
  // Both values arrive from the renderer and become path segments: the hash
  // must be a real sha256 hex and the page a bounded integer, or a value
  // like '../../settings' would read/write JSON outside the cache.
  if (typeof contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(contentHash)) {
    throw new Error(`Invalid content hash: ${contentHash}`);
  }
  if (!Number.isInteger(page) || page < 1 || page > 100000) {
    throw new Error(`Invalid page number: ${page}`);
  }
  const dir = assertInside(cacheDir, path.join(cacheDir, contentHash));
  fs.mkdirSync(dir, { recursive: true });
  return assertInside(cacheDir, path.join(dir, `page-${page}.json`));
}

/** Flatten Tesseract's block→paragraph→line tree into what the text layer needs. */
function toLines(data) {
  const lines = [];
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const words = (line.words ?? [])
          .map((word) => ({
            text: word.text,
            confidence: Math.round(word.confidence),
            bbox: word.bbox,
          }))
          .filter((word) => word.text.trim());
        if (words.length === 0) continue;
        lines.push({
          text: words.map((word) => word.text).join(' '),
          confidence: Math.round(line.confidence),
          bbox: line.bbox,
          words,
        });
      }
    }
  }
  return lines;
}

/**
 * The cached result for a page, or null.
 *
 * Separated out and exposed over IPC because the caller — the renderer — has
 * to do real work to produce the image: rasterise the page at OCR resolution
 * and encode a PNG. Doing that only to be told the answer was on disk cost
 * seconds per page and made a document-wide study sweep feel like a freeze.
 * Ask first, render only if the answer is no.
 */
export async function readCachedPage({ contentHash, page, width, height }, options = {}) {
  const cacheDir = options.cacheDir ?? (await defaultCacheDir());
  const file = cacheFile(cacheDir, contentHash, page);
  if (!fs.existsSync(file)) return null;
  try {
    const cached = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    // Width/height are part of the key: a different rasterisation is a
    // different recognition. A caller that does not know them yet gets the
    // cached page regardless, which is what "just give me the text" wants.
    if (width == null || height == null) return { ...cached, fromCache: true };
    if (cached.width === width && cached.height === height) return { ...cached, fromCache: true };
    return null;
  } catch {
    return null;
  }
}

/**
 * @param {object} args
 * @param {string} args.contentHash  document hash (cache key)
 * @param {number} args.page          1-based page number (cache key)
 * @param {string} [args.image]       PNG as a data URL or base64 string
 * @param {Uint8Array} [args.bytes]   PNG bytes, preferred: no base64 inflation
 * @param {number} args.width         pixel width of the image
 * @param {number} args.height        pixel height of the image
 */
export async function ocrPage({ contentHash, page, image, bytes, width, height }, options = {}) {
  const cacheDir = options.cacheDir ?? (await defaultCacheDir());
  fs.mkdirSync(cacheDir, { recursive: true });
  const langPath = options.langPath ?? langPathDefault();

  const cached = await readCachedPage({ contentHash, page, width, height }, { cacheDir });
  if (cached) return cached;

  const buffer = bytes
    ? Buffer.from(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength ?? bytes.length)
    : Buffer.from(String(image).replace(/^data:image\/\w+;base64,/, ''), 'base64');

  pendingConfig = { langPath, cacheDir };
  const { data } = await serializeOcr(() => recognizeGuarded(buffer));

  const result = {
    page,
    width,
    height,
    text: (data.text ?? '').trim(),
    lines: toLines(data),
    engine: 'tesseract.js',
    recognizedAt: new Date().toISOString(),
  };

  // Async and atomic: this runs while the reader is using the app.
  const file = cacheFile(cacheDir, contentHash, page);
  const tmp = `${file}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(result), 'utf8');
  await fs.promises.rename(tmp, file);
  return { ...result, fromCache: false };
}
