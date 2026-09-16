/**
 * Renders a sample PDF, bundles the browser harness, serves everything over
 * http (module workers need a real origin) and runs it in Chromium.
 */
import { chromium } from 'playwright';
import os from 'node:os';
import { ocrPage, readCachedPage, terminateOcr } from '../../electron/lib/ocr.js';
import * as esbuild from 'esbuild';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const build = path.join(root, 'build');

const SAMPLE_HTML = `<!doctype html><meta charset="utf-8">
<style>
  body { font-family: Georgia, serif; font-size: 13pt; line-height: 1.6; margin: 28mm 22mm; }
  h1 { font-size: 20pt; }
</style>
<h1>On the Reading of Difficult Books</h1>
<p>A book worth reading twice is rarely a book that yields itself on the first pass.
The mind is kindled rather than filled, and the kindling is slow work.</p>
<p>Annotation is the visible trace of that slowness. A margin note made in week one
is a message to the reader you will be in week six, and it is usually a more honest
message than the one you would write for an audience.</p>
<p>Consider three habits. First, mark what you do not understand, not only what you do.
Second, name the confusion in a few words rather than underlining and moving on.
Third, return to the marks before you return to the text.</p>
<p>The mind is kindled rather than filled, as the earlier paragraph already observed,
and repetition here is deliberate: it gives an anchoring test something to disambiguate.</p>`;

async function makeSamplePdf(browser, outPath) {
  const page = await browser.newPage();
  await page.setContent(SAMPLE_HTML, { waitUntil: 'load' });
  await page.pdf({ path: outPath, format: 'Letter', printBackground: true });
  await page.close();
}

/** A "scanned" PDF: the same page rasterized to a PNG and embedded as an image, no text at all. */
async function makeScannedPdf(browser, outPath) {
  const page = await browser.newPage({ viewport: { width: 816, height: 1056 }, deviceScaleFactor: 2 });
  await page.setContent(SAMPLE_HTML, { waitUntil: 'load' });
  const png = await page.screenshot({ fullPage: false });
  await page.setContent(
    `<style>@page{margin:0;size:Letter} body{margin:0} img{width:8.5in;height:11in;display:block}</style>
     <img src="data:image/png;base64,${png.toString('base64')}">`,
    { waitUntil: 'load' }
  );
  await page.pdf({ path: outPath, format: 'Letter', printBackground: true });
  await page.close();
}

async function bundleHarness() {
  await esbuild.build({
    entryPoints: [path.join(here, 'harness.js')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome130',
    outfile: path.join(build, 'harness.js'),
    logLevel: 'error',
  });
  fs.writeFileSync(
    path.join(build, 'harness.html'),
    `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="styles.css">
<style>html,body{height:100%} #scroll{position:absolute;inset:0;overflow:auto;padding:44px 20px 20px}</style>
<div id="scroll" class="viewer-scroll"></div><div id="toasts"></div><script type="module" src="harness.js"></script>`
  );
}

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
};

function serve(dir) {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    const file = path.join(dir, rel);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// Prefer an explicitly provisioned Chromium (e.g. a container image that
// ships one under /opt/pw-browsers), then Playwright's own browser cache,
// then Playwright's registry lookup (executablePath: undefined). Every root
// is probed defensively: a missing directory is skipped, not fatal.
function findChromium() {
  const roots = [
    '/opt/pw-browsers',
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ].filter(Boolean);
  for (const rootDir of roots) {
    let entries;
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue; // not provisioned here — try the next root
    }
    const hit = entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('chromium-'))
      .map((entry) => path.join(rootDir, entry.name, 'chrome-linux', 'chrome'))
      .find((candidate) => fs.existsSync(candidate));
    if (hit) return hit;
    const flat = path.join(rootDir, 'chromium', 'chrome-linux', 'chrome');
    if (fs.existsSync(flat)) return flat;
  }
  return undefined;
}

const browser = await chromium.launch({ executablePath: findChromium() });
await makeSamplePdf(browser, path.join(build, 'sample.pdf'));
await makeScannedPdf(browser, path.join(build, 'scanned.pdf'));
await bundleHarness();

const { server, port } = await serve(build);
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });

