// Меню по правой кнопке в тексте заметки: оформление, ссылки, сноска и буфер обмена.
import { L } from './i18n.js';
import { wordAt } from './footnote.js';
import { lineUrl, onOwnLine } from './editor.js';
import { closeMenu, fail, h, icon, menu, toast } from './ui.js';
import { TextSelection } from '@tiptap/pm/state';

export const MARKERS = ['#ffe066', '#ffb3c7', '#d4b8ff', '#a8e6cf', '#a9d4ff'];
export const INKS = ['#e5484d', '#e8710a', '#2f9e5b', '#2f7cf6', '#8b5cf6'];

/** Ряд кружков с цветами: для панели «Формат» и для этого меню. */
export function colorRow(ed, title, list, apply, clear) {
  const run = (fn) => (e) => { e.preventDefault(); fn(); closeMenu(); ed.commands.focus(); };
  return h('div', { class: 'color-row' }, h('span', {}, title),
    h('button', { type: 'button', class: 'swatch none', title: L('Без цвета'), onclick: run(clear) }),
    list.map((c) => h('button', { type: 'button', class: 'swatch', style: `--c:${c}`, title: c, onclick: run(() => apply(c)) })));
}

function formatting(ed) {
  const tool = (name, title, mark, fn) => h('button', {
    type: 'button',
    class: `ib${ed.isActive(mark) ? ' on' : ''}`,
    title,
    'aria-label': title,
    onclick: (e) => { e.preventDefault(); fn(); closeMenu(); ed.commands.focus(); },
  }, icon(name, 16));
  return h('div', { class: 'text-format' },
    h('div', { class: 'tools' },
      tool('bold', L('Жирный (Ctrl+B)'), 'bold', () => ed.chain().toggleBold().run()),
      tool('italic', L('Курсив (Ctrl+I)'), 'italic', () => ed.chain().toggleItalic().run()),
      tool('underline', L('Подчёркнутый (Ctrl+U)'), 'underline', () => ed.chain().toggleUnderline().run()),
      tool('strike', L('Зачёркнутый'), 'strike', () => ed.chain().toggleStrike().run()),
      tool('highlight', L('Маркер'), 'highlight', () => ed.chain().toggleHighlight({ color: MARKERS[0] }).run()),
      tool('code', L('Моноширинный'), 'code', () => ed.chain().toggleCode().run())),
    colorRow(ed, L('Маркер'), MARKERS, (c) => ed.chain().setHighlight({ color: c }).run(), () => ed.chain().unsetHighlight().run()),
    colorRow(ed, L('Текст'), INKS, (c) => ed.chain().setColor(c).run(), () => ed.chain().unsetColor().run()));
}

async function paste(ed, { onFiles, onUrl }) {
  ed.view.focus();
  try {
    for (const item of await navigator.clipboard.read()) {
      const read = async (type) => (await item.getType(type)).text();
      if (item.types.includes('text/html')) { ed.view.pasteHTML(await read('text/html')); return; }
      if (item.types.includes('text/plain')) {
        const text = await read('text/plain');
        const url = lineUrl(text);
        if (url && onOwnLine(ed.state)) onUrl(url);
        else ed.view.pasteText(text);
        return;
      }
      const image = item.types.find((t) => t.startsWith('image/'));
      if (image) { onFiles([new File([await item.getType(image)], `image.${image.slice(6)}`, { type: image })]); return; }
    }
  } catch {
    toast(L('Вставьте сочетанием Ctrl+V'));
  }
}

/**
 * Показывает меню и возвращает true; false — оставить событие как есть.
 * deps: onLinkMenu(href, pos, anchor), link(), noteLink(), footnote(), follow(href), onFiles, onUrl.
 */
export function textMenu(ed, event, deps) {
  if (event.target.closest?.('img, video, audio, [data-attachment], [data-media], input, select')) return false;
  const { view } = ed;
  const anchor = { x: event.clientX, y: event.clientY };
  const link = event.target.closest?.('a[href]');
  const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
  const { from, to, empty } = view.state.selection;
  // Клавишей «меню» щелчка нет: работаем с тем, что выделено.
  const inside = event.button !== 2 || (!empty && at && at.pos >= from && at.pos <= to);
  if (!inside) {
    if (link) {
      event.preventDefault();
      deps.onLinkMenu(link.getAttribute('href'), view.posAtDOM(link, 0), anchor);
      return true;
    }
    if (at) {
      const word = wordAt(view.state.doc, at.pos);
      const selection = word ? TextSelection.create(view.state.doc, word.from, word.to) : TextSelection.near(view.state.doc.resolve(at.pos));
      view.dispatch(view.state.tr.setSelection(selection));
    }
  }
  event.preventDefault();
  view.focus();
  const state = view.state;
  const selected = !state.selection.empty;
  const edit = ed.isEditable;
  const clip = (command) => () => { view.focus(); document.execCommand(command); };
  const href = link?.getAttribute('href');
  const items = [
    edit && selected && state.selection.$from.parent.type.spec.marks !== '' && { node: formatting(ed) },
    edit && selected && '-',
    href && { label: href.startsWith('note://') ? L('Открыть заметку') : L('Открыть ссылку'), icon: 'external', action: () => deps.follow(href) },
    edit && { label: L('Ссылка на сайт…'), icon: 'link', hint: 'Ctrl+K', action: deps.link },
    edit && { label: L('Ссылка на заметку…'), icon: 'notes', action: deps.noteLink },
    edit && selected && { label: L('Сноска…'), icon: 'footnote', hint: 'Ctrl+Alt+F', action: deps.footnote },
    edit && '-',
    edit && selected && { label: L('Вырезать'), icon: 'cut', hint: 'Ctrl+X', action: clip('cut') },
    selected && { label: L('Копировать'), icon: 'copy', hint: 'Ctrl+C', action: clip('copy') },
    edit && { label: L('Вставить'), icon: 'paste', hint: 'Ctrl+V', action: () => paste(ed, deps).catch(fail) },
  ].filter(Boolean);
  while (items.at(-1) === '-') items.pop();
  if (!items.length) return true;
  menu(items, anchor);
  // Выделение в тексте не должно пропадать от щелчка по меню.
  document.querySelector('.pop:not(.closing)')?.addEventListener('mousedown', (e) => e.preventDefault());
  return true;
}
