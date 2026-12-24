import { app, BrowserWindow, dialog, ipcMain, protocol, session, shell, net } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadDocument, listSupported } from './lib/docs.js';
import { getSettings, setSettings } from './lib/settings.js';
import {
  summarizeOverview,
  summarizeSection,
  explain,
  explainStream,
  suggestDefinition,
  listModels,
  extractStudyItems,
  digestChunk,
  overviewFromDigests,
  generateQuizQuestions,
  groupSimilarTerms,
  mergeCards,
} from './lib/ai.js';
import { buildApkg } from './lib/anki.js';
import { ocrPage, readCachedPage, terminateOcr } from './lib/ocr.js';
import {
  importDocument,
  listLibrary,
  removeEntry,
  getEntry,
  touch,
  readEntrySidecar,
  writeEntrySidecar,
} from './lib/library.js';
import {
  listFolders,
  createFolder,
  renameFolder,
  deleteFolder,
  setFolderReadings,
  foldersForReading,
  aggregateFolder,
  readDeck,
  writeDeck,
  clearDeck,
  readFolderQuizzes,
  writeFolderQuizzes,
  readFolderNotes,
  writeFolderNotes,
} from './lib/folders.js';
import { readJobs, writeJobs } from './lib/bgjobs.js';
import { startQuizJob, cancelQuizJob, startFolderQuizJob } from './lib/quizjobs.js';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILD_DIR = path.join(__dirname, '..', 'build');

/**
 * Test hook: `electron . --smoke-user-data=/tmp/xyz` isolates the profile
 * (settings, background jobs) and, when running from source, the library, so
 * the headless smoke test never touches real user data. Only active when the
 * flag is passed explicitly.
 */
const smokeArg = process.argv.find((a) => a.startsWith('--smoke-user-data='));
const SMOKE_DATA = smokeArg ? smokeArg.slice('--smoke-user-data='.length) : null;
if (SMOKE_DATA) app.setPath('userData', SMOKE_DATA);

/**
 * Where the library lives. Running from source, it's `library/` in the project
 * folder so it's easy to browse and back up. A packaged app can't write into
 * its own bundle, so it falls back to the user-data directory.
 */
function libraryRoot() {
  const root = app.isPackaged
    ? path.join(app.getPath('userData'), 'library')
    : SMOKE_DATA
      ? path.join(SMOKE_DATA, 'library')
      : path.join(__dirname, '..', 'library');
  fs.mkdirSync(root, { recursive: true });
  return root;
}

let mainWindow = null;

// The renderer is served from a custom standard/secure scheme rather than file://
// so that ES module workers (pdf.js) and normal fetch() both behave.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

// Explicit types: module scripts and workers are refused by Chromium unless the
// response is served as JavaScript, and wasm streaming needs application/wasm.
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    // Only app://bundle/<path> is served; any other host is refused.
    if (url.hostname !== 'bundle') {
      return new Response('Forbidden', { status: 403 });
    }
    let rel;
    try {
      rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    const target = path.resolve(BUILD_DIR, rel);
    // Refuse anything that escapes the build directory.
    const relToBuild = path.relative(BUILD_DIR, target);
    if (relToBuild === '..' || relToBuild.startsWith(`..${path.sep}`) || path.isAbsolute(relToBuild)) {
      return new Response('Forbidden', { status: 403 });
    }
    const res = await net.fetch(pathToFileURL(target).toString());
    const type = MIME[path.extname(target).toLowerCase()];
    if (!type) return res;
    const headers = new Headers(res.headers);
    headers.set('Content-Type', type);
    return new Response(res.body, { status: res.status, headers });
  });
}

