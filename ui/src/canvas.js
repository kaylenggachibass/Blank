// Холсты: бесконечные доски, где заметки, тексты, фото и файлы лежат где угодно.
import { L } from './i18n.js';
import { assetName } from './editor.js';
import { avatarNode } from './icons.js';
import { panZoom } from './panzoom.js';
import { attach, attachItem } from './disk.js';
import { askTextFiles, isTextFile } from './textfile.js';
import { decodeText } from './import.js';
import { pickNoteDialog } from './panels.js';
import { api, confirmDialog, fail, formatSize, h, icon, iconButton, menu, modalOpen, os, promptDialog, toast, upload } from './ui.js';

const MAX_FILE = 200 * 1024 * 1024;
const COLORS = [['', L('Без цвета')], ['yellow', L('Жёлтый')], ['green', L('Зелёный')], ['blue', L('Голубой')], ['pink', L('Розовый')], ['violet', L('Сиреневый')]];
const uid = () => Math.random().toString(36).slice(2, 10);

export function createCanvasView({ notes, openNote, toggleSidebar, pickFiles }) {
  let list = [];
  let doc = null;
  let selected = new Set();
  let history = [];
  let saveTimer = 0;
  let saving = Promise.resolve();
  let dirty = false;
  const nodes = new Map();

  // ----- сохранение -----

  const changed = () => {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 500);
  };
  function flush() {
    clearTimeout(saveTimer);
    if (!dirty || !doc) return saving;
    dirty = false;
    const body = { id: doc.id, items: doc.items, view: doc.view };
    saving = saving.then(() => api('canvas/save', body)).then(() => {
      const row = list.find((c) => c.id === body.id);
      if (row && row.count !== body.items.length) { row.count = body.items.length; drawList(); }
    }).catch((e) => { dirty = true; fail(e); });
    return saving;
  }
  const remember = (snapshot = JSON.stringify(doc.items)) => {
    history.push(snapshot);
    if (history.length > 60) history.shift();
  };

  // ----- список холстов -----

  const listBox = h('div', { class: 'list-scroll canvas-list', role: 'listbox' });
  const total = h('span');
  const listPane = h('section', { class: 'listpane canvaspane' },
    h('header', {},
      iconButton('sidebar', L('Боковая панель (Ctrl+\\)'), toggleSidebar),
      h('div', { class: 'heading' }, h('h1', {}, L('Холсты')), total),
      iconButton('plus', L('Новый холст'), () => create().catch(fail), 'accent')),
    listBox);

  function drawList() {
    total.textContent = L`Всего: ${list.length}`;
    listBox.replaceChildren(...list.map((c) => h('button', {
      type: 'button', role: 'option', class: `canvas-row${c.id === doc?.id ? ' on' : ''}`, 'aria-selected': String(c.id === doc?.id),
      onclick: () => open(c.id).catch(fail),
      oncontextmenu: (e) => { e.preventDefault(); canvasMenu(c, { x: e.clientX, y: e.clientY }); },
    }, h('span', { class: 'fi' }, icon('canvas', 16)), h('span', {}, h('b', {}, c.name || L('Без названия')), h('small', {}, L`Элементов: ${c.count}`)))));
  }

  function canvasMenu(c, at) {
    menu([
      { label: L('Переименовать'), icon: 'pencil', action: () => rename(c) },
      { label: L('Удалить холст'), icon: 'trash', danger: true, action: () => remove(c) },
    ], at);
  }

  async function rename(c) {
    const name = await promptDialog(L('Название холста'), c.name);
    if (!name) return;
    await api('canvas/save', { id: c.id, name });
    c.name = name;
    if (doc?.id === c.id) doc.name = name;
    drawList();
    heading.textContent = doc?.name || '';
  }

  async function remove(c) {
    if (!(await confirmDialog(L`Удалить холст «${c.name}»?`, L('Всё, что на нём лежит, будет удалено. Сами заметки останутся.')))) return;
    await flush();
    await api('canvas/delete', { id: c.id });
    if (doc?.id === c.id) doc = null;
    await refresh();
  }

  async function create() {
    const name = await promptDialog(L('Новый холст'), L`Холст ${list.length + 1}`, L('Название'));
    if (!name) return;
    await flush();
    const c = await api('canvas/create', { name });
    list.push({ id: c.id, name: c.name, count: 0 });
    await open(c.id);
  }

  async function open(id) {
    await flush();
    if (dirty) return;
    doc = await api('canvas/get', { id });
    selected = new Set();
    history = [];
    drawList();
    drawBoard();
    if (doc.view?.scale) pz.set(doc.view);
    else fit();
  }

  async function refresh() {
    list = await api('canvas/list');
    const keep = list.find((c) => c.id === doc?.id) || list[0];
    if (keep) await open(keep.id);
    else { doc = null; drawList(); drawBoard(); }
  }

  // ----- доска -----

  const world = h('div', { class: 'world' });
  const empty = h('div', { class: 'blank board-empty' });
  const board = h('div', { class: 'board', tabindex: '-1' }, world, empty);
  const pz = panZoom(board, world, (view) => {
    if (!doc) return;
    doc.view = { ...view };
    changed();
  });
  const heading = h('h1');
  const undoButton = iconButton('undo', L('Отменить (Ctrl+Z)'), () => undo());
  const stage = h('section', { class: 'stage canvas', 'aria-label': L('Холст') },
    h('header', {},
      h('div', { class: 'heading' }, heading, h('span', {}, L('Двойной щелчок по пустому месту — новый текст'))),
      undoButton,
      iconButton('more', L('Действия с холстом'), (e) => doc && canvasMenu(list.find((c) => c.id === doc.id), e.currentTarget))),
    board);
  const tool = (name, label, fn) => h('button', { type: 'button', class: 'btn', onclick: (e) => Promise.resolve(fn(e.currentTarget)).catch(fail) }, icon(name, 16), h('span', {}, label));
  const dock = h('div', { class: 'floatbar dock' },
    tool('sticky', L('Текст'), () => addText()),
    tool('clip', L('Фото или файл'), (anchor) => attach(anchor, pickFiles, addFiles)),
    tool('notes', L('Заметка'), () => addNote()));
  const bar = pz.bar(() => fit());
  board.append(dock, bar);
  for (const el of [dock, bar]) el.addEventListener('pointerdown', (e) => e.stopPropagation());
  for (const el of [dock, bar]) el.addEventListener('dblclick', (e) => e.stopPropagation());

  /** Свободное место рядом с серединой экрана, чтобы новое не ложилось поверх старого. */
  const spot = (w, ht) => {
    const r = board.getBoundingClientRect();
    const c = pz.toWorld(r.left + r.width / 2, r.top + r.height / 2);
    const busy = (x, y) => doc.items.some((i) => x < i.x + i.w + 14 && x + w + 14 > i.x && y < i.y + i.h + 14 && y + ht + 14 > i.y);
    for (let ring = 0; ring < 12; ring++) {
      for (let dy = -ring; dy <= ring; dy++) {
        for (let dx = -ring; dx <= ring; dx++) {
          const x = Math.round(c.x - w / 2 + dx * 90);
          const y = Math.round(c.y - ht / 2 + dy * 80);
          if (Math.max(Math.abs(dx), Math.abs(dy)) === ring && !busy(x, y)) return { x, y };
        }
      }
    }
    return { x: Math.round(c.x - w / 2), y: Math.round(c.y - ht / 2) };
  };

  function bounds() {
    if (!doc?.items.length) return null;
    const x = Math.min(...doc.items.map((i) => i.x));
    const y = Math.min(...doc.items.map((i) => i.y));
    return { x, y, w: Math.max(...doc.items.map((i) => i.x + i.w)) - x, h: Math.max(...doc.items.map((i) => i.y + i.h)) - y };
  }
  const fit = () => { pz.fit(bounds()); if (doc) { doc.view = { ...pz.view }; changed(); } };

  const position = (el, i) => Object.assign(el.style, { left: `${i.x}px`, top: `${i.y}px`, width: `${i.w}px`, height: `${i.h}px` });

  function content(item) {
    if (item.type === 'text') {
      const area = h('textarea', { readonly: true, placeholder: L('Текст'), spellcheck: 'true', 'aria-label': L('Текст на холсте') });
      area.value = item.text || '';
      let before = '';
      area.addEventListener('focus', () => { before = JSON.stringify(doc.items); });
      area.addEventListener('input', () => { item.text = area.value; changed(); });
      area.addEventListener('blur', () => {
        area.readOnly = true;
        area.closest('.card')?.classList.remove('editing');
        if (before && before !== JSON.stringify(doc.items)) remember(before);
      });
      area.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); area.blur(); board.focus(); } });
      return area;
    }
    if (item.type === 'image') return h('img', { src: item.src, alt: item.name || '', draggable: 'false' });
    if (item.type === 'note') {
      const n = notes().get(item.note);
      if (!n) return h('div', { class: 'note-body' }, h('b', {}, L('Заметка удалена')));
      const thumb = !n.locked && n.items.find((x) => (x.kind === 'image' || x.kind === 'drawing') && assetName(x.src));
      return h('div', { class: 'note-body' },
        thumb ? h('img', { src: thumb.src, alt: '', draggable: 'false' }) : null,
        h('div', { class: 'note-head' }, (n.title && !n.locked && avatarNode(n.avatar, 28)) || icon(n.locked ? 'lock' : 'notes', 16), h('b', {}, n.title || L('Новая заметка'))),
        h('p', {}, n.locked ? L('Заблокировано') : n.snippet),
        h('button', { type: 'button', class: 'btn small', onclick: () => openNote(n.id) }, L('Открыть')));
    }
    const file = assetName(item.src);
    if (item.type === 'video' || item.type === 'audio') {
      return h('div', { class: 'media-body' }, h('span', {}, item.name), h(item.type, { controls: true, preload: 'metadata', src: item.src }));
    }
    const act = (op) => () => file && os(op, { name: file, filename: item.name || file }).catch(fail);
    return h('div', { class: 'file-body', ondblclick: act('open-asset') },
      icon('file', 28), h('div', {}, h('b', {}, item.name || L('Файл')), h('span', {}, formatSize(item.size))),
      iconButton('external', L('Открыть'), act('open-asset'), 'small'), iconButton('download', L('Сохранить как…'), act('save-asset'), 'small'));
  }

  function card(item) {
    const el = h('div', { class: `card card-${item.type}${item.color ? ` c-${item.color}` : ''}`, 'data-id': item.id },
      content(item), h('span', { class: 'grip', title: L('Изменить размер') }));
    position(el, item);
    el.addEventListener('pointerdown', (e) => grab(e, item, el));
    el.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (item.type === 'text') edit(item.id);
      else if (item.type === 'note' && notes().has(item.note)) openNote(item.note);
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!selected.has(item.id)) select([item.id]);
      itemMenu({ x: e.clientX, y: e.clientY });
    });
    nodes.set(item.id, el);
    return el;
  }

  function drawBoard() {
    nodes.clear();
    heading.textContent = doc?.name || L('Холст');
    world.replaceChildren(...(doc?.items || []).map(card));
    dock.hidden = bar.hidden = !doc;
    undoButton.disabled = !doc;
    drawEmpty();
    select([...selected]);
  }

  function drawEmpty() {
    empty.hidden = Boolean(doc?.items.length);
    if (empty.hidden) return;
    empty.replaceChildren(...[
      h('div', { class: 'blank-icon' }, icon('canvas', 44)),
      h('p', {}, doc ? L('Перетащите сюда фото и файлы или добавьте текст') : L('Холстов пока нет')),
      doc ? null : h('button', { type: 'button', class: 'btn primary', onclick: () => create().catch(fail) }, icon('plus', 16), L('Новый холст')),
    ].filter(Boolean));
  }

  function select(ids) {
    selected = new Set(ids.filter((id) => nodes.has(id)));
    for (const [id, el] of nodes) el.classList.toggle('on', selected.has(id));
  }

  function edit(id) {
    const el = nodes.get(id);
    const area = el?.querySelector('textarea');
    if (!area) return;
    el.classList.add('editing');
    area.readOnly = false;
    area.focus();
  }

  function grab(e, item, el) {
    if (e.button !== 0 || el.classList.contains('editing') || e.target.closest('button, audio, video')) { e.stopPropagation(); return; }
    e.stopPropagation();
    e.preventDefault();
    board.focus({ preventScroll: true });
    if (e.shiftKey || e.ctrlKey) select(selected.has(item.id) ? [...selected].filter((i) => i !== item.id) : [...selected, item.id]);
    else if (!selected.has(item.id)) select([item.id]);
    const resize = e.target.classList.contains('grip');
    const before = JSON.stringify(doc.items);
    const moving = resize ? [item] : doc.items.filter((i) => selected.has(i.id));
    const from = moving.map((i) => ({ ...i }));
    let moved = false;
    const move = (ev) => {
      const dx = (ev.clientX - e.clientX) / pz.view.scale;
      const dy = (ev.clientY - e.clientY) / pz.view.scale;
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      moved = true;
      moving.forEach((i, n) => {
        if (resize) {
          i.w = Math.max(120, Math.round(from[n].w + dx));
          // Фото сохраняют пропорции.
          i.h = i.type === 'image' ? Math.round((i.w * from[n].h) / from[n].w) : Math.max(70, Math.round(from[n].h + dy));
        } else {
          i.x = Math.round(from[n].x + dx);
          i.y = Math.round(from[n].y + dy);
        }
        position(nodes.get(i.id), i);
      });
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (moved) { remember(before); changed(); }
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  }

  function add(items) {
    if (!doc || !items.length) return;
    remember();
    doc.items.push(...items);
    for (const i of items) world.append(card(i));
    drawEmpty();
    select(items.map((i) => i.id));
    changed();
  }

  function addText(at, text = '') {
    if (!doc) return;
    const p = at || spot(240, 160);
    const item = { id: uid(), type: 'text', x: Math.round(p.x), y: Math.round(p.y), w: 240, h: 160, text };
    add([item]);
    if (!text) edit(item.id);
  }

  async function addNote(at) {
    const target = doc;
    const n = await pickNoteDialog([...notes().values()], null);
    if (!n || doc !== target) return;
    const p = at || spot(260, 190);
    add([{ id: uid(), type: 'note', note: n.id, x: Math.round(p.x), y: Math.round(p.y), w: 260, h: 190 }]);
  }

  async function addFiles(files, at) {
    const target = doc;
    if (!target) return;
    let dx = 0;
    const texts = files.filter(isTextFile);
    const how = texts.length ? await askTextFiles(texts) : null;
    if (doc !== target) return;
    for (const file of files) {
      if (file.size > MAX_FILE) { toast(L`«${file.name}» больше 200 МБ`); continue; }
      if (texts.includes(file)) {
        if (!how) continue;
        if (how === 'insert') {
          const text = decodeText(await file.arrayBuffer()).replace(/\r\n/g, '\n');
          if (doc !== target) return;
          const p = at ? { x: at.x + dx, y: at.y + dx } : spot(320, 240);
          add([{ id: uid(), type: 'text', x: Math.round(p.x), y: Math.round(p.y), w: 320, h: 240, text }]);
          dx += 28;
          continue;
        }
      }
      const ext = (file.name.includes('.') ? file.name.split('.').pop() : file.type.split('/')[1]) || 'bin';
      const src = `assets/${await upload(file, ext, target.id, true)}`;
      const item = { id: uid(), type: 'file', src, name: file.name || L('Файл'), size: file.size, w: 300, h: 84 };
      if (/^image\//.test(file.type)) {
        const img = new window.Image();
        img.src = src;
        await img.decode().catch(() => {});
        const k = Math.min(1, 360 / (img.naturalWidth || 360));
        Object.assign(item, { type: 'image', w: Math.round((img.naturalWidth || 360) * k), h: Math.round((img.naturalHeight || 240) * k) });
      } else if (/^video\//.test(file.type)) Object.assign(item, { type: 'video', w: 360, h: 240 });
      else if (/^audio\//.test(file.type)) Object.assign(item, { type: 'audio', w: 320, h: 92 });
      if (doc !== target) return;
      const p = at ? { x: at.x + dx, y: at.y + dx } : spot(item.w, item.h);
      Object.assign(item, { x: Math.round(p.x), y: Math.round(p.y) });
      add([item]);
      dx += 28;
    }
  }

  function removeSelected() {
    if (!selected.size) return;
    remember();
    doc.items = doc.items.filter((i) => !selected.has(i.id));
    selected = new Set();
    drawBoard();
    changed();
  }

  const duplicate = () => add(doc.items.filter((i) => selected.has(i.id)).map((i) => ({ ...i, id: uid(), x: i.x + 24, y: i.y + 24 })));

  function reorder(front) {
    remember();
    const picked = doc.items.filter((i) => selected.has(i.id));
    const rest = doc.items.filter((i) => !selected.has(i.id));
    doc.items = front ? [...rest, ...picked] : [...picked, ...rest];
    drawBoard();
    changed();
  }

  function undo() {
    if (!history.length) return;
    doc.items = JSON.parse(history.pop());
    drawBoard();
    changed();
  }

  function paint(color) {
    remember();
    for (const i of doc.items) if (selected.has(i.id) && i.type === 'text') i.color = color;
    drawBoard();
    changed();
  }

  function itemMenu(at) {
    const hasText = doc.items.some((i) => selected.has(i.id) && i.type === 'text');
    menu([
      hasText && { label: L('Цвет'), icon: 'highlight', sub: COLORS.map(([c, label]) => ({ label, glyph: h('span', { class: `dot-color c-${c || 'none'}` }), action: () => paint(c) })) },
      { label: L('Дублировать'), icon: 'copy', hint: 'Ctrl+D', action: duplicate },
      { label: L('На передний план'), icon: 'up', action: () => reorder(true) },
      { label: L('На задний план'), icon: 'down', action: () => reorder(false) },
      '-',
      { label: L('Убрать с холста'), icon: 'trash', danger: true, hint: 'Del', action: removeSelected },
    ], at);
  }

  board.addEventListener('pointerdown', (e) => { if (e.target === board || e.target === world) select([]); });
  board.addEventListener('dblclick', (e) => {
    if (!doc || !(e.target === board || e.target === world || empty.contains(e.target))) return;
    addText(pz.toWorld(e.clientX, e.clientY));
  });
  empty.setAttribute('data-pan', '');
  board.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!doc) return;
    const at = pz.toWorld(e.clientX, e.clientY);
    menu([
      { label: L('Добавить текст'), icon: 'sticky', action: () => addText(at) },
      attachItem(L('Добавить фото или файл'), pickFiles, (files) => addFiles(files, at)),
      { label: L('Добавить заметку'), icon: 'notes', action: () => addNote(at) },
      '-',
      { label: L('Показать всё'), icon: 'fit', action: fit },
    ], { x: e.clientX, y: e.clientY });
  });
  board.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  board.addEventListener('drop', (e) => {
    e.preventDefault();
    const at = pz.toWorld(e.clientX, e.clientY);
    const files = [...e.dataTransfer.files];
    if (files.length) addFiles(files, at).catch(fail);
    else if (e.dataTransfer.getData('text/plain')) addText(at, e.dataTransfer.getData('text/plain'));
  });

  const active = () => doc && stage.checkVisibility() && !stage.closest('[inert]') && !modalOpen();
  const typing = () => document.activeElement?.matches('input, textarea, [contenteditable="true"]') && !document.activeElement.readOnly;
  addEventListener('paste', (e) => {
    if (!active() || typing()) return;
    e.preventDefault();
    const files = [...e.clipboardData.files];
    const text = e.clipboardData.getData('text/plain');
    if (files.length) addFiles(files).catch(fail);
    else if (text.trim()) addText(null, text);
  });
  addEventListener('keydown', (e) => {
    if (!active() || typing() || document.querySelector('.pop:not(.closing)')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.key === 'Delete' || e.key === 'Backspace') removeSelected();
    else if (ctrl && e.code === 'KeyZ') undo();
    else if (ctrl && e.code === 'KeyD' && selected.size) duplicate();
    else if (ctrl && e.code === 'KeyA') select([...nodes.keys()]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  return {
    list: listPane,
    stage,
    flush,
    async show() {
      await refresh();
    },
  };
}
