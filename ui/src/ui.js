// Общие мелочи интерфейса: запросы к ядру, DOM, значки, меню, диалоги.
import { fromCore, L, lang } from './i18n.js';
import {
  createElement, AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowDownUp, Bold, Check, ChevronDown,
  ChevronLeft, ChevronRight, ChevronUp, CircleStop, Copy, Download, Ellipsis, Eraser, File, FileUp, Upload,
  Folder, ExternalLink, FolderInput, FolderPlus, Hash, Highlighter, Image, IndentDecrease, IndentIncrease,
  Italic, Link, List, ListChecks, ListOrdered, Lock, LockOpen, Mic, Minus, NotebookText,
  PanelLeft, Paperclip, PenLine, Pencil, Pin, PinOff, Plus, Printer, Quote, Redo2, RotateCcw, Search,
  Settings, Share, SquarePen, Strikethrough, Table, Trash2, Type, Underline, Undo2, X, Moon, Sun,
  Brain, History as HistoryIcon, Monitor, Columns2, Fingerprint, Frame, ShieldCheck, StickyNote, Target, Waypoints,
  ClipboardPaste, Code, MessageSquareText, Scissors, Cloud,
} from 'lucide';
import { YADISK_PATHS } from './yadisk-logo.js';

// Смарт-папка: папка, в нижнем углу которой вместо шестерёнки — мозг.
// Мозг рисуется крупнее и тоньше контура папки, иначе в маленькой плитке он сливается в кружок.
const FolderBrain = [
  ['path', { d: 'M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.98a2 2 0 0 1 1.69.9l.66 1.2A2 2 0 0 0 12 6h8a2 2 0 0 1 2 2v.5' }],
  ...[
    'M17 12.6c-.7-1.3-3-1.2-3.3.6-1.7.1-2.5 1.9-1.6 3.2-1.3 1-1 3.2.7 3.7 0 1.9 2.7 2.9 4.2 1.3',
    'M17 12.6c.7-1.3 3-1.2 3.3.6 1.7.1 2.5 1.9 1.6 3.2 1.3 1 1 3.2-.7 3.7 0 1.9-2.7 2.9-4.2 1.3',
    'M17 12.6v8.8',
    'M14.2 15.2c1 .1 1.6.7 1.6 1.7',
    'M19.8 15.2c-1 .1-1.6.7-1.6 1.7',
  ].map((d) => ['path', { d, transform: 'translate(16.8 16.8) scale(1.3) translate(-17 -17.2)', 'data-thin': '' }]),
];

// Документ Word: лист с буквой W — свой значок в стиле остальных, а не товарный знак.
const FileWord = [
  ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }],
  ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
  ['path', { d: 'm8 12.5 1.6 5.5 2.4-4.5 2.4 4.5 1.6-5.5' }],
];

const ICONS = {
  alignCenter: AlignCenter, alignJustify: AlignJustify, alignLeft: AlignLeft, alignRight: AlignRight,
  sort: ArrowDownUp, bold: Bold, check: Check, down: ChevronDown, left: ChevronLeft, right: ChevronRight,
  up: ChevronUp, stop: CircleStop, copy: Copy, download: Download, upload: Upload, more: Ellipsis, eraser: Eraser,
  file: File, import: FileUp, folder: Folder, smart: FolderBrain, brain: Brain, map: Waypoints, canvas: Frame, fit: Target, finger: Fingerprint,
  shield: ShieldCheck, sticky: StickyNote, move: FolderInput, folderPlus: FolderPlus,
  hash: Hash, highlight: Highlighter, image: Image, outdent: IndentDecrease, indent: IndentIncrease,
  italic: Italic, external: ExternalLink, link: Link, list: List, checklist: ListChecks, ordered: ListOrdered,
  lock: Lock, unlock: LockOpen, mic: Mic, dash: Minus, notes: NotebookText, sidebar: PanelLeft,
  clip: Paperclip, draw: PenLine, pencil: Pencil, pin: Pin, unpin: PinOff, plus: Plus, print: Printer,
  quote: Quote, redo: Redo2, restore: RotateCcw, search: Search, settings: Settings, share: Share,
  footnote: MessageSquareText, code: Code, cut: Scissors, paste: ClipboardPaste, compose: SquarePen, strike: Strikethrough, table: Table, trash: Trash2, type: Type,
  underline: Underline, undo: Undo2, x: X, columns: Columns2, sun: Sun, moon: Moon, cloud: Cloud, history: HistoryIcon, monitor: Monitor, docx: FileWord,
};

