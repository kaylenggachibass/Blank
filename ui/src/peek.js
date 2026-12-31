// Миниатюра заметки: появляется рядом со списком, если задержать на заметке курсор.
// Так же, с той же паузой, крупно открывается и аватарка заметки.
import { avatarNode } from './icons.js';
import { h, icon, fail } from './ui.js';
import { L } from './i18n.js';

const DELAY = 500;
const BIG = 168;

/** Разметка заметки для показа: без скриптов и обработчиков, вложения и карточки — плашками. */
function content(html) {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  doc.querySelectorAll('script, style, iframe, frame, object, embed, link, meta, form, base, svg').forEach((el) => el.remove());
  for (const el of doc.body.querySelectorAll('*')) {
    for (const { name, value } of [...el.attributes]) {
      if (/^on/i.test(name) || (/^(href|src|action|formaction)$/i.test(name) && /^\s*javascript:/i.test(value))) el.removeAttribute(name);
    }
  }
  // Ничего не грузим из сети: только картинки самих заметок.
  const local = (src) => /^(assets\/|data:image\/)/.test(src || '');
  doc.body.querySelectorAll('img').forEach((el) => { if (!local(el.getAttribute('src'))) el.remove(); });
  doc.body.querySelectorAll('video, audio, source').forEach((el) => el.remove());
  const chip = (name, label) => h('div', { class: 'attachment' }, icon(name, 22), h('b', {}, label));
  const card = (title, sub, image) => h('div', { class: 'linkcard' },
    local(image) ? h('img', { src: image, alt: '' }) : null,
    h('div', { class: 'lc-text' }, h('b', {}, title), sub ? h('span', {}, sub) : null));
  const swap = (selector, make) => doc.body.querySelectorAll(selector).forEach((el) => el.replaceWith(make(el.dataset)));
  swap('div[data-attachment]', (d) => chip('file', d.name || L('Файл')));
  swap('div[data-media]', (d) => chip('mic', d.name || L('Файл')));
  swap('div[data-note-card]', (d) => card(d.title || L('Заметка'), '', ''));
  swap('div[data-link-card]', (d) => card(d.title || d.href, d.site, d.image));
  return [...doc.body.childNodes].slice(0, 40);
}

/** skip(id) — для каких заметок миниатюра не нужна. */
export function createPeek(list, load, skip = () => false) {
  let timer = 0;
  let current = null; // id заметки в списке или сама аватарка
  let card = null;

  const hide = () => {
    clearTimeout(timer);
    current = null;
    card?.remove();
    card = null;
  };

  async function showNote(id) {
    const data = await load(id);
    const row = list.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (current !== id || !data || !row) return;
    card = h('div', { class: 'peek', 'aria-hidden': 'true' }, data.locked
      ? h('div', { class: 'peek-locked' }, icon('lock', 34), h('b', {}, data.title || L('Новая заметка')), h('span', {}, L('Заметка под паролем')))
      : h('div', { class: 'peek-page' }, h('div', { class: 'peek-date' }, data.date), h('div', { class: 'tiptap' }, content(data.html))));
    document.body.append(card);
    const r = row.getBoundingClientRect();
    card.style.left = `${Math.max(8, Math.min(r.right + 14, innerWidth - card.offsetWidth - 8))}px`;
    card.style.top = `${Math.max(8, Math.min(r.top - 20, innerHeight - card.offsetHeight - 8))}px`;
  }

  /** В списке — справа от строки, в заметке и на карте — сбоку от самой аватарки. */
  function showAvatar(av) {
    if (!av.isConnected || document.querySelector('.pop:not(.closing), .backdrop:not(.closing)')) return;
    card = h('div', { class: 'peek peek-avatar', 'aria-hidden': 'true' }, avatarNode(av.dataset.av, BIG));
    document.body.append(card);
    const r = av.getBoundingClientRect();
    const size = card.offsetWidth;
    const right = list.contains(av) ? av.closest('[data-id]').getBoundingClientRect().right + 14 : r.right + 16;
    const left = list.contains(av) || r.left - size - 16 < 8 ? right : r.left - size - 16;
    card.style.left = `${Math.max(8, Math.min(left, innerWidth - size - 8))}px`;
    card.style.top = `${Math.max(8, Math.min(r.top + r.height / 2 - size / 2, innerHeight - size - 8))}px`;
  }

  function over(e) {
    if (e.pointerType !== 'mouse' || e.buttons) return;
    const av = e.target.closest('.av[data-av]') || e.target.closest('.title-avatar')?.querySelector('.av[data-av]');
    const row = !av && list.contains(e.target) ? e.target.closest('[data-id]')?.dataset.id : null;
    // Открытая заметка и так перед глазами.
    const id = row && !skip(row) ? row : null;
    const next = av || id || null;
    if (next === current) return;
    hide();
    if (!next) return;
    current = next;
    timer = setTimeout(() => (av ? showAvatar(av) : showNote(id).catch(fail)), DELAY);
  }

  /** Следить за курсором внутри root. */
  function watch(root) {
    root.addEventListener('pointerover', over);
    root.addEventListener('pointerleave', hide);
    for (const type of ['scroll', 'wheel', 'pointerdown', 'contextmenu']) root.addEventListener(type, hide, { capture: true, passive: true });
  }

  watch(list);
  addEventListener('keydown', hide, true);
  addEventListener('blur', hide);
  return { hide, watch };
}
