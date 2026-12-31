// Редактор на TipTap/ProseMirror и расширения под возможности «заметок».
import { L, lang, locale } from './i18n.js';
import { currentRates, loadRates, loadRatesQuietly } from './currency.js';
import { Editor, Extension, Mark, Node, mergeAttributes } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { BulletList, ListItem, TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import Highlight from '@tiptap/extension-highlight';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import TextAlign from '@tiptap/extension-text-align';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { hexColors, isHexColor } from './color.js';
import { avatarNode } from './icons.js';
import { define, solve } from './math.js';
import { formatSize, h, icon, os, toast } from './ui.js';

const TAG = /(?<![\p{L}\p{N}_#/])#([\p{L}\p{N}_-]*\p{L}[\p{L}\p{N}_-]*)/gu;

export const assetName = (src) => /^assets\/([\w]+\.[\w]+)$/.exec(src || '')?.[1] || null;

// ---------- узлы и отметки ----------

const data = (name, attr = `data-${name}`) => ({
  default: null,
  parseHTML: (el) => el.getAttribute(attr),
  renderHTML: (a) => (a[name] == null ? {} : { [attr]: a[name] }),
});

const NoteImage = Image.extend({
  addAttributes() {
    return { ...this.parent?.(), size: data('size'), strokes: data('strokes'), name: data('name') };
  },
});

const Attachment = Node.create({
  name: 'attachment',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({ src: data('src'), name: data('name'), size: data('size') }),
  parseHTML: () => [{ tag: 'div[data-attachment]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-attachment': '' })],
  addNodeView() {
    return ({ node }) => {
      const { src, name, size } = node.attrs;
      const file = assetName(src);
      const open = () => file && os('open-asset', { name: file, filename: name || file }).catch(() => {});
      const save = () => file && os('save-asset', { name: file, filename: name || file }).catch(() => {});
      const dom = h('div', { class: 'attachment', ondblclick: open },
        icon('file', 26),
        h('div', { class: 'att-info' }, h('b', {}, name || L('Файл')), h('span', {}, formatSize(size))),
        h('button', { type: 'button', class: 'btn small', onclick: open }, L('Открыть')),
        h('button', { type: 'button', class: 'ib small', title: L('Сохранить как…'), onclick: save }, icon('download', 15)));
      return { dom };
    };
  },
});

const Media = Node.create({
  name: 'media',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes: () => ({ src: data('src'), name: data('name'), kind: data('kind') }),
  parseHTML: () => [{ tag: 'div[data-media]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-media': '' })],
  addNodeView() {
    return ({ node }) => {
      const player = h(node.attrs.kind === 'video' ? 'video' : 'audio', { controls: true, preload: 'metadata' });
      let url = null;
      // Через blob работает перемотка; у записей MediaRecorder длительность узнаётся только после «прыжка» в конец.
      if (assetName(node.attrs.src)) {
        fetch(node.attrs.src).then((r) => (r.ok ? r.blob() : null)).then((b) => {
          if (!b) return;
          url = URL.createObjectURL(b);
          player.src = url;
          player.addEventListener('loadedmetadata', () => {
            if (player.duration !== Infinity) return;
            player.currentTime = 1e10;
            player.addEventListener('timeupdate', () => { player.currentTime = 0; }, { once: true });
          }, { once: true });
        });
      }
      const dom = h('div', { class: 'media' }, h('span', { class: 'media-name' }, node.attrs.name || ''), player);
      return { dom, destroy: () => url && URL.revokeObjectURL(url), stopEvent: () => true, ignoreMutation: () => true };
    };
  },
});

const hostOf = (href) => { try { return new URL(href).hostname.replace(/^www\./, ''); } catch { return href; } };

/** Карточка ссылки: картинка, название и описание страницы. */
/** Стоит ли курсор в пустой строке: обычный текст, пункт списка, ячейка таблицы, цитата. */
export function onOwnLine(state) {
  const { empty, $from } = state.selection;
  return empty && $from.parent.type.name === 'paragraph' && !$from.parent.content.size;
}

/** Текст, который целиком является адресом страницы, — сам адрес; иначе null. */
export function lineUrl(text) {
  const url = (text || '').trim();
  if (!/^(https?:\/\/|www\.)[^\s<>"]+\.?[^\s<>"]*$/i.test(url)) return null;
  return /^www\./i.test(url) ? `https://${url}` : url;
}

const LinkCard = Node.create({
  name: 'linkCard',
  group: 'block',
  atom: true,
  draggable: true,
  addOptions: () => ({ onOpen() {}, onMenu() {} }),
  addAttributes: () => ({
    href: data('href'), title: data('title'), description: data('description'), image: data('image'), site: data('site'),
    // Метка на время загрузки предпросмотра, в файл не пишется.
    loading: { default: null, rendered: false },
  }),
  parseHTML: () => [{ tag: 'div[data-link-card]' }],
  renderHTML({ HTMLAttributes }) {
    const href = HTMLAttributes['data-href'] || '';
    return ['div', mergeAttributes(HTMLAttributes, { 'data-link-card': '' }),
      ['a', /^https?:/i.test(href) ? { href } : {}, HTMLAttributes['data-title'] || href]];
  },
  renderText: ({ node }) => `${node.attrs.title || ''} ${node.attrs.href}`.trim(),
  addNodeView() {
    return ({ node, getPos }) => {
      let current = node;
      const dom = h('div', {
        onclick: (e) => { if (!e.target.closest('.lc-more')) this.options.onOpen(current.attrs.href); },
        oncontextmenu: (e) => { e.preventDefault(); this.options.onMenu(getPos(), current, { x: e.clientX, y: e.clientY }); },
      });
      const render = () => {
        const { href, title, description, image, site, loading } = current.attrs;
        dom.className = `linkcard${loading ? ' loading' : ''}`;
        dom.title = href;
        dom.replaceChildren(...[
          assetName(image) ? h('img', { src: image, alt: '' }) : null,
          h('div', { class: 'lc-text' },
            h('b', {}, loading ? L('Загружается предпросмотр…') : title || href),
            description ? h('p', {}, description) : null,
            h('span', {}, site || hostOf(href))),
          h('button', {
            type: 'button', class: 'lc-more', title: L('Действия со ссылкой'),
            onclick: (e) => this.options.onMenu(getPos(), current, e.currentTarget),
          }, icon('more', 15)),
        ].filter(Boolean));
      };
      render();
      return {
        dom,
        update(next) {
          if (next.type !== current.type) return false;
          current = next;
          render();
          return true;
        },
        stopEvent: (e) => Boolean(e.target.closest?.('.lc-more')),
        ignoreMutation: () => true,
      };
    };
  },
});

/** Диапазон ссылки с адресом href вокруг позиции pos. */
export function linkRange(doc, pos, href) {
  return markRange(doc, pos, (m) => m.type.name === 'link' && m.attrs.href === href);
}

function markRange(doc, pos, same) {
  const $pos = doc.resolve(pos);
  let from = null;
  let to = null;
  let found = null;
  const check = () => { if (from !== null && pos >= from && pos <= to) found = { from, to }; from = null; };
  $pos.parent.forEach((child, offset) => {
    const a = $pos.start() + offset;
    if (child.marks.some(same)) {
      if (from === null) from = a;
      to = a + child.nodeSize;
    } else check();
  });
  check();
  return found;
}

/** Карточка другой заметки: фото, первые слова и аватарка. Данные берутся из самой заметки. */
const NoteCard = Node.create({
  name: 'noteCard',
  group: 'block',
  atom: true,
  draggable: true,
  addOptions: () => ({ get: () => null, onOpen() {}, onMenu() {} }),
  addAttributes: () => ({ id: data('id'), title: data('title') }),
  parseHTML: () => [{ tag: 'div[data-note-card]', priority: 60 }],
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-note-card': '' }),
      ['a', { href: `note://${HTMLAttributes['data-id']}` }, HTMLAttributes['data-title'] || L('Заметка')]];
  },
  renderText: ({ node }) => node.attrs.title || '',
  addNodeView() {
    return ({ node, getPos }) => {
      let current = node;
      const open = () => this.options.onOpen(`note://${current.attrs.id}`);
      const menuAt = (anchor) => this.options.onMenu(getPos(), current, anchor);
      const dom = h('div', {
        onclick: (e) => { if (!e.target.closest('.lc-more')) open(); },
        oncontextmenu: (e) => { e.preventDefault(); menuAt({ x: e.clientX, y: e.clientY }); },
      });
      const render = () => {
        const n = this.options.get(current.attrs.id);
        dom.className = `notecard${n ? '' : ' gone'}`;
        dom.title = n ? L('Открыть заметку') : L('Эта заметка удалена');
        dom.replaceChildren(...[
          n?.thumb ? h('img', { class: 'nc-photo', src: n.thumb, alt: '' }) : null,
          h('div', { class: 'lc-text' },
            h('div', { class: 'nc-head' },
              avatarNode(n?.avatar, 24) || h('span', { class: 'av', style: '--s:24px' }, icon(n?.locked ? 'lock' : 'notes', 13)),
              h('b', {}, n?.title || current.attrs.title || L('Заметка'))),
            h('p', {}, !n ? L('Заметка удалена') : n.locked ? L('Заблокировано') : n.snippet || L('Нет дополнительного текста')),
            n?.folder ? h('span', {}, n.folder) : null),
          h('button', { type: 'button', class: 'lc-more', title: L('Действия со ссылкой'), onclick: (e) => menuAt(e.currentTarget) }, icon('more', 15)),
        ].filter(Boolean));
      };
      render();
      return {
        dom,
        update(next) {
          if (next.type !== current.type) return false;
          current = next;
          render();
          return true;
        },
        stopEvent: (e) => e.type === 'contextmenu' || Boolean(e.target.closest?.('.lc-more')),
        ignoreMutation: () => true,
      };
    };
  },
});