function yadiskLogo(size) {
  const box = document.createElement('span');
  box.innerHTML = `<svg class="yadisk" viewBox="8 12 496 496" width="${size}" height="${size}" aria-hidden="true">${YADISK_PATHS}</svg>`;
  return box.firstChild;
}

export function icon(name, size = 18) {
  if (name === 'yadisk') return yadiskLogo(size);
  // Толщина линии на экране одинакова при любом размере значка (около 1,5 px).
  const stroke = Math.round((36 / size) * 100) / 100;
  const el = createElement(ICONS[name], { width: size, height: size, 'stroke-width': stroke, 'aria-hidden': 'true' });
  el.dataset.icon = name;
  for (const detail of el.querySelectorAll('[data-thin]')) detail.setAttribute('stroke-width', String(Math.round(stroke * 58) / 100));
  if (name === 'trash') el.classList.add('i-trash');
  return el;
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export function iconButton(name, title, onclick, extra = '') {
  return h('button', { class: `ib ${extra}`, title, 'aria-label': title, type: 'button', onclick }, icon(name));
}

async function reply(res) {
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(L`Ошибка ${res.status}`);
  }
  if (!res.ok) throw new Error(data.error || L`Ошибка ${res.status}`);
  return data;
}

export async function api(route, body) {
  return reply(await fetch(`/api/${route}`, { method: 'POST', body: body === undefined ? '' : JSON.stringify(body) }));
}

export async function upload(blob, ext, noteId, canvas = false) {
  const q = new URLSearchParams({ ext, [canvas ? 'canvas' : 'note']: noteId });
  return (await reply(await fetch(`/api/asset?${q}`, { method: 'POST', body: blob }))).name;
}

/** Действия операционной системы (диалоги, открытие файлов) выполняет оболочка. */
export async function os(op, params = {}, body = '') {
  const q = new URLSearchParams(params);
  return reply(await fetch(`/api/os/${op}?${q}`, { method: 'POST', body }));
}

/** Проигрывает анимацию ухода и убирает элемент. */
export function leave(el) {
  el.classList.add('closing');
  el.inert = true;
  setTimeout(() => el.remove(), 180);
}

export function toast(message) {
  const el = h('div', { class: 'toast', role: 'status' }, message);
  document.body.append(el);
  setTimeout(() => leave(el), 3600);
}

export function fail(error) {
  console.error(error);
  toast(error?.message === 'locked' ? L('Сначала разблокируйте заметки') : fromCore(error?.message || String(error)));
}

let openMenu = null;
let flyouts = []; // открытые подменю, от первого уровня вглубь
let hoverTimer = 0;
const HOVER_MS = 250;

/** Закрывает подменю глубже уровня depth. */
function closeFlyouts(depth = 0) {
  while (flyouts.length > depth) {
    const { el, button } = flyouts.pop();
    button.classList.remove('open');
    button.setAttribute('aria-expanded', 'false');
    leave(el);
  }
}

/** Из подменю на уровень назад. */
function stepBack() {
  const { button } = flyouts.at(-1);
  closeFlyouts(flyouts.length - 1);
  button.focus();
}

export function closeMenu() {
  clearTimeout(hoverTimer);
  closeFlyouts();
  openMenu?.();
  openMenu = null;
}

/** Всплывающая панель у точки или элемента. Закрывается щелчком мимо и по Esc. */
export function popover(content, anchor) {
  closeMenu();
  const el = h('div', { class: 'pop' }, content);
  document.body.append(el);
  const r = anchor instanceof Element ? anchor.getBoundingClientRect() : { left: anchor.x, bottom: anchor.y, top: anchor.y };
  const { offsetWidth: w, offsetHeight: ht } = el;
  const top = r.bottom + 8 + ht > innerHeight ? Math.max(8, Math.min(r.top - ht - 8, innerHeight - ht - 8)) : r.bottom + 8;
  const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  // Растём из той точки, откуда окно вызвали.
  el.style.transformOrigin = `${Math.round(Math.max(0, Math.min(w, r.left - left + 18)))}px ${top >= r.bottom ? 0 : ht}px`;
  el.addEventListener('pointerleave', () => clearTimeout(hoverTimer));
  el.addEventListener('scroll', () => closeFlyouts());
  const outside = (e) => { if (!el.contains(e.target) && !flyouts.some((f) => f.el.contains(e.target))) closeMenu(); };
  const esc = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (flyouts.length) stepBack();
    else closeMenu();
  };
  setTimeout(() => addEventListener('pointerdown', outside, true));
  addEventListener('keydown', esc, true);
  openMenu = () => {
    leave(el);
    removeEventListener('pointerdown', outside, true);
    removeEventListener('keydown', esc, true);
  };
  return el;
}

