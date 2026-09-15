// Headless Electron smoke test, driven by Playwright's Electron support.
//
// Launches the real app with an isolated profile (--smoke-user-data, see
// electron/main.js) and fails on any renderer console error or uncaught page
// error. Covers:
//   1. boot: the library view renders, window.api works, listLibrary() resolves.
//   2. background-study UI flow (no network needed): a fixture PDF is imported,
//      the context menu offers "Background study…", the range dialog defaults
//      to the unstudied pages, Cancel queues nothing, and Start with a dummy
//      API key runs the job into the breaker so the row surfaces the failure
//      state from issue #1's edge cases.
//
// Run:  npm run test:electron            (needs a display)
// CI:   xvfb-run -a npm run test:electron

import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const OUT_DIR = path.join(ROOT, 'test-results', 'electron-smoke');
const FIXTURE = path.join(ROOT, 'test', 'electron', 'fixtures', 'three-pages.pdf');
fs.mkdirSync(OUT_DIR, { recursive: true });

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-smoke-'));
const failures = [];
const note = (msg) => console.log(`[smoke] ${msg}`);
const fail = (msg) => failures.push(msg);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll until fn returns truthy (or timeout). Returns the last value. */
async function waitFor(fn, { timeout = 15000, interval = 250, what = 'condition' } = {}) {
  const start = Date.now();
  let last;
  for (;;) {
    last = await fn();
    if (last) return last;
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(interval);
  }
}

