import { el } from '../util.js';

let current = null;

export function closeContextMenu() {
  if (!current) return;
  current.remove();
  current = null;
  document.removeEventListener('mousedown', onDocMouseDown, true);
  document.removeEventListener('keydown', onDocKeyDown);
  window.removeEventListener('resize', closeContextMenu);
  window.removeEventListener('blur', closeContextMenu);
}

function onDocMouseDown(event) {
  if (current && !current.contains(event.target)) closeContextMenu();
}

function onDocKeyDown(event) {
  if (event.key === 'Escape') closeContextMenu();
}

/**
 * A minimal custom context menu. `items` is [{ label, disabled?, danger?,
 * title?, onClick? }]. Closes on outside click, Escape, resize, or blur.
 */
export function showContextMenu(x, y, items) {
  closeContextMenu();
  if (!items || items.length === 0) return;

  const menu = el(
    'div',
    { class: 'ctx-menu', role: 'menu' },
    items.map((item) =>
      el('button', {
        type: 'button',
        class: `ctx-item${item.danger ? ' danger' : ''}`,
        text: item.label,
        title: item.title,
        disabled: item.disabled || undefined,
        onclick: (event) => {
          event.stopPropagation();
          closeContextMenu();
          item.onClick?.();
        },
      })
    )
  );
  document.body.append(menu);

  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;

  current = menu;
  document.addEventListener('mousedown', onDocMouseDown, true);
  document.addEventListener('keydown', onDocKeyDown);
  window.addEventListener('resize', closeContextMenu);
  window.addEventListener('blur', closeContextMenu);
}