/** Аватарка слева от заголовка: только у заметки с заголовком. */
const TitleAvatar = Extension.create({
  name: 'titleAvatar',
  addOptions: () => ({ get: () => '', onClick() {} }),
  addProseMirrorPlugins() {
    const { get, onClick } = this.options;
    const { editor } = this;
    return [new Plugin({
      props: {
        decorations({ doc }) {
          const first = doc.firstChild;
          if (first?.type.name !== 'heading' || !first.textContent.trim()) return null;
          const value = get();
          if (!value && !editor.isEditable) return null;
          const title = value ? L('Аватарка заметки') : L('Добавить аватарку');
          return DecorationSet.create(doc, [
            Decoration.node(0, first.nodeSize, { class: value ? 'with-avatar' : 'can-avatar' }),
            Decoration.widget(1, () => h('button', {
              type: 'button', class: `title-avatar${value ? '' : ' add'}`, contenteditable: 'false', title, 'aria-label': title,
              onmousedown: (e) => e.preventDefault(),
              onclick: (e) => onClick(e.currentTarget),
            }, avatarNode(value, 44) || icon('plus', 14)), { side: -1, key: `avatar-${value}`, stopEvent: () => true, ignoreSelection: true }),
          ]);
        },
      },
    })];
  },
});

const DashableBulletList = BulletList.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      dashed: {
        default: false,
        parseHTML: (el) => el.hasAttribute('data-dashed'),
        renderHTML: (a) => (a.dashed ? { 'data-dashed': '' } : {}),
      },
    };
  },
});