/** Open an http(s) URL in the real browser; anything else is ignored. */
function openExternalHttp(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname) {
      shell.openExternal(url.toString());
    }
  } catch {
    // Not a parseable URL — nothing to open.
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#f6f5f2',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Chromium pauses timers and animation frames for a window it thinks
      // nobody is looking at. This app is meant to keep working while
      // minimised — auto-study runs for minutes — and a paused frame loop
      // stalls pdf.js mid-render as well as our own painting.
      backgroundThrottling: false,
    },
  });

  mainWindow.loadURL('app://bundle/index.html');

  // External links open in the real browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalHttp(url);
    return { action: 'deny' };
  });

  // The window may only ever display the bundled app. Any in-frame
  // navigation or redirect to another origin is refused, and http(s)
  // targets are handed to the real browser instead — otherwise a page
  // rendered from an untrusted document could navigate the window away
  // and inherit the preload bridge (window.api).
  const guardNavigation = (event, url) => {
    if (url.startsWith('app://bundle/')) return;
    event.preventDefault();
    openExternalHttp(url);
  };
  mainWindow.webContents.on('will-navigate', guardNavigation);
  mainWindow.webContents.on('will-redirect', guardNavigation);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  // The app never needs device permissions (camera, mic, geolocation,
  // notifications, …); deny every request outright.
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  registerAppProtocol();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  terminateOcr().catch(() => {});
});

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

/** Wrap a handler so renderer-side callers get {ok,data} | {ok:false,error} instead of raw throws. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      // Only the bundled app may use IPC. A frame that navigated anywhere
      // else (or a subframe) gets nothing.
      const senderUrl = event.senderFrame?.url ?? '';
      if (!senderUrl.startsWith('app://bundle/')) {
        throw new Error(`IPC ${channel} refused for sender ${senderUrl || '(unknown)'}`);
      }
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      console.error(`[ipc:${channel}]`, err);
      return { ok: false, error: err?.message ?? String(err) };
    }
  });
}

handle('dialog:openDocument', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'Documents', extensions: listSupported() }],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  return res.filePaths[0];
});

handle('dialog:openDocuments', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Documents', extensions: listSupported() }],
  });
  if (res.canceled) return null;
  return res.filePaths;
});

/**
 * Paths the user personally picked in a save dialog. Export handlers may
 * only write to a path in this set (consumed on use) — otherwise a
 * compromised renderer could overwrite any file it can name.
 */
const dialogChosenPaths = new Set();

handle('dialog:saveFile', async ({ defaultName, extension, label }) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName,
    filters: [{ name: label ?? 'File', extensions: [extension] }],
  });
  if (res.canceled) return null;
  dialogChosenPaths.add(res.filePath);
  return res.filePath;
});

/* ---- library: every document is a copy inside library/<id>/ ---- */

handle('library:import', (sourcePath) => importDocument(libraryRoot(), sourcePath));
handle('library:list', () => listLibrary(libraryRoot()));
handle('library:remove', (id) => removeEntry(libraryRoot(), id));
handle('library:reveal', (id) => {
  const { paths } = getEntry(libraryRoot(), id);
  shell.showItemInFolder(paths.doc);
  return true;
});
handle('library:root', () => libraryRoot());

handle('doc:load', async (id) => {
  const root = libraryRoot();
  const { meta, paths } = getEntry(root, id);
  touch(root, meta);
  const doc = await loadDocument(paths.doc, { cacheDir: paths.cache });
  return { ...doc, libraryId: id, importedFrom: meta.importedFrom };
});

handle('sidecar:read', (id) => readEntrySidecar(libraryRoot(), id));
handle('sidecar:write', (id, data) => writeEntrySidecar(libraryRoot(), id, data));

handle('settings:get', () => getSettings());
handle('settings:set', (patch) => setSettings(patch));


handle('ai:overview', (payload) => summarizeOverview(payload));
handle('ai:section', (payload) => summarizeSection(payload));
handle('ai:explain', (payload) => explain(payload));
handle('ai:define', (payload) => suggestDefinition(payload));

/**
 * Live Ask streams. `ai:explainStart` returns a stream id immediately while
 * the answer builds in the background; tokens arrive as `ask:token` events,
 * the assembled answer as `ask:done`, and failures as `ask:error` (carrying
 * the partial text so the renderer can keep it). `ai:explainCancel` stops a
 * stream mid-answer — the main process then emits `ask:done` with
 * `cancelled: true` and whatever arrived so far.
 */
const askStreams = new Map();
let askStreamSeq = 0;