export function menu(items, anchor) {
  popover(menuList(items, 0), anchor);
}

/** Строки меню; depth — уровень подменю, 0 у самого меню. */
function menuList(items, depth) {
  const list = h('div', { class: 'menu', role: 'menu' });
  for (const it of items.filter(Boolean)) {
    if (it === '-') { list.append(h('hr')); continue; }
    if (it.node) { list.append(it.node); continue; }
    const button = h('button', {
      type: 'button',
      role: 'menuitem',
      class: `mi${it.danger ? ' danger' : ''}`,
      style: it.depth ? `padding-left:${12 + it.depth * 16}px` : '',
      'aria-haspopup': it.sub ? 'menu' : null,
      'aria-expanded': it.sub ? 'false' : null,
      // Как в Windows: подменю открывается, стоит задержать на строке курсор.
      onpointerenter: () => {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => (it.sub ? openSub(it.sub, button, depth) : closeFlyouts(depth)), HOVER_MS);
      },
      onclick: (e) => {
        e.stopPropagation();
        // Щелчок открывает подменю сразу; с клавиатуры (detail 0) фокус переходит в него.
        if (it.sub) { openSub(it.sub, button, depth, e.detail === 0); return; }
        closeMenu();
        Promise.resolve(it.action?.()).catch(fail);
      },
      onkeydown: (e) => {
        if (e.key === 'ArrowRight' && it.sub) { e.preventDefault(); openSub(it.sub, button, depth, true); }
        else if (e.key === 'ArrowLeft' && depth) { e.preventDefault(); stepBack(); }
      },
    }, it.glyph || (it.icon ? icon(it.icon, 16) : h('span', { class: 'mi-gap' })), h('span', {}, it.label),
    it.checked ? icon('check', 14) : it.sub ? icon('right', 14) : it.hint ? h('kbd', {}, it.hint) : null);
    list.append(button);
  }
  return list;
}

/** Подменю сбоку от строки button: справа, а если там не помещается, слева. */
function openSub(items, button, depth, focus = false) {
  clearTimeout(hoverTimer);
  if (flyouts[depth]?.button === button) closeFlyouts(depth + 1);
  else {
    closeFlyouts(depth);
    const parent = button.closest('.pop');
    if (!parent || parent.classList.contains('closing')) return;
    const el = h('div', { class: 'pop' }, menuList(items, depth + 1));
    // Курсор дошёл до подменю: то, что он задел по пути, уже не считается.
    el.addEventListener('pointerenter', () => clearTimeout(hoverTimer));
    el.addEventListener('pointerleave', () => clearTimeout(hoverTimer));
    el.addEventListener('scroll', () => closeFlyouts(depth + 1));
    document.body.append(el);
    // Положение берётся из стилей, а не с экрана: родитель может ещё расти из точки вызова.
    const from = parseFloat(parent.style.left);
    const row = parseFloat(parent.style.top) + button.offsetTop - parent.scrollTop + 1;
    const { offsetWidth: w, offsetHeight: ht } = el;
    const onRight = from + parent.offsetWidth - 4 + w <= innerWidth - 8;
    const left = onRight ? from + parent.offsetWidth - 4 : Math.max(8, from - w + 4);
    const top = Math.max(8, Math.min(row - 9, innerHeight - ht - 8));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.transformOrigin = `${onRight ? 0 : w}px ${Math.round(row - top + button.offsetHeight / 2)}px`;
    button.classList.add('open');
    button.setAttribute('aria-expanded', 'true');
    flyouts.push({ el, button });
  }
  if (focus) flyouts[depth]?.el.querySelector('.mi')?.focus();
}

const modals = [];
/** Открыто ли сейчас диалоговое окно (уходящие не считаются). */
export const modalOpen = () => Boolean(document.querySelector('.backdrop:not(.closing)'));