const BlockExtras = Extension.create({
  name: 'blockExtras',
  addGlobalAttributes: () => [
    {
      types: ['paragraph', 'heading'],
      attributes: {
        indent: {
          default: 0,
          parseHTML: (el) => Number(el.getAttribute('data-indent')) || 0,
          renderHTML: (a) => (a.indent ? { 'data-indent': a.indent } : {}),
        },
      },
    },
    {
      types: ['heading'],
      attributes: {
        collapsed: {
          default: false,
          keepOnSplit: false,
          parseHTML: (el) => el.hasAttribute('data-collapsed'),
          renderHTML: (a) => (a.collapsed ? { 'data-collapsed': '' } : {}),
        },
      },
    },
  ],
});

export function shiftIndent(editor, delta) {
  const { state, view } = editor;
  const { from, to } = state.selection;
  const tr = state.tr;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'paragraph' || node.type.name === 'heading') {
      const indent = Math.max(0, Math.min(8, node.attrs.indent + delta));
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent });
      return false;
    }
    return true;
  });
  view.dispatch(tr);
}

const MathResult = Mark.create({
  name: 'mathResult',
  inclusive: false,
  // У пересчёта валют: из чего он получен и по курсу какого дня.
  addAttributes: () => ({ expr: data('expr'), rate: data('rate') }),
  parseHTML: () => [{ tag: 'span[data-math]' }],
  renderHTML: ({ mark, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-math': '' },
    mark.attrs.rate ? { title: L`Курс на ${new Date(Number(mark.attrs.rate)).toLocaleDateString(locale)}` } : {}), 0],
});

/** Сноска: пометка на слове, текст которой показывается во всплывающем окошке. */
const Footnote = Mark.create({
  name: 'footnote',
  priority: 1100, // снаружи остальных пометок: один номер на всё слово
  inclusive: false,
  addAttributes: () => ({ id: data('id', 'data-footnote'), note: data('note') }),
  parseHTML: () => [{ tag: 'span[data-footnote]' }],
  renderHTML: ({ HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { class: 'fn' }), 0],
});

/** Диапазон сноски с номером id вокруг позиции pos. */
export function footnoteRange(doc, pos, id) {
  return markRange(doc, pos, (m) => m.type.name === 'footnote' && m.attrs.id === id);
}

const PENDING = new PluginKey('mathPending');
const mathOptions = () => ({ rates: currentRates(), english: lang === 'en' });

/** Переменные, объявленные в строках выше позиции before. */
function variables(doc, before) {
  const vars = new Map();
  const options = mathOptions();
  doc.descendants((node, pos) => {
    if (node.isTextblock && pos < before) define(node.textContent, vars, options);
  });
  return vars;
}

const putResult = (tr, at, { text, expr = null, rate = null }) => {
  const { schema } = tr.doc.type;
  tr.insert(at, schema.text(text, [schema.marks.mathResult.create({ expr, rate })]));
};