function startAskStream(payload) {
  const id = `ask-${Date.now().toString(36)}-${(askStreamSeq += 1)}`;
  const controller = new AbortController();
  askStreams.set(id, controller);
  (async () => {
    let partial = '';
    try {
      let via = 'document';
      for await (const event of explainStream({ ...payload, signal: controller.signal })) {
        if (event.type === 'token') {
          partial += event.text;
          emitToRenderer('ask:token', { id, text: event.text });
        } else if (event.type === 'via') {
          via = event.via;
          emitToRenderer('ask:via', { id, via });
        } else if (event.type === 'done') {
          via = event.via ?? via;
          emitToRenderer('ask:done', { id, text: event.text, model: event.model, cancelled: false, via });
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        emitToRenderer('ask:done', { id, text: partial, cancelled: true, via });
      } else {
        emitToRenderer('ask:error', { id, error: err?.message ?? String(err), partial });
      }
    } finally {
      askStreams.delete(id);
    }
  })();
  return id;
}

handle('ai:explainStart', (payload) => startAskStream(payload));
handle('ai:explainCancel', (id) => {
  askStreams.get(id)?.abort();
  return true;
});
handle('ai:models', () => listModels());
handle('ai:study', (payload) => extractStudyItems(payload));
handle('ai:digest', (payload) => digestChunk(payload));
handle('ai:overviewFrom', (payload) => overviewFromDigests(payload));
handle('ai:quiz', (payload) => generateQuizQuestions(payload));

/** Quiz builds run detached in the main process; progress lands via events. */
function emitToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}
handle('quiz:start', (spec) => startQuizJob(spec, emitToRenderer, { generateQuizQuestions }));
handle('quiz:cancel', (jobId) => cancelQuizJob(jobId));
// Folder quiz jobs share the job map, so quiz:cancel stops them too; the
// folderquiz:cancel alias just reads better at the call site.
handle('folderquiz:start', (spec) => startFolderQuizJob(spec, emitToRenderer, { generateQuizQuestions }));
handle('folderquiz:cancel', (jobId) => cancelQuizJob(jobId));
handle('ai:groupTerms', (payload) => groupSimilarTerms(payload));
handle('ai:mergeCards', (payload) => mergeCards(payload));

/* ---- folders: named sets of readings; they own no files ---- */

handle('folders:list', () => listFolders(libraryRoot()));
handle('folders:create', (name) => createFolder(libraryRoot(), name));
handle('folders:rename', (id, name) => renameFolder(libraryRoot(), id, name));
handle('folders:delete', (id) => deleteFolder(libraryRoot(), id));
handle('folders:setReadings', (id, readingIds) => setFolderReadings(libraryRoot(), id, readingIds));
handle('folders:forReading', (readingId) => foldersForReading(libraryRoot(), readingId));
handle('folders:aggregate', (id) => aggregateFolder(libraryRoot(), id));
handle('folders:deckRead', (id) => readDeck(libraryRoot(), id));
handle('folders:deckWrite', (id, deck) => writeDeck(libraryRoot(), id, deck));
handle('folders:deckClear', (id) => clearDeck(libraryRoot(), id));
handle('folders:quizzesRead', (id) => readFolderQuizzes(libraryRoot(), id));
handle('folders:quizzesWrite', (id, quizzes) => writeFolderQuizzes(libraryRoot(), id, quizzes));
handle('folders:notesRead', (id) => readFolderNotes(libraryRoot(), id));
handle('folders:notesWrite', (id, sheet) => writeFolderNotes(libraryRoot(), id, sheet));

handle('anki:export', (payload) => {
  const outPath = payload?.outPath;
  if (typeof outPath !== 'string' || !dialogChosenPaths.has(outPath)) {
    throw new Error('Export path was not chosen in the save dialog.');
  }
  dialogChosenPaths.delete(outPath);
  if (path.extname(outPath).toLowerCase() !== '.apkg') {
    throw new Error('Export path must end in .apkg');
  }
  return buildApkg(payload);
});
handle('ocr:page', (payload) => {
  // OCR results live with the document they belong to.
  const { paths } = getEntry(libraryRoot(), payload.libraryId);
  return ocrPage(payload, { cacheDir: paths.ocr });
});

// Cache-only: lets the renderer skip rasterising and encoding a page it has
// already had recognized, which is most pages most of the time.
handle('ocr:cached', (payload) => {
  const { paths } = getEntry(libraryRoot(), payload.libraryId);
  return readCachedPage(payload, { cacheDir: paths.ocr });
});

/* ---- background-study job queue (persisted between launches) ---- */

handle('bgjobs:read', () => readJobs());
handle('bgjobs:write', (jobs) => writeJobs(jobs));