let app;
let window;
try {
  app = await electron.launch({
    cwd: ROOT,
    args: ['.', `--smoke-user-data=${profile}`],
  });

  // Attach error listeners as early as possible: the 'window' event fires
  // when the page is created, before firstWindow() resolves.
  const seen = new Promise((resolve) => {
    app.on('window', (w) => {
      if (window) return;
      window = w;
      w.on('console', (msg) => {
        // The app's own bracketed diagnostic logs ([autostudy], [bgstudy],
        // [quiz]) are intentional; everything else erroring to the console
        // is unexpected.
        if (msg.type() === 'error' && !/^\[(autostudy|bgstudy|quiz)\]/.test(msg.text())) {
          fail(`console.error: ${msg.text()}`);
        }
      });
      w.on('pageerror', (err) => fail(`pageerror: ${err.message}`));
      resolve();
    });
  });
  window = await app.firstWindow();
  await seen;

  /* ---------- 1. boot ---------- */

  await window.waitForSelector('#library', { timeout: 30000 });
  note('library view rendered');

  const title = await window.title();
  if (title !== 'Marginalia') fail(`unexpected title: ${JSON.stringify(title)}`);

  const apiType = await window.evaluate(() => typeof window.api);
  if (apiType !== 'object') fail(`window.api is ${apiType}, expected object`);

  const library = await window.evaluate(() => window.api.listLibrary());
  if (!Array.isArray(library)) fail('window.api.listLibrary() did not return an array');
  else note(`listLibrary() ok (${library.length} entries)`);

  await window.screenshot({ path: path.join(OUT_DIR, 'library.png') });

  /* ---------- 2. background-study UI flow ---------- */

  // A dummy key enables the menu item; reload so the renderer picks it up.
  // requestTimeoutMs is shortened so the (expected) model failure below
  // surfaces quickly even on a dead network; the breaker path is unchanged.
  await window.evaluate(() =>
    window.api.setSettings({ apiKey: 'smoke-test-key', requestTimeoutMs: 8000 })
  );
  await window.reload();
  await window.waitForSelector('#library', { timeout: 30000 });
  const hasKey = await window.evaluate(() => window.api.getSettings().then((s) => s.hasApiKey));
  if (!hasKey) fail('renderer did not pick up the dummy API key after reload');
  note('dummy API key set');

  const entry = await window.evaluate((p) => window.api.importDocument(p), FIXTURE);
  if (!entry?.id) fail('importDocument did not return an entry');
  await window.reload();
  await window.waitForSelector('#library', { timeout: 30000 });
  const row = window.locator(`li[data-entry-id="${entry.id}"]`);
  await row.waitFor({ timeout: 10000 });
  note(`imported fixture: ${entry.name}`);

  /** Right-click the row and return the visible context menu. */
  async function openRowMenu() {
    await row.click({ button: 'right' });
    const menu = window.locator('.ctx-menu');
    await menu.waitFor({ timeout: 5000 });
    return menu;
  }
  const menuItem = (menu, text) => menu.locator('.ctx-item', { hasText: text }).first();

  // Menu offers an enabled "Background study…" (exact label: not the
  // needs-key variant, not the already-queued variant).
  let menu = await openRowMenu();
  let item = menuItem(menu, 'Background study');
  if (await item.isDisabled()) fail('Background study menu item disabled despite API key');
  if ((await item.textContent()).trim() !== 'Background study…') {
    fail(`menu label: ${JSON.stringify(await item.textContent())}`);
  }
  note('context menu offers Background study…');
  await item.click();

  // Range dialog: defaults to the unstudied pages of the 2-page fixture.
  const modal = window.locator('#modal');
  await modal.waitFor({ timeout: 5000 });
  const heading = await modal.locator('h2').textContent();
  if (heading.trim() !== 'Background study') fail(`dialog heading: ${heading}`);
  const startButton = modal.locator('button.btn-primary');
  await waitFor(
    async () => !(await startButton.isDisabled()),
    { timeout: 20000, what: 'range dialog to load the page count' }
  );
  const [fromInput, toInput] = await modal.locator('input[type="number"]').all();
  const fromVal = await fromInput.inputValue();
  const toVal = await toInput.inputValue();
  if (fromVal !== '1' || toVal !== '3') fail(`range defaults: from=${fromVal} to=${toVal}, expected 1..3`);
  const hint = await modal.locator('p.hint').textContent();
  if (!hint.includes('3 pages, none studied yet.')) fail(`range hint: ${hint}`);
  note('range dialog defaults to unstudied pages (1–3)');

  // Cancel queues nothing.
  await modal.locator('.modal-actions button.btn', { hasText: 'Cancel' }).click();
  await waitFor(
    async () => window.evaluate(() => document.getElementById('modal-backdrop').hidden),
    { what: 'dialog to close' }
  );
  const jobsAfterCancel = await window.evaluate(() => window.api.bgJobs.read());
  if (jobsAfterCancel.length !== 0) fail(`cancel queued a job: ${JSON.stringify(jobsAfterCancel)}`);
  note('dialog Cancel queues nothing');

  // Start queues the job; the row shows live status.
  menu = await openRowMenu();
  await menuItem(menu, 'Background study').click();
  await modal.waitFor({ timeout: 5000 });
  const start2 = modal.locator('button.btn-primary');
  await waitFor(async () => !(await start2.isDisabled()), { timeout: 20000, what: 'range dialog (2nd open)' });
  await start2.click();
  const queued = await waitFor(
    async () => {
      const jobs = await window.evaluate(() => window.api.bgJobs.read());
      return jobs.length === 1 && jobs[0].libraryId === entry.id ? jobs : null;
    },
    { what: 'job to persist in the queue' }
  );
  note(`job queued (pp. ${queued[0].from}–${queued[0].to})`);
  const status = row.locator('.bg-status');
  await waitFor(async () => (await status.count()) > 0, { what: 'row status to appear' });
  note(`row status: ${(await status.textContent()).trim()}`);

  // The dummy key is rejected by OpenRouter; the breaker trips and the row
  // surfaces the failure instead of going silent.
  const failedStatus = row.locator('.bg-status.failed');
  await waitFor(async () => (await failedStatus.count()) > 0, {
    timeout: 120000,
    what: 'breaker failure to surface on the row',
  });
  const failedText = (await failedStatus.textContent()).trim();
  if (!failedText.startsWith('Background study failed')) fail(`failure row: ${failedText}`);
  note(`row failure state: ${failedText.slice(0, 80)}`);
  await window.screenshot({ path: path.join(OUT_DIR, 'bgstudy-failed.png') });
} catch (err) {
  fail(`launch/assert failed: ${err.message}`);
} finally {
  await app?.close().catch(() => {});
}

if (failures.length > 0) {
  console.error('[smoke] FAILURES:');
  for (const f of failures) console.error(`[smoke]   - ${f}`);
  process.exit(1);
}
console.log('[smoke] PASS');