/** Курсы ещё в пути: «=» уже набран, результат встанет за ним, когда они придут. */
function answerLater(view) {
  loadRates().then(() => {
    if (view.isDestroyed) return;
    const at = PENDING.getState(view.state);
    const tr = view.state.tr.setMeta(PENDING, null).setMeta('ratesLoaded', true);
    const $at = at === null || !view.editable ? null : view.state.doc.resolve(at);
    // Если после «=» уже что-то напечатано, в чужие слова не вмешиваемся.
    if ($at && $at.parent.textBetween(0, $at.parentOffset, ' ', ' ').endsWith('=')
      && !$at.parent.textBetween($at.parentOffset, $at.parent.content.size, ' ', ' ').trim()) {
      const line = $at.parent.textBetween(0, $at.parentOffset - 1, ' ', ' ');
      const result = solve(line, variables(view.state.doc, $at.before()), mathOptions());
      if (result?.text) {
        const { selection } = view.state;
        putResult(tr, at, result);
        if (selection.empty && selection.from === at) tr.setSelection(TextSelection.create(tr.doc, at + result.text.length));
      }
    }
    view.dispatch(tr);
  }).catch(() => {
    if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(PENDING, null));
    toast(L('Не удалось получить курсы валют: проверьте подключение к интернету'));
  });
}

/** Подставляет результат после «=» и пересчитывает его при изменении чисел выше. */
const MathNotes = Extension.create({
  name: 'mathNotes',
  addKeyboardShortcuts() {
    return {
      // Один Backspace убирает весь подставленный результат.
      Backspace: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        const before = $from.nodeBefore;
        if (!empty || !before?.marks.some((m) => m.type.name === 'mathResult')) return false;
        return editor.commands.deleteRange({ from: $from.pos - before.nodeSize, to: $from.pos });
      },
    };
  },
  addProseMirrorPlugins() {
    let shown = null;
    return [new Plugin({
      key: PENDING,
      // Где стоит «=», ждущий курсов валют.
      state: {
        init: () => null,
        apply(tr, at) {
          const next = tr.getMeta(PENDING);
          if (next !== undefined) return next;
          if (at === null || !tr.docChanged) return at;
          const moved = tr.mapping.mapResult(at, -1);
          return moved.deleted ? null : moved.pos;
        },
      },
      view: (view) => {
        shown = view;
        return {};
      },
      props: {
        handleTextInput(view, from, to, text) {
          if (text !== '=' || from !== to) return false;
          const $from = view.state.doc.resolve(from);
          if (!$from.parent.isTextblock || $from.parent.type.spec.code || $from.parentOffset !== $from.parent.content.size) return false;
          const line = $from.parent.textBetween(0, $from.parentOffset, ' ', ' ');
          if (/^\s*[\p{L}_][\p{L}\p{N}_]*\s*$/u.test(line)) return false; // «имя =» — это объявление
          const result = solve(line, variables(view.state.doc, $from.before()), mathOptions());
          if (result === null) return false;
          const tr = view.state.tr.insertText('=', from);
          if (result.needRates) {
            view.dispatch(tr.setMeta(PENDING, from + 1));
            answerLater(view);
          } else {
            putResult(tr, from + 1, result);
            view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + 1 + result.text.length)));
          }
          return true;
        },
      },
      appendTransaction(trs, _old, state) {
        if (!trs.some((t) => (t.docChanged && !t.getMeta('mathUpdate')) || t.getMeta('ratesLoaded'))) return null;
        const vars = new Map();
        const fixes = [];
        const options = mathOptions();
        let missing = false;
        state.doc.descendants((node, pos) => {
          if (!node.isTextblock) return true;
          let line = '';
          node.forEach((child, offset) => {
            const mark = child.marks.find((m) => m.type.name === 'mathResult');
            if (mark && child.isText && line.trimEnd().endsWith('=')) {
              const result = solve(line.trimEnd().slice(0, -1), vars, options);
              if (result?.needRates) missing = true;
              // Пересчёт валют держится курса своего дня, пока не изменились сами числа.
              else if (result && (result.expr ? result.expr !== mark.attrs.expr : result.text !== child.text || mark.attrs.expr)) {
                fixes.push({ from: pos + 1 + offset, to: pos + 1 + offset + child.nodeSize, result });
              }
            }
            line += child.isText ? child.text : ' ';
          });
          define(line, vars, options);
          return false;
        });
        if (missing) {
          loadRatesQuietly()?.then(() => {
            if (shown && !shown.isDestroyed) shown.dispatch(shown.state.tr.setMeta('ratesLoaded', true));
          }, () => {});
        }
        if (!fixes.length) return null;
        const tr = state.tr.setMeta('mathUpdate', true);
        for (const f of fixes.reverse()) {
          tr.delete(f.from, f.to);
          putResult(tr, f.from, f.result);
        }
        return tr;
      },
    })];
  },
});