export function modal({ title, body, actions = [], wide = false, onClose }) {
  closeMenu();
  const box = h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true' });
  const back = h('div', { class: 'backdrop' }, box);
  const previous = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    modals.splice(modals.indexOf(back), 1);
    leave(back);
    removeEventListener('keydown', key, true);
    previous?.focus?.();
    onClose?.();
  };
  const key = (e) => {
    // Пока записывается сочетание клавиш, Esc и Enter принадлежат ему.
    if (e.target.closest?.('[data-recording]')) return;
    if (back !== modals.at(-1) && !box.contains(e.target)) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === 'Enter' && e.target.matches('input:not([type=color]):not([type=range])')) {
      e.preventDefault();
      box.querySelector('.btn.primary')?.click();
    }
  };
  // Не box.append: он напечатал бы «null» на месте отсутствующих кнопок.
  box.append(...[
    h('header', {}, h('h2', {}, title), iconButton('x', L('Закрыть'), close, 'small')),
    h('div', { class: 'modal-body' }, body),
    actions.length ? h('footer', {}, actions.map((a) => h('button', {
      type: 'button',
      class: `btn${a.primary ? ' primary' : ''}${a.danger ? ' danger' : ''}`,
      onclick: async () => {
        try {
          if ((await a.action?.()) !== false) close();
        } catch (e) {
          fail(e);
        }
      },
    }, a.label))) : null,
  ].filter(Boolean));
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  addEventListener('keydown', key, true);
  modals.push(back);
  document.body.append(back);
  (box.querySelector('input, textarea') || box.querySelector('.btn.primary'))?.focus();
  return { close, el: box };
}

/** Свёрнутый раздел окна: стрелка у заголовка показывает и прячет содержимое. */
export function drawer(title, content, id, tag = 'h3') {
  const fold = h('div', { class: 'drawer', id }, h('div', {}, content));
  const button = h('button', { type: 'button', class: 'drawer-head', 'aria-expanded': 'false', 'aria-controls': id },
    title, h('span', { class: 'drawer-knob' }, icon('down', 16)));
  const head = h(tag, {}, button);
  button.addEventListener('click', () => {
    const open = fold.classList.toggle('open');
    button.setAttribute('aria-expanded', String(open));
    if (!open) return;
    // Пока раздел раскрывается, окно прокручивается следом — до тех пор, пока заголовок не окажется наверху.
    const body = head.closest('.modal-body');
    const until = performance.now() + 420;
    const follow = () => {
      const view = body.getBoundingClientRect();
      const over = Math.min(fold.getBoundingClientRect().bottom + 20 - view.bottom, head.getBoundingClientRect().top - view.top);
      if (over > 0) body.scrollTop += Math.ceil(over);
      if (performance.now() < until && fold.classList.contains('open')) requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
  });
  return [head, fold];
}

export function confirmDialog(title, text, okLabel = L('Удалить')) {
  return new Promise((resolve) => {
    let answer = false;
    modal({
      title,
      body: h('p', {}, text),
      actions: [
        { label: L('Отмена') },
        { label: okLabel, primary: true, danger: true, action: () => { answer = true; } },
      ],
      onClose: () => resolve(answer),
    });
  });
}

export function promptDialog(title, value = '', placeholder = '') {
  return new Promise((resolve) => {
    let answer = null;
    const input = h('input', { class: 'field', value, placeholder, spellcheck: 'false' });
    modal({
      title,
      body: input,
      actions: [{ label: L('Отмена') }, { label: L('Готово'), primary: true, action: () => { answer = input.value.trim(); } }],
      onClose: () => resolve(answer),
    });
    input.select();
  });
}

export function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return L`${n} Б`;
  if (n < 1024 ** 2) return L`${(n / 1024).toFixed(0)} КБ`;
  return L`${(n / 1024 ** 2).toFixed(1).replace('.', lang === 'en' ? '.' : ',')} МБ`;
}

/** Выбор значения кнопками «−» и «+». */
export function stepper(values, value, format, onchange, label) {
  let at = values.reduce((best, v, i) => (Math.abs(v - value) < Math.abs(values[best] - value) ? i : best), 0);
  const out = h('output', { class: 'step-value', 'aria-live': 'polite' }, format(value));
  const button = (name, title, delta) => h('button', {
    type: 'button', class: 'ib round', title: `${label}: ${title}`, 'aria-label': `${label}: ${title}`,
    onclick: (e) => {
      e.preventDefault();
      at = Math.max(0, Math.min(values.length - 1, at + delta));
      out.textContent = format(values[at]);
      update();
      onchange(values[at]);
    },
  }, delta < 0 ? '−' : '+');
  const less = button('less', L('меньше'), -1);
  const more = button('more', L('больше'), 1);
  const update = () => { less.disabled = at === 0; more.disabled = at === values.length - 1; };
  update();
  return h('span', { class: 'stepper' }, less, out, more);
}
