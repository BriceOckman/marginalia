/**
 * The little picker behind a card's label chip: the four labels auto-study
 * uses, a box for one of your own, and a way to clear it.
 *
 * A popover rather than a modal — labelling a card is a flick of the wrist in
 * a list of ninety, and a dialog in the middle of the screen would be heavier
 * than the thing it is for. One is ever open, like the highlight menu.
 */
import { el } from '../util.js';
import { KNOWN_LABELS, MAX_LABEL_LENGTH, labelOf, normalizeLabel } from '../cardlabel.js';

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
 * @param anchor   the chip that was clicked; the popover opens under it
 * @param card     the card being labelled
 * @param onPick   (label) => void — '' clears the label
 */
export function openLabelMenu(anchor, card, onPick) {
  closeLabelMenu();

  const current = labelOf(card);
  const choose = (value) => {
    closeLabelMenu();
    onPick?.(normalizeLabel(value));
  };

  const quick = el(
    'div',
    { class: 'label-menu-kinds' },
    KNOWN_LABELS.map((label) =>
      el('button', {
        class: `card-kind is-${label}${label === current ? ' is-current' : ''}`,
        type: 'button',
        text: label,
        onclick: () => choose(label === current ? '' : label),
      })
    )
  );

  const input = el('input', {
    class: 'label-menu-input',
    type: 'text',
    placeholder: 'or your own…',
    maxlength: String(MAX_LABEL_LENGTH),
    value: current && !KNOWN_LABELS.includes(current) ? current : '',
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(input.value);
    }
  });

  menu = el(
    'div',
    { class: 'label-menu', role: 'dialog', 'aria-label': 'Label this card' },
    quick,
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
          text: 'Remove label',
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