const Hashtags = (onTag) => Extension.create({
  name: 'hashtags',
  addProseMirrorPlugins() {
    const scan = (doc) => {
      const decos = [];
      doc.descendants((node, pos, parent) => {
        if (!node.isText) return;
        // Кружки цвета ставятся и в блоках кода, теги там не ищутся.
        for (const { index, color } of hexColors(node.text)) {
          decos.push(Decoration.widget(pos + index, () => h('span', { class: 'color-dot', title: color, style: `background:${color}` }), { side: -1, key: `color ${color}`, marks: [] }));
        }
        if (parent.type.spec.code) return;
        for (const m of node.text.matchAll(TAG)) {
          if (isHexColor(m[1])) continue;
          decos.push(Decoration.inline(pos + m.index, pos + m.index + m[0].length, { class: 'hashtag', 'data-tag': m[1].toLowerCase(), title: L('Ctrl+щелчок — все заметки с тегом') }));
        }
      });
      return DecorationSet.create(doc, decos);
    };
    return [new Plugin({
      state: { init: (_, s) => scan(s.doc), apply: (tr, old) => (tr.docChanged ? scan(tr.doc) : old) },
      props: {
        decorations(state) { return this.getState(state); },
        handleClick(_view, _pos, event) {
          const tag = event.target.closest?.('.hashtag');
          if (tag && (event.ctrlKey || event.metaKey)) { onTag(tag.dataset.tag); return true; }
          return false;
        },
      },
    })];
  },
});

/** Сворачивание разделов под заголовками. */
function sections(doc) {
  const headings = [];
  let level = 0;
  let owner = null;
  const hidden = [];
  doc.forEach((node, pos) => {
    const isHeading = node.type.name === 'heading';
    if (level && isHeading && node.attrs.level <= level) level = 0;
    if (level) { hidden.push({ from: pos, to: pos + node.nodeSize, owner }); return; }
    if (isHeading && node.attrs.level > 1) {
      headings.push({ pos, node });
      if (node.attrs.collapsed) { level = node.attrs.level; owner = pos; }
    }
  });
  return { headings, hidden };
}

const Collapsible = Extension.create({
  name: 'collapsible',
  addProseMirrorPlugins: () => [new Plugin({
    key: new PluginKey('collapsible'),
    props: {
      decorations(state) {
        const { headings, hidden } = sections(state.doc);
        const decos = hidden.map((r) => Decoration.node(r.from, r.to, { class: 'collapsed-hidden' }));
        for (const { pos, node } of headings) {
          const collapsed = node.attrs.collapsed;
          decos.push(Decoration.widget(pos + 1, (view, getPos) => h('button', {
            type: 'button',
            class: `fold${collapsed ? ' closed' : ''}`,
            title: collapsed ? L('Развернуть раздел') : L('Свернуть раздел'),
            contenteditable: 'false',
            onmousedown: (e) => {
              e.preventDefault();
              const at = getPos() - 1;
              const current = view.state.doc.nodeAt(at);
              const tr = view.state.tr.setNodeMarkup(at, undefined, { ...current.attrs, collapsed: !current.attrs.collapsed });
              // Курсор из сворачиваемого раздела переносим в заголовок, иначе раздел тут же раскроется.
              const { head } = tr.selection;
              if (sections(tr.doc).hidden.some((r) => head > r.from && head < r.to)) {
                tr.setSelection(TextSelection.create(tr.doc, at + current.nodeSize - 1));
              }
              view.dispatch(tr);
            },
          }, icon('down', 14)), { side: -1, key: `fold-${collapsed}`, stopEvent: () => true }));
        }
        return DecorationSet.create(state.doc, decos);
      },
    },
    // Курсор не должен оставаться в скрытом тексте: раскрываем раздел.
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.docChanged || t.selectionSet)) return null;
      const { head } = state.selection;
      const range = sections(state.doc).hidden.find((r) => head > r.from && head < r.to);
      if (!range) return null;
      const node = state.doc.nodeAt(range.owner);
      return state.tr.setNodeMarkup(range.owner, undefined, { ...node.attrs, collapsed: false });
    },
  })],
});

const Placeholder = Extension.create({
  name: 'emptyHint',
  addProseMirrorPlugins: () => [new Plugin({
    props: {
      decorations({ doc }) {
        const first = doc.firstChild;
        if (doc.childCount !== 1 || !first.isTextblock || first.content.size) return null;
        return DecorationSet.create(doc, [Decoration.node(0, first.nodeSize, { class: 'empty', 'data-hint': first.type.name === 'heading' ? L('Название') : L('Начните писать…') })]);
      },
    },
  })],
});

