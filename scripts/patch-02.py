#!/usr/bin/env python3
"""Patch 02: create flashcards without a highlight (+ New card button, ⌘N)."""
import sys, pathlib

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '.')
changed = []

def patch(rel, pairs):
    p = root / rel
    s = p.read_text()
    for old, new in pairs:
        assert old in s, f'{rel}: anchor not found:\n{old[:80]}'
        s = s.replace(old, new, 1)
    p.write_text(s)
    changed.append(rel)

# --- panels.js: header button + data-id on each card so we can focus it ---
patch('src/ui/panels.js', [
    (
        "    el('div', { style: 'flex:1' }),\n"
        "    el('button', {\n"
        "      class: 'btn',\n"
        "      text: 'Export to Anki',\n"
        "      disabled: cards.length === 0,\n"
        "      onclick: () => app.exportAnki(),\n"
        "    })\n"
        "  );\n"
        "  host.append(header);\n",
        "    el('div', { style: 'flex:1' }),\n"
        "    el('button', {\n"
        "      class: 'btn btn-primary',\n"
        "      text: '+ New card',\n"
        "      title: 'Create a blank card (⌘N)',\n"
        "      onclick: () => app.newCard(),\n"
        "    }),\n"
        "    el('button', {\n"
        "      class: 'btn',\n"
        "      text: 'Export to Anki',\n"
        "      disabled: cards.length === 0,\n"
        "      onclick: () => app.exportAnki(),\n"
        "    })\n"
        "  );\n"
        "  host.append(header);\n",
    ),
    (
        "      emptyState(\n"
        "        'No flashcards yet',\n"
        "        'Highlight a term or passage and choose “Card”. The highlighted text becomes the front; ' +\n"
        "          'write the back yourself or have it drafted for you.'\n"
        "      )\n",
        "      emptyState(\n"
        "        'No flashcards yet',\n"
        "        'Highlight a term or passage and choose “Card” to make one from the text, or use ' +\n"
        "          '“+ New card” to write one from scratch.'\n"
        "      )\n",
    ),
    (
        "  return el(\n"
        "    'div',\n"
        "    { class: 'card-item' },\n",
        "  return el(\n"
        "    'div',\n"
        "    { class: 'card-item', 'data-id': card.id },\n",
    ),
])

# --- main.js: newCard action + ⌘N ---
patch('src/main.js', [
    (
        "  createCardFromAnnotation,\n"
        "  askAbout,\n",
        "  createCardFromAnnotation,\n"
        "  newCard,\n"
        "  askAbout,\n",
    ),
    (
        "    } else if (meta && event.key === 'o') {\n"
        "      event.preventDefault();\n"
        "      dom.btnOpen.click();\n",
        "    } else if (meta && event.key === 'o') {\n"
        "      event.preventDefault();\n"
        "      dom.btnOpen.click();\n"
        "    } else if (meta && event.key === 'n' && state.sidecar) {\n"
        "      event.preventDefault();\n"
        "      newCard();\n",
    ),
    (
        "async function draftCardBack(card) {\n",
        "/** A blank card, unattached to any highlight; the cursor lands in the front. */\n"
        "function newCard() {\n"
        "  if (!state.sidecar) return;\n"
        "  const card = addFlashcard({ front: '', back: '', annotationId: null, source: '', tags: [] });\n"
        "  state.tab = 'cards';\n"
        "  render();\n"
        "  requestAnimationFrame(() => {\n"
        "    const node = dom.panels.cards.querySelector(`.card-item[data-id=\"${card.id}\"]`);\n"
        "    node?.scrollIntoView({ block: 'center' });\n"
        "    node?.querySelector('.card-text')?.focus();\n"
        "  });\n"
        "}\n\n"
        "async function draftCardBack(card) {\n",
    ),
])

# --- README ---
patch('README.md', [
    (
        "### Flashcards\n\n"
        "Choosing **Card** on a highlight creates a flashcard with the highlighted text as the front.",
        "### Flashcards\n\n"
        "**+ New card** (or `⌘N`) creates a blank card you fill in yourself. Choosing **Card** on a\n"
        "highlight creates one with the highlighted text as the front.",
    ),
    (
        "| `⌘O` | Open a document |\n",
        "| `⌘O` | Open a document |\n| `⌘N` | New blank flashcard |\n",
    ),
])

print('patched:', ', '.join(changed))
