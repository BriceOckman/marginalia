/**
 * The popover that opens when a highlight is clicked, and the tooltip that
 * follows a known-term marker. Both are single fixed-position elements owned
 * by this module, so at most one of each is ever on screen.
 */
import { el } from '../util.js';
import { colorForType } from '../hltypes.js';

let menu = null;
let tip = null;

function place(node, x, y) {
  // Measure after insertion, then keep it inside the window.
  const { offsetWidth: width, offsetHeight: height } = node;
  const left = Math.min(Math.max(8, x), window.innerWidth - width - 8);
  const top = y + height + 12 > window.innerHeight ? Math.max(8, y - height - 8) : y + 8;
  node.style.left = `${left}px`;
  node.style.top = `${top}px`;
}

export function closeHighlightMenu() {
  menu?.remove();
  menu = null;
  document.removeEventListener('mousedown', onOutside, true);
  document.removeEventListener('keydown', onKey, true);
}

function onOutside(event) {
  if (menu && !menu.contains(event.target)) closeHighlightMenu();
}

function onKey(event) {
  if (event.key === 'Escape') closeHighlightMenu();
}

/**
 * @param annotation   the clicked highlight
 * @param at           { x, y } client coordinates
 * @param opts.types   the types offered, the first three being the app's own
 * @param opts.current the highlight's type right now, or null
 * @param opts.card    the flashcard linked to this highlight, if any
 * @param opts.onColor(color) / onCard() / onOpenCard(card) / onNote() / onDelete()
 */
export function openHighlightMenu(annotation, at, { types = [], current = null, card, onType, onCard, onOpenCard, onNote, onDelete }) {
  closeHighlightMenu();

  // The type is the color: this row says what the highlight is, and picking
  // another repaints it.
  const swatches = el(
    'div',
    { class: 'hl-menu-colors', role: 'group', 'aria-label': 'What this highlight is' },
    types.map((type) => {
      const swatch = el('button', {
        class: `hl-type${type === current ? ' is-current' : ''}`,
        'data-color': colorForType(type),
        text: type,
        title: type === current ? `${type} (current)` : `Make this a ${type} highlight`,
        onclick: () => {
          closeHighlightMenu();
          if (type !== current) onType?.(type);
        },
      });
      return swatch;
    })
  );

  const item = (label, handler, extra = {}) =>
    el('button', {
      class: `hl-menu-item${extra.danger ? ' danger' : ''}`,
      'data-action': extra.action ?? '',
      onclick: () => {
        closeHighlightMenu();
        handler?.();
      },
    }, el('span', { text: label }), extra.hint ? el('span', { class: 'hl-menu-hint', text: extra.hint }) : null);

  menu = el(
    'div',
    { class: 'hl-menu', role: 'menu', 'data-annotation': annotation.id },
    swatches,
    el('div', { class: 'hl-menu-sep' }),
    card
      ? item('Open its flashcard', () => onOpenCard?.(card), {
          action: 'open-card',
          hint: 'Already a card',
        })
      : item('Create flashcard', onCard, { action: 'card' }),
    item(annotation.note?.trim() ? 'Open note' : 'Add a note', onNote, { action: 'note' }),
    el('div', { class: 'hl-menu-sep' }),
    item('Delete highlight', onDelete, {
      action: 'delete',
      danger: true,
      hint: card ? 'Card is kept' : null,
    })
  );

  document.body.append(menu);
  place(menu, at.x, at.y);

  // Deferred so the click that opened the menu doesn't close it.
  setTimeout(() => {
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  return menu;
}

export function isHighlightMenuOpen() {
  return Boolean(menu);
}

/* ---------------- known-term tooltip ---------------- */

export function hideTermTip() {
  tip?.remove();
  tip = null;
}

/**
 * @param occurrence  { term: {front, back, readingName, local} }
 * @param anchor      the marker node the pointer is over
 */
export function showTermTip(occurrence, anchor) {
  hideTermTip();
  const { term } = occurrence;
  const rect = anchor.getBoundingClientRect();

  tip = el(
    'div',
    { class: 'term-tip', role: 'tooltip' },
    el('div', { class: 'term-tip-front', text: term.front }),
    el('div', {
      class: `term-tip-back${term.back ? '' : ' is-empty'}`,
      text: term.back || 'This card has no back yet.',
    }),
    el('div', {
      class: 'term-tip-source',
      text: term.local ? 'Flashcard from this reading' : `Flashcard from ${term.readingName || 'another reading'}`,
    })
  );
  document.body.append(tip);

  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8);
  const above = rect.top - height - 8;
  tip.style.left = `${left}px`;
  tip.style.top = `${above < 8 ? rect.bottom + 8 : above}px`;
  return tip;
}
