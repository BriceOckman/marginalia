export function uid(prefix = 'a') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function toast(message, kind = 'info', ms = 3400) {
  const host = document.getElementById('toasts');
  const node = el('div', { class: `toast ${kind === 'error' ? 'error' : ''}`, text: message });
  host.append(node);
  setTimeout(() => {
    node.style.transition = 'opacity .2s';
    node.style.opacity = '0';
    setTimeout(() => node.remove(), 220);
  }, ms);
}

export function truncate(text, max = 220) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function relativeTime(iso) {
  if (!iso) return '';
  const delta = (Date.now() - new Date(iso).getTime()) / 1000;
  if (delta < 60) return 'just now';
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h ago`;
  if (delta < 604800) return `${Math.floor(delta / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

/**
 * Minimal, safe Markdown rendering for model output: headings, bullets,
 * bold/italic, inline code. Input is escaped before any markup is added, so
 * model output can never inject HTML.
 */
export function renderMarkdown(source) {
  const lines = escapeHtml(source ?? '').split(/\r?\n/);
  const out = [];
  let inList = false;

  const inline = (text) =>
    text
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    const heading = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      closeList();
      out.push(`<h2>${inline(heading[2])}</h2>`);
      continue;
    }
    const bullet = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bullet) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${inline(bullet[1])}</li>`);
      continue;
    }
    const numbered = trimmed.match(/^\d+[.)]\s+(.*)$/);
    if (numbered) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${inline(numbered[1])}</li>`);
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      closeList();
      continue;
    }
    closeList();
    out.push(`<p>${inline(trimmed)}</p>`);
  }
  closeList();
  return out.join('\n');
}

/** Fisher–Yates; `random` is injectable so ordering can be tested. */
export function shuffle(items, random = Math.random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function debounce(fn, ms) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.flush = (...args) => {
    clearTimeout(timer);
    fn(...args);
  };
  /** Drop a pending call: the change it would have written is being undone. */
  wrapped.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

/* ---------------- modal ---------------- */

export function openModal(build) {
  const backdrop = document.getElementById('modal-backdrop');
  const modal = document.getElementById('modal');
  modal.replaceChildren();
  backdrop.hidden = false;

  const close = () => {
    backdrop.hidden = true;
    modal.replaceChildren();
    document.removeEventListener('keydown', onKey);
    backdrop.removeEventListener('mousedown', onBackdrop);
  };
  const onKey = (event) => {
    if (event.key === 'Escape') close();
  };
  const onBackdrop = (event) => {
    if (event.target === backdrop) close();
  };

  document.addEventListener('keydown', onKey);
  backdrop.addEventListener('mousedown', onBackdrop);
  modal.append(build(close));
  const focusable = modal.querySelector('input, textarea, button');
  focusable?.focus();
  return close;
}

export function thinkingIndicator(label = 'Thinking') {
  return el(
    'span',
    { class: 'thinking' },
    label,
    el('i'),
    el('i'),
    el('i')
  );
}

// Ask composer autogrow: the resting size and the internal-scroll cap.
export const COMPOSER_MIN_ROWS = 2;
export const COMPOSER_MAX_ROWS = 8;

// Pure row computation for the autogrowing Ask composer.
// contentHeight: textarea content height in px (scrollHeight minus vertical
// padding); lineHeight: px per row. Result is clamped to [MIN, MAX] rows.
export function computeRows(contentHeight, lineHeight) {
  if (!(lineHeight > 0) || !(contentHeight > 0)) return COMPOSER_MIN_ROWS;
  const needed = Math.ceil(contentHeight / lineHeight);
  return Math.min(COMPOSER_MAX_ROWS, Math.max(COMPOSER_MIN_ROWS, needed));
}
