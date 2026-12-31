// Маленькое окно быстрой заметки поверх других программ.
import { L } from './i18n.js';
import { isHexColor } from './color.js';
import { paintTheme } from './theme.js';
import { api, fail, h, icon, iconButton, os } from './ui.js';

const TAG = /(?<![\p{L}\p{N}_#/])#([\p{L}\p{N}_-]*\p{L}[\p{L}\p{N}_-]*)/gu;
const escape = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

const title = h('input', { class: 'field', placeholder: L('Название'), 'aria-label': L('Название'), maxlength: '200' });
const body = h('textarea', { class: 'field', placeholder: L('Текст заметки…'), 'aria-label': L('Текст заметки'), spellcheck: 'true' });
const status = h('span', { class: 'hint' }, L('Ctrl+Enter — сохранить'));
let saving = false;

// Окно прячет оболочка, но сначала карточка доигрывает исчезновение.
const frame = () => new Promise((done) => { requestAnimationFrame(done); setTimeout(done, 300); });
const settled = (el) => Promise.race([
  Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))),
  new Promise((done) => setTimeout(done, 400)),
]);
let leaving = null;

async function close(saved = false) {
  if (leaving) return;
  const turn = (leaving = {});
  card.classList.remove('shown');
  await settled(card);
  // Пустой кадр должен успеть нарисоваться: иначе при следующем вызове мелькнула бы прежняя карточка.
  await frame();
  await frame();
  // Пока окошко исчезало, его могли вызвать снова — тогда оставляем на экране.
  if (leaving !== turn && !saved) return;
  leaving = null;
  await os('quick', { action: 'close', saved: saved ? 1 : 0 }).catch(() => {});
}
window.quickClose = () => close();

async function save() {
  if (saving) return;
  const name = title.value.trim();
  const lines = body.value.split('\n');
  const text = [name, ...lines.map((l) => l.trim())].filter(Boolean);
  if (!text.length) { close(); return; }
  saving = true;
  try {
    const html = (name ? `<h1>${escape(name)}</h1>` : '') + (body.value.trim() ? lines.map((l) => `<p>${escape(l)}</p>`).join('') : '');
    await api('note/create', {
      folder: 'notes',
      title: text[0].slice(0, 200),
      content: {
        html,
        text: text.join('\n'),
        snippet: text.slice(1).join(' ').slice(0, 140),
        tags: [...new Set([...text.join('\n').matchAll(TAG)].map((m) => m[1].toLowerCase()).filter((t) => !isHexColor(t)))],
        items: [],
      },
    });
    await close(true);
    title.value = '';
    body.value = '';
  } catch (e) {
    fail(e);
  }
  saving = false;
}

/** Вызывается оболочкой при каждом показе окна. */
window.quickOpen = async () => {
  leaving = null;
  // Курсор сразу в тексте: печатать можно, не дожидаясь настроек.
  body.focus();
  try {
    const { settings, sealed } = await api('settings/get');
    paintTheme(settings, matchMedia('(prefers-color-scheme: dark)').matches);
    status.textContent = sealed ? L('Сначала откройте Blank и введите пароль шифрования') : L('Ctrl+Enter — сохранить');
  } catch (e) {
    fail(e);
  }
  // Кадр приходит, только когда окно уже на экране, — значит, появление будет видно целиком.
  await frame();
  if (!leaving) card.classList.add('shown');
};

const card = h('div', { class: 'quick-card' },
  h('header', { onmousedown: (e) => { if (e.button === 0 && !e.target.closest('button')) os('quick', { action: 'drag' }).catch(() => {}); } },
    h('span', { class: 'fi' }, icon('compose', 15)),
    h('b', {}, L('Быстрая заметка')),
    iconButton('x', L('Закрыть (Esc)'), () => close(), 'small')),
  title,
  body,
  h('footer', {}, status, h('button', { type: 'button', class: 'btn primary', onclick: save }, icon('check', 16), L('Сохранить'))));
document.body.append(card);

title.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.ctrlKey) { e.preventDefault(); body.focus(); } });
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); close(); }
  else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
});
window.quickOpen().then(() => os('quick', { action: 'ready' })).then(() => body.focus()).catch(() => {});