/** Поиск и замена внутри заметки. */
const findKey = new PluginKey('find');
function matches(doc, query) {
  const out = [];
  const q = query.toLowerCase();
  if (!q) return out;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const text = node.textBetween(0, node.content.size, '\n', '\ufffc').toLowerCase();
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) out.push({ from: pos + 1 + i, to: pos + 1 + i + q.length });
    return false;
  });
  return out;
}

const Find = Extension.create({
  name: 'find',
  addProseMirrorPlugins: () => [new Plugin({
    key: findKey,
    state: {
      init: () => ({ query: '', index: 0 }),
      apply: (tr, value) => tr.getMeta(findKey) || value,
    },
    props: {
      decorations(state) {
        const { query, index } = findKey.getState(state);
        return DecorationSet.create(state.doc, matches(state.doc, query).map((m, i) => Decoration.inline(m.from, m.to, { class: i === index ? 'found current' : 'found' })));
      },
    },
  })],
});

export function find(editor, query, step = 0) {
  const all = matches(editor.state.doc, query);
  const old = findKey.getState(editor.state);
  const index = all.length ? (((old.query === query ? old.index + step : 0) % all.length) + all.length) % all.length : 0;
  const tr = editor.state.tr.setMeta(findKey, { query, index });
  // Найденное в свёрнутом разделе нужно показать.
  const hit = all[index];
  const folded = hit && sections(editor.state.doc).hidden.find((r) => hit.from > r.from && hit.from < r.to);
  if (folded) {
    const node = editor.state.doc.nodeAt(folded.owner);
    tr.setNodeMarkup(folded.owner, undefined, { ...node.attrs, collapsed: false });
  }
  editor.view.dispatch(tr);
  editor.view.dom.querySelector('.found.current')?.scrollIntoView({ block: 'center' });
  return { total: all.length, index };
}

export function replace(editor, query, text, all) {
  const list = matches(editor.state.doc, query);
  if (!list.length) return;
  const targets = all ? [...list].reverse() : [list[Math.min(findKey.getState(editor.state).index, list.length - 1)]];
  const tr = editor.state.tr;
  for (const t of targets) tr.insertText(text, t.from, t.to);
  editor.view.dispatch(tr);
}

// ---------- стили абзацев и клавиши ----------

export function setStyle(editor, style) {
  const chain = editor.chain().focus();
  if (editor.isActive('codeBlock') && style !== 'mono') chain.setParagraph();
  if (style === 'title') chain.setHeading({ level: 1 });
  else if (style === 'heading') chain.setHeading({ level: 2 });
  else if (style === 'sub') chain.setHeading({ level: 3 });
  else if (style === 'body') chain.setParagraph();
  else if (style === 'mono') chain.setCodeBlock();
  chain.run();
}

export function setList(editor, kind) {
  const chain = () => editor.chain().focus();
  if (kind === 'check') return chain().toggleTaskList().run();
  if (kind === 'ordered') return chain().toggleOrderedList().run();
  const dashed = kind === 'dashed';
  if (editor.isActive('bulletList')) {
    if (editor.getAttributes('bulletList').dashed === dashed) return chain().toggleBulletList().run();
    return chain().updateAttributes('bulletList', { dashed }).run();
  }
  return chain().toggleBulletList().updateAttributes('bulletList', { dashed }).run();
}

/** Пересобирает список: unchecked сверху, отмеченные снизу. */
function sortTaskList(editor, listPos) {
  const list = editor.state.doc.nodeAt(listPos);
  if (list?.type.name !== 'taskList') return;
  const items = [];
  list.forEach((c) => items.push(c));
  const sorted = [...items].sort((a, b) => Number(a.attrs.checked) - Number(b.attrs.checked));
  if (sorted.every((c, i) => c === items[i])) return;
  editor.view.dispatch(editor.state.tr.replaceWith(listPos + 1, listPos + list.nodeSize - 1, sorted));
}

export function checklistAction(editor, action) {
  const tr = editor.state.tr;
  const found = [];
  editor.state.doc.descendants((node, pos) => { if (node.type.name === 'taskItem') found.push({ node, pos }); });
  if (action === 'clear') {
    for (const { node, pos } of found.reverse()) {
      if (!node.attrs.checked) continue;
      const from = tr.mapping.map(pos);
      const $from = tr.doc.resolve(from);
      // Последний пункт удаляем вместе со списком.
      if ($from.parent.childCount === 1) tr.delete($from.before(), $from.after());
      else tr.delete(from, from + node.nodeSize);
    }
  } else {
    for (const { node, pos } of found) tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: action === 'all' });
  }
  editor.view.dispatch(tr);
}

