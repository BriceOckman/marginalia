/**
 * The little picker behind a card's label chip: the four labels auto-study
 * uses, a box for one of your own, and a way to clear it.
 *
 * A popover rather than a modal — labelling a card is a flick of the wrist in
 * a list of ninety, and a dialog in the middle of the screen would be heavier
 * than the thing it is for. One is ever open, like the highlight menu.
 */
import { el } from '../util.js';
import { KNOWN_LABELS, MAX_LABEL_LENGTH, isKnownLabel, normalizeLabel } from '../cardlabel.js';
import { colorForType } from '../hltypes.js';

let menu = null;

export function closeLabelMenu() {
  menu?.remove();
  menu = null;
  document.removeEventListener('mousedown', onOutside, true);
  document.removeEventListener('keydown', onKey, true);
}

function onOutside(event) {
  if (menu && !menu.contains(event.target)) closeLabelMenu();
}

function onKey(event) {
  if (event.key === 'Escape') closeLabelMenu();
}

export function isLabelMenuOpen() {
  return Boolean(menu);
}

/**
 * @param anchor         the chip that was clicked; the popover opens under it
 * @param opts.current   the label in force, or null
 * @param opts.quick     labels offered as one click each. On a card these are
 *                       auto-study's four; on a highlight they are the words
 *                       already used in this reading, so a label typed once is
 *                       never typed twice. Empty hides the row.
 * @param opts.placeholder
 * @param opts.swatch    true on a highlight, where each choice paints in its
 *                       own color and the chip shows that color
 * @param onPick         (label) => void — '' clears the label
 */
export function openLabelMenu(
  anchor,
  { current = null, quick = KNOWN_LABELS, placeholder = 'or your own…', swatch = false },
  onPick
) {
  closeLabelMenu();

  const choose = (value) => {
    closeLabelMenu();
    onPick?.(normalizeLabel(value));
  };

  const picks = quick.length
    ? el(
        'div',
        { class: 'label-menu-kinds' },
        quick.map((label) =>
          el('button', {
            class: swatch
              ? `hl-type${label === current ? ' is-current' : ''}`
              : `card-kind ${isKnownLabel(label) ? `is-${label}` : 'is-own'}${label === current ? ' is-current' : ''}`,
            type: 'button',
            ...(swatch ? { 'data-color': colorForType(label) } : {}),
            text: label,
            onclick: () => choose(label === current ? '' : label),
          })
        )
      )
    : null;

  const input = el('input', {
    class: 'label-menu-input',
    type: 'text',
    placeholder,
    maxlength: String(MAX_LABEL_LENGTH),
    value: current && !quick.includes(current) ? current : '',
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(input.value);
    }
  });

  menu = el(
    'div',
    { class: 'label-menu', role: 'dialog', 'aria-label': 'Set a label' },
    picks,
    el(
      'div',
      { class: 'label-menu-own' },
      input,
      el('button', { class: 'btn', type: 'button', text: 'Set', onclick: () => choose(input.value) })
    ),
    current
      ? el('button', {
          class: 'link-btn label-menu-clear',
          type: 'button',
          text: swatch ? 'Remove type' : 'Remove label',
          onclick: () => choose(''),
        })
      : null
  );

  document.body.append(menu);

  // Measure after insertion, then keep it inside the window.
  const box = anchor.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = menu;
  const left = Math.min(Math.max(8, box.left), window.innerWidth - width - 8);
  const top = box.bottom + height + 12 > window.innerHeight ? Math.max(8, box.top - height - 8) : box.bottom + 6;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  document.addEventListener('mousedown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  return closeLabelMenu;
}
