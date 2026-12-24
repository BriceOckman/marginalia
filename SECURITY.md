# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's
[private vulnerability reporting](https://github.com/BriceOckman/marginalia/security/advisories/new)
for this repository. Do not open a public issue for a security problem.
You should get a response within a week; the fix will be credited unless
you prefer otherwise.

Supported version: the latest commit on `main` (there are no tagged
releases yet).

## Security model

Marginalia is a desktop app that opens documents you may not trust —
PDFs, saved web pages, and Word files — so it treats document content
and everything arriving from the renderer as untrusted:

- The renderer is sandboxed, with `contextIsolation` on and
  `nodeIntegration` off. In-window navigation is pinned to the bundled
  app; external links open in the system browser.
- Document HTML is sanitized with DOMPurify and stripped of `id`,
  `name`, and all but two styling classes before it joins the app's DOM,
  so a document can't impersonate app UI or hijack its element lookups.
- Every file path the main process builds from renderer-supplied values
  is validated (id shapes, path containment) before use, and Anki export
  only writes to a path the user picked in the save dialog.
- pdf.js runs with eval, scripting, and XFA disabled.

Your OpenRouter API key is yours: it is stored encrypted with
Electron's `safeStorage` (OS keychain) when available, is never sent
anywhere except `openrouter.ai`, and is never exposed to the renderer —
the UI only ever sees that a key exists and its last four characters.
If `safeStorage` is unavailable the key falls back to plaintext storage
in the app's settings file (mode `0600`); the Settings screen shows
which mode is in use. You can avoid storing the key at all by setting
`OPENROUTER_API_KEY` in the environment.

The automatic AI features (auto-overview, auto-study) are off by
default; see "What leaves your machine" in the README for the full
data-flow picture.
