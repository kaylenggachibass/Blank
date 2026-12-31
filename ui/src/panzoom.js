// Перемещение и масштаб бесконечной плоскости: общий механизм карты и холстов.
import { L } from './i18n.js';
import { h, iconButton } from './ui.js';

const MIN = 0.15;
const MAX = 3;
const clamp = (v) => Math.max(MIN, Math.min(MAX, v));

export function panZoom(board, world, onChange = () => {}) {
  const view = { x: 0, y: 0, scale: 1 };
  const label = h('button', { type: 'button', class: 'step-value', title: L('Масштаб 100%'), onclick: () => zoomTo(1) });
  const apply = () => {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    // Точки фона двигаются вместе с плоскостью.
    board.style.backgroundPosition = `${view.x}px ${view.y}px`;
    let grid = 26 * view.scale;
    while (grid < 14) grid *= 2;
    board.style.backgroundSize = `${grid}px ${grid}px`;
    label.textContent = `${Math.round(view.scale * 100)}%`;
  };
  const changed = () => { apply(); onChange(view); };
  const toWorld = (cx, cy) => {
    const r = board.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.scale, y: (cy - r.top - view.y) / view.scale };
  };
  function zoomTo(scale, cx, cy) {
    const r = board.getBoundingClientRect();
    const px = cx === undefined ? r.width / 2 : cx - r.left;
    const py = cy === undefined ? r.height / 2 : cy - r.top;
    const next = clamp(scale);
    view.x = px - ((px - view.x) / view.scale) * next;
    view.y = py - ((py - view.y) / view.scale) * next;
    view.scale = next;
    changed();
  }
  /** Показывает прямоугольник целиком. */
  function fit(box) {
    const w = board.clientWidth || 800;
    const ht = board.clientHeight || 600;
    if (!box || !box.w) { Object.assign(view, { x: w / 2, y: ht / 2, scale: 1 }); changed(); return; }
    view.scale = clamp(Math.min(1, (w - 80) / box.w, (ht - 130) / box.h));
    view.x = w / 2 - (box.x + box.w / 2) * view.scale;
    view.y = (ht - 50) / 2 - (box.y + box.h / 2) * view.scale;
    changed();
  }

  board.addEventListener('wheel', (e) => {
    // Колесо внутри прокручиваемого текста карточки прокручивает текст.
    const inner = e.target.closest?.('textarea:not([readonly])');
    if (inner && !e.ctrlKey) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomTo(view.scale * Math.exp(-e.deltaY * 0.0016), e.clientX, e.clientY);
    else {
      view.x -= e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      view.y -= e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      changed();
    }
  }, { passive: false });

  board.addEventListener('pointerdown', (e) => {
    const background = e.target === board || e.target === world || e.target.closest?.('[data-pan]');
    if (!(e.button === 1 || (e.button === 0 && background))) return;
    e.preventDefault();
    document.activeElement?.blur?.();
    const start = { x: e.clientX - view.x, y: e.clientY - view.y };
    board.classList.add('panning');
    const move = (ev) => { view.x = ev.clientX - start.x; view.y = ev.clientY - start.y; changed(); };
    const up = () => {
      board.classList.remove('panning');
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });

  const bar = (onFit) => h('div', { class: 'floatbar zoombar' },
    h('button', { type: 'button', class: 'ib round', title: L('Отдалить'), 'aria-label': L('Отдалить'), onclick: () => zoomTo(view.scale / 1.25) }, '−'),
    label,
    h('button', { type: 'button', class: 'ib round', title: L('Приблизить'), 'aria-label': L('Приблизить'), onclick: () => zoomTo(view.scale * 1.25) }, '+'),
    iconButton('fit', L('Показать всё'), onFit, 'round'));

  apply();
  return { view, apply, fit, toWorld, zoomTo, bar, set: (v) => { Object.assign(view, v); view.scale = clamp(view.scale || 1); apply(); } };
}