const Keys = Extension.create({
  name: 'notesKeys',
  priority: 1000,
  addKeyboardShortcuts() {
    const e = this.editor;
    const style = (s) => () => { setStyle(e, s); return true; };
    const list = (k) => () => { setList(e, k); return true; };
    return {
      'Mod-Shift-t': style('title'),
      'Mod-Shift-h': style('heading'),
      'Mod-Shift-j': style('sub'),
      'Mod-Shift-b': style('body'),
      'Mod-Shift-m': style('mono'),
      'Mod-Shift-l': list('check'),
      'Mod-Shift-7': list('bullet'),
      'Mod-Shift-8': list('dashed'),
      'Mod-Shift-9': list('ordered'),
      'Mod-Shift-u': () => {
        if (!e.isActive('taskItem')) return false;
        return e.commands.updateAttributes('taskItem', { checked: !e.getAttributes('taskItem').checked });
      },
      Tab: () => {
        if (e.isActive('table')) return false;
        if (e.isActive('taskItem')) { e.commands.sinkListItem('taskItem'); return true; }
        if (e.isActive('listItem')) { e.commands.sinkListItem('listItem'); return true; }
        if (e.isActive('codeBlock')) return e.commands.insertContent('\t');
        shiftIndent(e, 1);
        return true;
      },
      'Shift-Tab': () => {
        if (e.isActive('table')) return false;
        if (e.isActive('taskItem')) { e.commands.liftListItem('taskItem'); return true; }
        if (e.isActive('listItem')) { e.commands.liftListItem('listItem'); return true; }
        shiftIndent(e, -1);
        return true;
      },
    };
  },
});

// ---------- счётчик знаков ----------

const GRAPHEMES = new Intl.Segmenter();
// Неизменённые абзацы ProseMirror — те же самые объекты, их не пересчитываем.
const counted = new WeakMap();

/**
 * Знаки так, как их видит читатель: эмодзи и буква с ударением — один знак, несколько пробелов подряд — один,
 * переносы строк, пробелы по краям строк, невидимые символы, картинки и карточки не считаются.
 */
export function countChars(doc) {
  let all = 0;
  let solid = 0;
  doc.descendants((node) => {
    if (!node.isTextblock) return true;
    let n = counted.get(node);
    if (!n) {
      n = [0, 0];
      const text = node.textBetween(0, node.content.size, '', (leaf) => (leaf.type.name === 'hardBreak' ? '\n' : ''));
      for (const line of text.split('\n')) {
        const clean = line.replace(/[\u00ad\u200b\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim();
        for (const { segment } of GRAPHEMES.segment(clean)) {
          n[0]++;
          if (segment !== ' ') n[1]++;
        }
      }
      counted.set(node, n);
    }
    all += n[0];
    solid += n[1];
    return false;
  });
  return { all, solid };
}

// ---------- создание и разбор ----------

export function createEditor({
  element, content, settings, onChange, onSelect, onTag, onLink, onFiles, onNoteLink, onDrawing, onUrl, onCardMenu,
  noteCard = {}, avatar = {}, onContextMenu,
}) {
  const editor = new Editor({
    element,
    content,
    extensions: [
      StarterKit.configure({
        bulletList: false,
        listItem: false,
        heading: { levels: [1, 2, 3] },
        link: {
          openOnClick: false,
          protocols: ['note'],
          HTMLAttributes: { rel: 'noopener noreferrer', target: null },
        },
        dropcursor: { width: 2, color: 'var(--accent)' },
      }),
      DashableBulletList, TaskList,
      // Пункт списка может состоять из одной карточки ссылки, без пустой строки над ней.
      ListItem.extend({ content: '(paragraph | linkCard) block*' }),
      TaskItem.extend({ content: '(paragraph | linkCard) block*' }).configure({ nested: true, a11y: { checkboxLabel: (node) => L`Пункт: ${node.textContent || L('пустой')}` } }),
      TableKit.configure({ table: { resizable: true } }),
      NoteImage.configure({ allowBase64: true }),
      Highlight.configure({ multicolor: true }), TextStyle, Color,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      BlockExtras, Attachment, Media, MathResult, MathNotes, Footnote, Collapsible, Placeholder, Find, Keys,
      Hashtags(onTag),
      LinkCard.configure({ onOpen: onLink, onMenu: onCardMenu }),
      NoteCard.configure({ onOpen: onLink, ...noteCard }),
      TitleAvatar.configure(avatar),
    ],
    editorProps: {
      attributes: { spellcheck: 'true', 'aria-label': L('Текст заметки') },
      handleTextInput(view, from, _to, text) {
        // «>>» — ссылка на другую заметку.
        if (text !== '>' || view.state.doc.textBetween(Math.max(0, from - 1), from) !== '>') return false;
        view.dispatch(view.state.tr.delete(from - 1, from));
        onNoteLink();
        return true;
      },
      handleClick(_view, _pos, event) {
        const a = event.target.closest?.('a[href]');
        if (!a || event.altKey) return false;
        event.preventDefault();
        onLink(a.getAttribute('href'));
        return true;
      },
      handleDOMEvents: {
        contextmenu: (view, event) => onContextMenu?.(view, event) || false,
      },
      handleDoubleClickOn(_view, _pos, node) {
        if (node.type.name !== 'image') return false;
        onDrawing(node);
        return true;
      },
      handlePaste(view, event) {
        const dt = event.clipboardData;
        const files = [...(dt?.files || [])];
        // Один адрес отдельной строкой превращается в карточку с предпросмотром.
        const url = lineUrl(dt?.getData('text/plain'));
        if (onUrl && !files.length && url && onOwnLine(view.state)) {
          onUrl(url);
          return true;
        }
        const html = dt?.getData('text/html') || '';
        // Картинку из браузера берём файлом, а не ссылкой; текст из Word и т. п. вставляем как текст.
        const loneImage = /<img\b/i.test(html) && !new DOMParser().parseFromString(html, 'text/html').body.textContent.trim();
        if (!files.length || (html && !loneImage) || (!html && dt.getData('text/plain'))) return false;
        onFiles(files);
        return true;
      },
      handleDrop(view, event, _slice, moved) {
        const files = [...(event.dataTransfer?.files || [])];
        if (moved || !files.length) return false;
        event.preventDefault();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (at) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at.pos))));
        onFiles(files);
        return true;
      },
    },
    onUpdate: onChange,
    onSelectionUpdate: onSelect,
  });

  editor.view.dom.addEventListener('change', (e) => {
    if (e.target.type !== 'checkbox' || !settings.sortChecked) return;
    const li = e.target.closest('li');
    setTimeout(() => {
      if (editor.isDestroyed || !li.isConnected) return;
      const $pos = editor.state.doc.resolve(editor.view.posAtDOM(li, 0));
      for (let d = $pos.depth; d > 0; d--) {
        if ($pos.node(d).type.name === 'taskList') { sortTaskList(editor, $pos.before(d)); return; }
      }
    }, 250);
  });
  return editor;
}

