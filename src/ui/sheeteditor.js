/**
 * The rich-text editor behind every notes sheet — the reading's own sheet in
 * the reader pane, and the folder's sheet on the folder screen.
 *
 * It is a plain contenteditable driven by document.execCommand: no editor
 * library, no markdown. What the writer sees is what is stored, as sanitized
 * HTML.
 *
 * Blocks can be attributed to a place in the reading ("mark"). The first block
 * of a run carries data-gutter, the label CSS prints in the margin; keeping the
 * label in an attribute means the gutter needs no measuring and cannot drift
 * out of step with the text.
 */
import DOMPurify from 'dompurify';

import { debounce, el, openModal, toast } from '../util.js';

const SHEET_TAGS = [
  'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's',
  'h1', 'h2', 'h3', 'ul', 'ol', 'li',
  'a', 'blockquote', 'figure', 'figcaption',
];

const SHEET_ATTR = ['href', 'target', 'rel', 'class', 'data-quote-id', 'data-mark', 'data-gutter'];

let purifyHooked = false;

/** Sanitize sheet HTML. Exported: the store's copy is a file the user can edit. */
export function cleanSheetHtml(dirty) {
  if (!purifyHooked) {
    purifyHooked = true;
    // Links in a sheet open in the browser (the app's window-open handler
    // sends http(s) targets to the OS), never navigating the app away.
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A' && node.getAttribute('href')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noreferrer noopener');
      }
    });
  }
  return DOMPurify.sanitize(String(dirty ?? ''), {
    ALLOWED_TAGS: SHEET_TAGS,
    ALLOWED_ATTR: SHEET_ATTR,
  });
}

/* ------------------------------------------------------------------ */
/* blocks and the margin gutter                                        */
/* ------------------------------------------------------------------ */

function blocksOf(editor) {
  return [...editor.children];
}

/** The top-level block the caret sits in. */
export function caretBlock(editor) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer)) return null;
  let node = range.startContainer;
  if (node === editor) return blocksOf(editor)[0] ?? null;
  let block = node.nodeType === 1 ? node : node.parentElement;
  while (block && block.parentElement !== editor) block = block.parentElement;
  return block?.parentElement === editor ? block : null;
}

/**
 * Attribute the block being written to.
 *
 * "Has no mark yet" is not enough to go on: pressing Enter splits the current
 * block and the new one arrives carrying a copy of its attributes, so a
 * paragraph started on page 6 would claim to have been written on page 1. What
 * settles it is whether the block holds any text yet — a block still empty
 * when the writer starts belongs where the writer is now, whatever it
 * inherited. A block that already has text keeps its mark, so splitting an old
 * paragraph in two does not re-file its second half.
 *
 * `wasEmpty` is the same question asked about the keystroke that is being
 * handled: by the time the first character has landed the block is no longer
 * empty, but it was a moment ago.
 */
function markCaretBlock(editor, mark, wasEmpty) {
  const block = caretBlock(editor);
  if (!block || !mark?.key) return;
  const starting = wasEmpty || !block.textContent.trim();
  if (!block.dataset.mark || starting) block.dataset.mark = mark.key;
}

function relabel(editor, labelFor) {
  let previous = null;
  for (const block of blocksOf(editor)) {
    if (!block.dataset.mark && previous) block.dataset.mark = previous;
    const mark = block.dataset.mark || null;
    const label = mark ? labelFor(mark) : null;
    if (mark && mark !== previous && label) block.dataset.gutter = label;
    else delete block.dataset.gutter;
    previous = mark ?? previous;
  }
}

/* ------------------------------------------------------------------ */
/* toolbar                                                             */
/* ------------------------------------------------------------------ */

const TOOLS = [
  { cmd: 'bold', label: 'B', title: 'Bold (⌘B)', css: 'font-weight:700;' },
  { cmd: 'italic', label: 'I', title: 'Italic (⌘I)', css: 'font-style:italic;' },
  { cmd: 'underline', label: 'U', title: 'Underline (⌘U)', css: 'text-decoration:underline;' },
  { sep: true },
  { cmd: 'h1', label: 'Title', title: 'Heading' },
  { cmd: 'h2', label: 'Heading', title: 'Subheading' },
  { cmd: 'p', label: 'Body', title: 'Body text' },
  { sep: true },
  { cmd: 'bullets', label: '•', title: 'Bulleted list' },
  { cmd: 'numbered', label: '1.', title: 'Numbered list' },
  { cmd: 'link', label: '↗', title: 'Link the selected text' },
];

function insertLink(editor, save) {
  const selection = window.getSelection();
  const saved = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  if (!saved || saved.collapsed) {
    toast('Select some text first, then add a link.');
    return;
  }
  openModal((close) => {
    const input = el('input', { type: 'url', placeholder: 'https://…', style: 'width:320px;max-width:80vw;' });
    const go = () => {
      const url = input.value.trim();
      close();
      if (!url) return;
      editor.focus();
      selection.removeAllRanges();
      selection.addRange(saved);
      document.execCommand('createLink', false, url);
      save();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') go();
    });
    return el(
      'div',
      { style: 'display:flex;gap:8px;align-items:center;' },
      input,
      el('button', { class: 'btn', text: 'Add link', onclick: go }),
      el('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: close })
    );
  });
}

/* ------------------------------------------------------------------ */
/* the editor                                                          */
/* ------------------------------------------------------------------ */

