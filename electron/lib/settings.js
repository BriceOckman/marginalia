import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULTS = {
  model: 'anthropic/claude-sonnet-4.5',
  // Both auto features send document text to OpenRouter (and spend the
  // user's key) without a click, so they are opt-in: off until the user
  // turns them on in Settings. Existing saved settings are unaffected —
  // these are only the defaults a fresh profile starts from.
  autoOverview: false,
  autoStudy: false,
  autoStudyMaxPages: 60,
  maxContextChars: 120000,
  requestTimeoutMs: 120000,
  reasoningEffort: 'none',
  // The width of the pane on the right of the reader, in px. The renderer
  // clamps it to the window it actually has; this is only what was last set.
  paneWidth: 420,
  // Whether the right-hand pane is snapped fully closed. The last open width
  // stays in paneWidth so reopening restores it.
  paneClosed: false,
};

function userDataFile(name) {
  return path.join(app.getPath('userData'), name);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/* ---------------- settings ---------------- */

function rawSettings() {
  const stored = readJson(userDataFile('settings.json'), {});
  // Model ids on OpenRouter are namespaced ("vendor/model"). A bare id is left
  // over from the earlier direct-Anthropic build and would 404, so reset it.
  if (stored.model && !String(stored.model).includes('/')) delete stored.model;
  return { ...DEFAULTS, ...stored };
}

/**
 * The API key is stored encrypted with Electron's safeStorage (Keychain-backed
 * on macOS) when available, and never crosses the IPC boundary in plaintext.
 */
export function getApiKey() {
  const s = rawSettings();
  if (s.apiKeyEncrypted) {
    try {
      return safeStorage.decryptString(Buffer.from(s.apiKeyEncrypted, 'base64'));
    } catch {
      return null;
    }
  }
  return s.apiKeyPlain || process.env.OPENROUTER_API_KEY || null;
}

export function getSettings() {
  const s = rawSettings();
  const key = getApiKey();
  return {
    model: s.model,
    autoOverview: s.autoOverview,
    autoStudy: s.autoStudy,
    autoStudyMaxPages: s.autoStudyMaxPages,
    maxContextChars: s.maxContextChars,
    requestTimeoutMs: s.requestTimeoutMs,
    reasoningEffort: s.reasoningEffort,
    paneWidth: s.paneWidth,
    paneClosed: Boolean(s.paneClosed),
    hasApiKey: Boolean(key),
    apiKeyHint: key ? `…${key.slice(-4)}` : null,
    keyStorage: s.apiKeyEncrypted ? 'encrypted' : s.apiKeyPlain ? 'plaintext' : 'none',
  };
}

export function setSettings(patch = {}) {
  const current = rawSettings();
  const next = { ...current };

  for (const field of ['model', 'autoOverview', 'autoStudy', 'autoStudyMaxPages', 'maxContextChars', 'requestTimeoutMs', 'reasoningEffort', 'paneWidth', 'paneClosed']) {
    if (patch[field] !== undefined) next[field] = patch[field];
  }

  if (patch.apiKey !== undefined) {
    delete next.apiKeyPlain;
    delete next.apiKeyEncrypted;
    const key = String(patch.apiKey).trim();
    if (key) {
      if (safeStorage.isEncryptionAvailable()) {
        next.apiKeyEncrypted = safeStorage.encryptString(key).toString('base64');
      } else {
        next.apiKeyPlain = key;
      }
    }
  }

  writeJson(userDataFile('settings.json'), next);
  return getSettings();
}

/* ---------------- recents ---------------- */

export function getRecents() {
  const list = readJson(userDataFile('recents.json'), []);
  return list.filter((entry) => entry?.path && fs.existsSync(entry.path));
}

export function addRecent(entry) {
  const list = getRecents().filter((item) => item.path !== entry.path);
  list.unshift({ ...entry, openedAt: new Date().toISOString() });
  const trimmed = list.slice(0, 40);
  writeJson(userDataFile('recents.json'), trimmed);
  return trimmed;
}

export function removeRecent(filePath) {
  const list = getRecents().filter((item) => item.path !== filePath);
  writeJson(userDataFile('recents.json'), list);
  return list;
}

/** Where converted DOCX HTML is cached, keyed by content hash. */
export function cacheDir() {
  const dir = path.join(app.getPath('userData'), 'render-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
