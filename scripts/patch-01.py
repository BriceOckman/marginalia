#!/usr/bin/env python3
"""One-off patch: fix hidden overlays, move swatches right, pad title bar, parallel PDF sizing."""
import re, sys, pathlib

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '.')
changed = []

def patch(rel, fn):
    p = root / rel
    s = p.read_text()
    out = fn(s)
    if out != s:
        p.write_text(out)
        changed.append(rel)
    else:
        print(f'  (no change) {rel}')

# 1. styles.css — the [hidden] override, traffic-light padding, swatch divider order
def css(s):
    s = s.replace(
        "* {\n  box-sizing: border-box;\n}\n",
        "* {\n  box-sizing: border-box;\n}\n\n"
        "/* Author rules like `display: flex` would otherwise defeat the `hidden` attribute. */\n"
        "[hidden] {\n  display: none !important;\n}\n", 1)
    s = s.replace(
        ".titlebar-inner {\n  display: flex;",
        ".titlebar-inner {\n  display: flex;", 1)
    s = s.replace(
        "/* macOS traffic lights sit top-left; keep controls clear of them. */", "", 1)
    s = s.replace(
        ".doc-identity {\n  display: flex;",
        "/* macOS window controls sit top-left; keep our own controls clear of them. */\n"
        "body.platform-darwin .titlebar-inner {\n  padding-left: 84px;\n}\n\n"
        ".doc-identity {\n  display: flex;", 1)
    return s
patch('src/styles.css', css)

# 2. index.html — colors on the right of the selection toolbar
def html(s):
    old = ('      <div class="selection-toolbar" id="selection-toolbar" hidden>\n'
           '        <div class="swatches" id="swatches"></div>\n'
           '        <span class="divider"></span>\n'
           '        <button class="tool" data-action="note" title="Add a note">Note</button>\n'
           '        <button class="tool" data-action="card" title="Make a flashcard">Card</button>\n'
           '        <button class="tool" data-action="explain" title="Explain this">Explain</button>\n'
           '      </div>')
    new = ('      <div class="selection-toolbar" id="selection-toolbar" hidden>\n'
           '        <button class="tool" data-action="note" title="Add a note">Note</button>\n'
           '        <button class="tool" data-action="card" title="Make a flashcard">Card</button>\n'
           '        <button class="tool" data-action="explain" title="Explain this">Explain</button>\n'
           '        <span class="divider"></span>\n'
           '        <div class="swatches" id="swatches"></div>\n'
           '      </div>')
    assert old in s, 'selection toolbar markup not found'
    return s.replace(old, new, 1)
patch('src/index.html', html)

# 3. main.js — tag the body with the platform so CSS can pad for traffic lights
def js(s):
    old = "async function boot() {\n  app.settings = await window.api.getSettings();"
    new = ("async function boot() {\n"
           "  document.body.classList.add(`platform-${window.api.platform}`);\n"
           "  app.settings = await window.api.getSettings();")
    assert old in s
    return s.replace(old, new, 1)
patch('src/main.js', js)

# 4. viewer/pdf.js — measure page sizes in parallel instead of one page at a time
def pdf(s):
    old = ("  const baseSizes = [];\n"
           "  for (let n = 1; n <= pdf.numPages; n += 1) {\n"
           "    // eslint-disable-next-line no-await-in-loop\n"
           "    const viewport = await baseViewport(n);\n"
           "    baseSizes.push({ width: viewport.width, height: viewport.height });\n"
           "  }\n")
    new = ("  // Measure every page up front so the scrollbar is right from the start, but\n"
           "  // let the worker batch the requests rather than round-tripping per page.\n"
           "  const baseSizes = await Promise.all(\n"
           "    Array.from({ length: pdf.numPages }, async (_, i) => {\n"
           "      const viewport = await baseViewport(i + 1);\n"
           "      return { width: viewport.width, height: viewport.height };\n"
           "    })\n"
           "  );\n")
    assert old in s
    return s.replace(old, new, 1)
patch('src/viewer/pdf.js', pdf)

print('patched:', ', '.join(changed))