// The renderer reaches OCR through window.api (IPC in Electron). In the
// harness, route it straight into the main-process module instead.
const ocrCache = fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-ocr-'));
let ocrCalls = 0;
let ocrCacheHits = 0;
await page.exposeFunction('__ocr', (payload) => {
  ocrCalls += 1;
  return ocrPage(payload, { cacheDir: ocrCache });
});
await page.exposeFunction('__ocrCached', async (payload) => {
  const hit = await readCachedPage(payload, { cacheDir: ocrCache });
  if (hit) ocrCacheHits += 1;
  return hit;
});

const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});
page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}\n${err.stack}`));
page.on('response', (response) => {
  if (response.status() >= 400) consoleErrors.push(`${response.status()} ${response.url()}`);
});

/**
 * Hover and click with a real pointer, through the text layer. Synthetic
 * events on the highlight nodes would pass even when the layering makes
 * them unreachable — which is exactly the bug this guards against.
 */
async function realMouseChecks(page, boxes, result) {
  const check = async (name, fn, extra = {}) => {
    const value = await page.evaluate(fn);
    result.checks[name] = { value, ...extra };
    result.ok = result.ok && Boolean(value);
  };
  if (!boxes) {
    result.checks['interactive boxes were exported'] = { value: false };
    result.ok = false;
    return;
  }

  await page.mouse.move(boxes.plain.x, boxes.plain.y);
  await page.waitForTimeout(80);
  await check('plain text is not hovered', () => !document.querySelector('.hl.is-hover') && !document.querySelector('.term-tip'));

  await page.mouse.move(boxes.hl.x, boxes.hl.y);
  await page.waitForTimeout(80);
  await check('moving the real pointer over a highlight dims it', () => Boolean(document.querySelector('.hl.is-hover')));
  await check('and the cursor becomes a pointer', () => getComputedStyle(document.elementFromPoint(window.__RESULT.interactive.hl.x, window.__RESULT.interactive.hl.y)).cursor === 'pointer');

  await page.mouse.click(boxes.hl.x, boxes.hl.y);
  await page.waitForTimeout(80);
  await check('clicking it with the real pointer opens the menu', () => Boolean(document.querySelector('.hl-menu')) && window.__clicks.at(-1)?.id === 'hl_html');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(50);
  await check('escape closes it', () => !document.querySelector('.hl-menu'));

  // Selecting text across the highlight is a drag, not a click.
  await page.mouse.move(boxes.hl.left + 2, boxes.hl.y);
  await page.mouse.down();
  await page.mouse.move(boxes.hl.right - 2, boxes.hl.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(80);
  await check('dragging to select text across a highlight does not open the menu',
    () => !document.querySelector('.hl-menu') && !window.getSelection().isCollapsed);
  await page.evaluate(() => window.getSelection().removeAllRanges());

  await page.mouse.move(boxes.plain.x, boxes.plain.y);
  await page.waitForTimeout(80);
  await check('leaving the highlight restores it', () => !document.querySelector('.hl.is-hover'));

  await page.mouse.move(boxes.term.x, boxes.term.y);
  await page.waitForTimeout(80);
  await check('hovering a term with the real pointer shows its tooltip', () => document.querySelector('.term-tip')?.textContent.includes('passive receptacle') ?? false);
  await page.screenshot({ path: path.join(build, 'harness-html-tooltip.png'), fullPage: false });

  await page.mouse.click(boxes.term.x, boxes.term.y);
  await page.waitForTimeout(50);
  await check('clicking a term reports it', () => window.__termClicks.at(-1) === 'vessel');

  await page.mouse.move(boxes.foreign.x, boxes.foreign.y);
  await page.waitForTimeout(80);
  await check('a folder term tooltip names its reading', () => document.querySelector('.term-tip')?.textContent.includes('Week 2 reading') ?? false);

  await page.mouse.move(boxes.plain.x, boxes.plain.y);
  await page.waitForTimeout(80);
  await check('leaving a term hides the tooltip', () => !document.querySelector('.term-tip'));

  // Leave the menu open for the screenshot.
  await page.mouse.click(boxes.hl.x, boxes.hl.y);
  await page.mouse.move(boxes.plain.x + 300, boxes.plain.y);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(build, 'harness-html-menu.png'), fullPage: false });
}

const result = { checks: {}, ok: true };
for (const mode of ['pdf', 'html', 'scan']) {
  await page.goto(`http://127.0.0.1:${port}/harness.html?mode=${mode}`);
  await page.waitForFunction(() => window.__RESULT?.done === true, null, { timeout: 120000 });
  const partial = await page.evaluate(() => window.__RESULT);
  Object.assign(result.checks, partial.checks);
  result.ok = result.ok && partial.ok;
  result.error = result.error ?? partial.error;
  result.textSample = result.textSample ?? partial.textSample;
  result.sections = result.sections ?? partial.sections;
  if (mode === 'pdf') {
    // The per-page retry control is revealed on hover; hover so it is captured,
    // and snapshot the chrome row on its own so it can be eyeballed.
    await page.hover('.page-wrap').catch(() => {});
    await page.waitForTimeout(250);
    const chrome = await page.$('.page-chrome');
    if (chrome) {
      await chrome.screenshot({ path: path.join(build, 'harness-page-chrome.png') }).catch(() => {});
      console.log('page chrome box:', JSON.stringify(await chrome.boundingBox()));
      console.log(
        'chrome text:',
        await chrome.evaluate((el) => el.innerText.replace(/\n/g, ' | ')),
        '| button opacity:',
        await page.$eval('.page-study-retry', (el) => getComputedStyle(el).opacity)
      );
    }
  }
  if (mode === 'pdf') {
    const picker = await page.$('.card-count-demo .card-count-row');
    if (picker) await picker.screenshot({ path: path.join(build, 'harness-card-count.png') }).catch(() => {});
  }
  await page.screenshot({ path: path.join(build, `harness-${mode}.png`), fullPage: false });
  if (mode === 'html') await realMouseChecks(page, partial.interactive, result);
  if (mode === 'scan') {
    // Recognising a page means rasterising it and encoding a megabyte of PNG
    // on the renderer's main thread. A page that has been recognised before
    // must be answered from the cache without any of that: auto-study asks
    // every page in the document for its text, and doing the work anyway made
    // a study run stutter for its whole length.
    result.checks['a page already recognised is answered from the cache'] = { value: ocrCacheHits > 0, hits: ocrCacheHits };
    result.checks['and is not rasterised and sent for recognition again'] = {
      value: ocrCalls <= partial.ocrExpected,
      calls: ocrCalls,
      allowed: partial.ocrExpected,
    };
    result.ok = result.ok && ocrCacheHits > 0 && ocrCalls <= partial.ocrExpected;
  }
  if (mode === 'pdf' && partial.pdfInteractive) {
    const { x, y } = partial.pdfInteractive;
    await page.mouse.move(x, y);
    await page.waitForTimeout(80);
    result.checks['a PDF highlight is hovered through the pdf.js text layer'] = {
      value: await page.evaluate(() => Boolean(document.querySelector('.hl.is-hover'))),
    };
    await page.mouse.click(x, y);
    await page.waitForTimeout(50);
    result.checks['and clicked through it'] = { value: await page.evaluate(() => window.__pdfClick === 'hl_pdf_live') };
    result.ok = result.ok && result.checks['a PDF highlight is hovered through the pdf.js text layer'].value && result.checks['and clicked through it'].value;
  }
}

await page.close();
await browser.close();
server.close();
await terminateOcr();

console.log('\n--- harness checks ---');
for (const [name, entry] of Object.entries(result.checks)) {
  const detail = Object.entries(entry)
    .filter(([key]) => key !== 'value')
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');
  console.log(`${entry.value ? '  ok  ' : ' FAIL '} ${name}${detail ? `   (${detail})` : ''}`);
}
if (result.textSample) console.log(`\ntext sample: ${JSON.stringify(result.textSample.slice(0, 120))}`);
if (result.sections) console.log(`sections: ${JSON.stringify(result.sections)}`);
if (result.error) console.log(`\nERROR:\n${result.error}`);
if (consoleErrors.length) console.log(`\nconsole errors:\n${consoleErrors.join('\n')}`);

console.log(`\nresult: ${result.ok ? 'ALL CHECKS PASSED' : 'FAILURES PRESENT'}`);
process.exit(result.ok ? 0 : 1);