/**
 * Build a sheet editor.
 *
 *   html        starting content (sanitized again on the way in)
 *   placeholder empty-state text
 *   onSave      called, debounced, with sanitized HTML
 *   markFor     () => { key, label } | null — where writing lands right now.
 *               Omit for a sheet with no document behind it (a folder's sheet).
 *   labelOf     (mark) => label, for blocks written earlier
 *   extraTools  [{ cmd, label, title, run(editor) }] appended to the toolbar
 */
export function createSheetEditor({
  html = '',
  placeholder = 'Start writing…',
  onSave,
  markFor = null,
  labelOf = () => null,
  extraTools = [],
}) {
  const editor = el('div', {
    class: `sheet-doc${markFor ? ' has-gutter' : ''}`,
    contenteditable: 'true',
    spellcheck: 'true',
    role: 'textbox',
    'aria-multiline': 'true',
    'data-placeholder': placeholder,
    html: cleanSheetHtml(html) || '<p><br></p>',
  });

  const save = debounce(() => onSave?.(cleanSheetHtml(editor.innerHTML)), 600);

  // What the caret's block looked like before the keystroke now being handled.
  let before = { block: null, empty: false };
  const labelFor = (mark) => labelOf(mark) ?? (markFor?.()?.key === mark ? markFor()?.label ?? null : null);

  function afterEdit() {
    if (!editor.firstChild) editor.innerHTML = '<p><br></p>';
    if (markFor) {
      const block = caretBlock(editor);
      const wasEmpty = before.block === block && before.empty;
      markCaretBlock(editor, markFor(), wasEmpty);
      relabel(editor, labelFor);
    }
    editor.classList.toggle('is-empty', !editor.textContent.trim());
    refreshToolbar();
    save();
  }

  const toolbar = el('div', { class: 'sheet-toolbar', role: 'toolbar', 'aria-label': 'Formatting' });
  const buttons = [];

  function runTool(cmd) {
    editor.focus();
    switch (cmd) {
      case 'bold':
      case 'italic':
      case 'underline':
        document.execCommand(cmd, false, null);
        break;
      case 'h1':
      case 'h2':
      case 'p':
        document.execCommand('formatBlock', false, cmd);
        break;
      case 'bullets':
        document.execCommand('insertUnorderedList', false, null);
        break;
      case 'numbered':
        document.execCommand('insertOrderedList', false, null);
        break;
      case 'link':
        insertLink(editor, save);
        break;
      default:
        break;
    }
    afterEdit();
  }

  for (const tool of [...TOOLS, ...(extraTools.length ? [{ sep: true }, ...extraTools] : [])]) {
    if (tool.sep) {
      toolbar.append(el('span', { class: 'sheet-tool-sep' }));
      continue;
    }
    const button = el('button', {
      class: 'sheet-tool',
      type: 'button',
      title: tool.title,
      text: tool.label,
      ...(tool.css ? { style: tool.css } : {}),
      'data-cmd': tool.cmd,
    });
    // mousedown, not click: keep the caret where the writer left it.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => (tool.run ? tool.run(editor, afterEdit) : runTool(tool.cmd)));
    buttons.push(button);
    toolbar.append(button);
  }

  /** Light up the tools that apply where the caret is. */
  function refreshToolbar() {
    const inside = editor.contains(document.activeElement) || editor === document.activeElement;
    for (const button of buttons) {
      const cmd = button.dataset.cmd;
      let on = false;
      if (inside) {
        try {
          if (cmd === 'bold' || cmd === 'italic' || cmd === 'underline') on = document.queryCommandState(cmd);
          else if (cmd === 'bullets') on = document.queryCommandState('insertUnorderedList');
          else if (cmd === 'numbered') on = document.queryCommandState('insertOrderedList');
          else if (cmd === 'h1' || cmd === 'h2') on = caretBlock(editor)?.tagName?.toLowerCase() === cmd;
        } catch {
          on = false;
        }
      }
      button.classList.toggle('is-on', Boolean(on));
    }
  }

  // Before the browser touches the DOM: remember whether the block the caret
  // sits in is still empty (see markCaretBlock).
  editor.addEventListener('keydown', () => {
    const block = caretBlock(editor);
    before = { block, empty: block ? !block.textContent.trim() : false };
  });

  editor.addEventListener('input', afterEdit);
  editor.addEventListener('keyup', refreshToolbar);
  editor.addEventListener('mouseup', refreshToolbar);
  editor.addEventListener('blur', () => {
    save.flush?.();
    onSave?.(cleanSheetHtml(editor.innerHTML));
  });
  // Paste as text: a sheet should never inherit a web page's styling.
  editor.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text/plain');
    if (text == null) return;
    event.preventDefault();
    document.execCommand('insertText', false, text);
  });

  try {
    document.execCommand('defaultParagraphSeparator', false, 'p');
  } catch {
    /* not supported: blocks come out as divs, which the gutter handles too */
  }

  editor.classList.toggle('is-empty', !editor.textContent.trim());
  if (markFor) relabel(editor, labelFor);

  return {
    editor,
    toolbar,
    save: () => onSave?.(cleanSheetHtml(editor.innerHTML)),
    afterEdit,
    focus: () => editor.focus(),
    isFocused: () => editor.contains(document.activeElement) || editor === document.activeElement,
  };
}