/** Всё, что нужно сохранить вместе с HTML: название, текст, теги, вложения. */
export function serialize(editor) {
  const doc = editor.state.doc;
  const lines = [];
  const items = [];
  const assets = new Set();
  const tags = new Set();
  const once = new Set();
  const cards = [];
  const footnotes = new Map();
  const add = (kind, src = '', name = '') => {
    const key = `${kind}\n${src}`;
    if (!once.has(key)) { once.add(key); items.push({ kind, src, name }); }
  };
  const use = (src) => { const a = assetName(src); if (a) assets.add(a); };

  doc.descendants((node) => {
    const type = node.type.name;
    if (node.isTextblock) {
      const text = node.textContent.trim();
      if (text) lines.push(text);
      if (!node.type.spec.code) for (const m of node.textContent.matchAll(TAG)) if (!isHexColor(m[1])) tags.add(m[1].toLowerCase());
    }
    if (type === 'image') {
      use(node.attrs.src);
      use(node.attrs.strokes);
      add(node.attrs.strokes ? 'drawing' : 'image', node.attrs.src, node.attrs.name || '');
    } else if (type === 'attachment') {
      use(node.attrs.src);
      add('file', node.attrs.src, node.attrs.name || '');
    } else if (type === 'media') {
      use(node.attrs.src);
      add(node.attrs.kind === 'video' ? 'video' : 'audio', node.attrs.src, node.attrs.name || '');
    } else if (type === 'linkCard') {
      use(node.attrs.image);
      add('link', node.attrs.href, node.attrs.title || node.attrs.href);
      cards.push(`${node.attrs.title || ''} ${node.attrs.description || ''} ${node.attrs.href}`);
    } else if (type === 'noteCard') {
      add('link', `note://${node.attrs.id}`, node.attrs.title || L('Заметка'));
      cards.push(node.attrs.title || '');
    } else if (type === 'taskList') add('checklist');
    else if (type === 'table') add('table');
    for (const mark of node.marks) {
      if (mark.type.name === 'link') add('link', mark.attrs.href, node.text || '');
      else if (mark.type.name === 'footnote') footnotes.set(mark.attrs.id, mark.attrs.note || '');
    }
  });

  const fallback = items.find((i) => i.name)?.name || (items[0] ? { image: L('Фото'), drawing: L('Рисунок'), audio: L('Аудиозапись'), video: L('Видео') }[items[0].kind] : '') || '';
  const title = (lines[0] || fallback).slice(0, 200);
  return {
    title,
    content: {
      html: editor.getHTML(),
      text: [...lines, ...cards, ...footnotes.values()].join('\n'),
      snippet: lines.slice(1).join(' ').slice(0, 140),
      tags: [...tags],
      items,
    },
    assets: [...assets],
  };
}
