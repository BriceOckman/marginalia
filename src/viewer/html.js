import DOMPurify from 'dompurify';
import { buildIndex } from '../anchor/text.js';
import { el } from '../util.js';

const SCOPE = 'body';

/**
 * Renders sanitized HTML (a web page, or a DOCX converted by mammoth) as a
 * single scrolling document. There is one anchoring scope for the whole body.
 */
export function mountHtml(scroll, doc) {
  const clean = DOMPurify.sanitize(doc.html ?? '', {
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'link', 'base', 'area', 'map'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'srcset', 'style'],
    ALLOW_DATA_ATTR: false,
    WHOLE_DOCUMENT: true,
    RETURN_DOM_FRAGMENT: false,
  });

  const content = el('div', { class: 'doc-content', html: clean });

  // The document renders inside the app's own DOM, so its elements must
  // not carry the app's namespace: an id like "modal" would hijack the
  // app's element lookups, and a class like "modal-backdrop" would let a
  // document paint fake app chrome (a full-screen phishing overlay).
  // Strip id/name outright; keep only mammoth's title/subtitle classes.
  for (const node of content.querySelectorAll('*')) {
    node.removeAttribute('id');
    node.removeAttribute('name');
    if (node.hasAttribute('class')) {
      const kept = node.getAttribute('class').split(/\s+/).filter((c) => c === 'doc-title' || c === 'doc-subtitle');
      if (kept.length) node.setAttribute('class', kept.join(' '));
      else node.removeAttribute('class');
    }
  }
  const hlLayer = el('div', { class: 'highlight-layer', 'data-anchor-skip': true });
  const wrap = el('div', { class: 'html-wrap' }, hlLayer, content);

  scroll.replaceChildren();
  scroll.append(wrap);

  // External links must not navigate the app away from itself.
  for (const link of content.querySelectorAll('a[href]')) {
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noreferrer noopener');
  }

  let index = null;
  let fontScale = 1;

  function getIndex() {
    if (!index) index = buildIndex(content);
    return index;
  }

  /** Headings become sections; their ranges are offsets into the body text. */
  function getSections() {
    const idx = getIndex();
    const headings = Array.from(content.querySelectorAll('h1, h2, h3'));
    const marks = [];

    for (const heading of headings) {
      const title = heading.textContent.trim();
      if (!title) continue;
      const first = idx.nodes.find((entry) => heading.contains(entry.node));
      if (!first) continue;
      marks.push({ title, start: first.start, level: Number(heading.tagName[1]), el: heading });
    }

    if (marks.length === 0) {
      // No headings: fall back to even slices so per-section summaries still work.
      const total = idx.text.length;
      const count = Math.min(8, Math.max(1, Math.round(total / 6000)));
      const size = Math.ceil(total / count);
      return Array.from({ length: count }, (_, i) => ({
        id: `chunk:${i}`,
        title: `Part ${i + 1} of ${count}`,
        scope: SCOPE,
        start: i * size,
        end: Math.min(total, (i + 1) * size),
      }));
    }

    if (marks[0].start > 400) {
      marks.unshift({ title: 'Opening', start: 0, level: 1, el: null });
    }

    return marks.map((mark, i) => ({
      id: `heading:${i}:${mark.title.slice(0, 40)}`,
      title: mark.title,
      scope: SCOPE,
      level: mark.level,
      start: mark.start,
      end: i + 1 < marks.length ? marks[i + 1].start : idx.text.length,
      el: mark.el,
    }));
  }

  /**
   * A single-scope reading has no pages, so a note is filed under the heading
   * it was written beneath: the last heading to have scrolled past the top of
   * the viewport. The key is the heading's own text, not its position, so the
   * label survives a reflow at a different zoom.
   */
  function currentMark() {
    const headings = Array.from(content.querySelectorAll('h1, h2, h3')).filter((node) =>
      node.textContent.trim()
    );
    if (headings.length === 0) return null;

    const threshold = scroll.getBoundingClientRect().top + 96;
    let current = null;
    for (const heading of headings) {
      if (heading.getBoundingClientRect().top <= threshold) current = heading;
    }
    current = current ?? headings[0];

    const title = current.textContent.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!title) return null;
    const key = `heading:${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)}`;
    return { key, label: title };
  }

  return {
    type: doc.docType,

    listScopes: () => [SCOPE],

    scopeParts() {
      return { origin: wrap, layer: hlLayer, content };
    },

    scopeIndex() {
      return getIndex();
    },

    invalidateIndex() {
      index = null;
    },

    scopeForNode(node) {
      const element = node instanceof Element ? node : node.parentElement;
      return element && content.contains(element) ? SCOPE : null;
    },

    labelFor() {
      return null;
    },

    async scrollToScope() {
      /* single scope: handled by the caller scrolling to the highlight rect */
    },

    async getFullText() {
      return getIndex().text;
    },

    async getSections() {
      return getSections();
    },

    async getSectionText(section) {
      return getIndex().text.slice(section.start, section.end);
    },

    async scopeText() {
      return getIndex().text;
    },

    getZoom: () => fontScale,
    /** Single-scope documents have no pages; notes are filed by heading. */
    currentPage: () => null,
    currentMark,
    async setZoom(next) {
      fontScale = Math.min(2.2, Math.max(0.7, next));
      content.style.fontSize = `${(17.5 * fontScale).toFixed(1)}px`;
      index = null;
      return fontScale;
    },

    destroy() {
      scroll.replaceChildren();
    },
  };
}
