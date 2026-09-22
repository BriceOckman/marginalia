const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * Every call returns the resolved value, or throws with the main-process error
 * message. Keeps renderer code free of {ok,error} plumbing.
 */
async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res || res.ok !== true) {
    throw new Error(res?.error ?? `IPC ${channel} failed`);
  }
  return res.data;
}

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,

  // Dropped files no longer expose .path in modern Electron.
  getPathForFile: (file) => webUtils.getPathForFile(file),

  openDocumentDialog: () => call('dialog:openDocument'),
  openDocumentsDialog: () => call('dialog:openDocuments'),
  saveFileDialog: (opts) => call('dialog:saveFile', opts),

  // Library: documents are copied in on import and addressed by id after that.
  importDocument: (sourcePath) => call('library:import', sourcePath),
  listLibrary: () => call('library:list'),
  removeFromLibrary: (id) => call('library:remove', id),
  revealInLibrary: (id) => call('library:reveal', id),
  libraryRoot: () => call('library:root'),

  // Folders group readings; they hold no files of their own.
  folders: {
    list: () => call('folders:list'),
    create: (name) => call('folders:create', name),
    rename: (id, name) => call('folders:rename', id, name),
    remove: (id) => call('folders:delete', id),
    setReadings: (id, readingIds) => call('folders:setReadings', id, readingIds),
    forReading: (readingId) => call('folders:forReading', readingId),
    aggregate: (id) => call('folders:aggregate', id),
    readDeck: (id) => call('folders:deckRead', id),
    writeDeck: (id, deck) => call('folders:deckWrite', id, deck),
    clearDeck: (id) => call('folders:deckClear', id),
    readQuizzes: (id) => call('folders:quizzesRead', id),
    writeQuizzes: (id, quizzes) => call('folders:quizzesWrite', id, quizzes),
    readNotes: (id) => call('folders:notesRead', id),
    writeNotes: (id, sheet) => call('folders:notesWrite', id, sheet),
  },

  loadDocument: (id) => call('doc:load', id),
  readSidecar: (id) => call('sidecar:read', id),
  writeSidecar: (id, data) => call('sidecar:write', id, data),

  getSettings: () => call('settings:get'),
  setSettings: (patch) => call('settings:set', patch),

  ai: {
    overview: (payload) => call('ai:overview', payload),
    section: (payload) => call('ai:section', payload),
    explain: (payload) => call('ai:explain', payload),
    define: (payload) => call('ai:define', payload),
    study: (payload) => call('ai:study', payload),
    digest: (payload) => call('ai:digest', payload),
    overviewFrom: (payload) => call('ai:overviewFrom', payload),
    quiz: (payload) => call('ai:quiz', payload),
    groupTerms: (payload) => call('ai:groupTerms', payload),
    mergeCards: (payload) => call('ai:mergeCards', payload),
    // Live Ask: explainStream starts the stream and resolves with its id;
    // tokens, completion and errors arrive via the onAsk* subscriptions.
    explainStream: (payload) => call('ai:explainStart', payload),
    explainCancel: (id) => call('ai:explainCancel', id),
    onAskToken: (cb) => subscribe('ask:token', cb),
    onAskVia: (cb) => subscribe('ask:via', cb),
    onAskDone: (cb) => subscribe('ask:done', cb),
    onAskError: (cb) => subscribe('ask:error', cb),
  },

  listModels: () => call('ai:models'),
  exportAnki: (payload) => call('anki:export', payload),
  ocrPage: (payload) => call('ocr:page', payload),
  ocrCached: (payload) => call('ocr:cached', payload),
  showItemInFolder: (filePath) => call('shell:showItem', filePath),

  // Background-study job queue, persisted by the main process.
  bgJobs: {
    read: () => call('bgjobs:read'),
    write: (jobs) => call('bgjobs:write', jobs),
  },

  // Quiz builds run detached in the main process; progress and completion
  // arrive as events. Each on* returns an unsubscribe function.
  quiz: {
    start: (spec) => call('quiz:start', spec),
    cancel: (jobId) => call('quiz:cancel', jobId),
    onProgress: (cb) => subscribe('quiz:progress', cb),
    onDone: (cb) => subscribe('quiz:done', cb),
  },

  // Folder quiz builds run detached in the main process, one model request
  // per (reading, unit) slot; progress and completion arrive as events.
  folderQuiz: {
    start: (spec) => call('folderquiz:start', spec),
    cancel: (jobId) => call('folderquiz:cancel', jobId),
    onProgress: (cb) => subscribe('folderquiz:progress', cb),
    onDone: (cb) => subscribe('folderquiz:done', cb),
  },
});

/** Listen for a main-process event; returns an unsubscribe function. */
function subscribe(channel, cb) {
  const fn = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
}
