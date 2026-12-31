// Приложение: боковая панель, список, редактор и действия.
import { keepBackup, refreshBackup } from './backup.js';
import { L, lang, locale, plural } from './i18n.js';
import { DOMParser as SchemaParser } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { assetName, checklistAction, createEditor, countChars, find, linkRange, onOwnLine, replace, serialize, setList, setStyle, shiftIndent } from './editor.js';
import { createCanvasView } from './canvas.js';
import { avatarNode, glyph, iconPicker, squareImage } from './icons.js';
import { createMindMap } from './mindmap.js';
import { appLocked, capture, lockApp, vaultScreen } from './security.js';
import { newsDialog, unseenNews } from './whatsnew.js';
import { attach, loadDisk } from './disk.js';
import { createPeek } from './peek.js';
import { addFootnote, createFootnotes } from './footnote.js';
import { createTextDrag } from './textdrag.js';
import { colorRow, INKS, MARKERS, textMenu } from './textmenu.js';
import { isHexColor } from './color.js';
import { accentOf, DEFAULT_ACCENT, isDarkTheme, paintTheme } from './theme.js';
import { openDrawing } from './draw.js';
import { exportMany, exportNote } from './export.js';
import { embed, fileToHtml, mediaKind, notesIn } from './import.js';
import { askTextFiles, isTextFile } from './textfile.js';
import {
  attachmentsDialog, linkDialog, newPasswordDialog, pickNoteDialog, settingsDialog, toolsDialog, smartFolderDialog, unlockDialog,
} from './panels.js';
import { api, closeMenu, confirmDialog, fail, formatSize, h, icon, iconButton, leave, menu, modal, modalOpen, os, popover, promptDialog, toast, upload } from './ui.js';

const DEFAULTS = {
  theme: 'system', accent: DEFAULT_ACCENT, fontSize: 16, newStyle: 'title', sortChecked: true, groupByDate: true,
  sortBy: 'modified', sidebar: true, quickNote: true, collapsed: {},
  uiScale: 100, tagIcons: {}, quickKey: 'control+alt+KeyN', captureBlur: false,
};
const SCALES = [75, 80, 90, 100, 110, 125, 150, 175];
const MAX_FILE = 200 * 1024 * 1024;
const IDLE_LOCK_MS = 5 * 60 * 1000;

const state = {
  folders: [],
  notes: new Map(),
  view: { type: 'all', id: null },
  tags: new Set(),
  query: '',
  results: null,
  filters: new Set(),
  current: null,
  selected: new Set(),
  listed: [],
};
const app = { settings: { ...DEFAULTS }, lock: {}, vault: {}, hello: {}, dataDir: '' };
// Что показано справа от боковой панели: заметки, карта или холсты.
let mode = 'notes';
let mapScope = null; // карта одной папки; null — всех
let mindMap = null;
let canvasView = null;
// Повторный запрос Windows Hello на экране блокировки.
let verifyHello = null;

let editor = null;
let dirty = false;
let saveTimer = 0;
let saving = Promise.resolve();
/** Вторая половина в режиме «две заметки рядом». Активная половина — это editor, state.current и ui.sheet,
    а здесь лежит состояние другой: { id, editor, sheet, dirty }. */
let side = null;
let startDone = false; // пока восстанавливается прошлое состояние, его не переписываем
const BIG_NOTE = 10 * 1024 * 1024;
/** Пока заметка открывается или закрывается, переходить между половинами нельзя. */
let holding = 0;
// Версия, с которой начинал редактор: по ней ядро замечает чужие изменения.
const bases = new Map();
let openSeq = 0;
let recording = null;
const ui = {};

// ================= настройки и тема =================

const darkQuery = matchMedia('(prefers-color-scheme: dark)');
let settingsTimer = 0;
let frozen = false; // идёт восстановление из копии

let shownDark = null;
let themeRun = 0;

const titleColors = () => {
  const css = getComputedStyle(document.documentElement);
  return { bg: css.getPropertyValue('--bg').trim(), fg: css.getPropertyValue('--text').trim() };
};
const paintTitle = (dark, { bg, fg }) => os('theme', { dark: dark ? 1 : 0, bg, fg }).catch(() => {});
const mixHex = (a, b, t) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
  .toString(16).padStart(2, '0')).join('')}`;

// Заголовок окна рисует Windows, поэтому ведём его цвет по кадрам вместе с содержимым.
function fadeTitle(from, to, dark, run, ms) {
  const began = performance.now();
  const step = (now) => {
    if (run !== themeRun) return;
    const t = Math.min(Math.max(now - began, 0) / ms, 1);
    const e = t * t * (3 - 2 * t);
    paintTitle(t < 0.5 ? !dark : dark, { bg: mixHex(from.bg, to.bg, e), fg: mixHex(from.fg, to.fg, e) });
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function applyTheme() {
  const root = document.documentElement;
  const dark = isDarkTheme(app.settings, darkQuery.matches);
  const run = ++themeRun;
  const smooth = shownDark !== null && shownDark !== dark && document.startViewTransition
    && document.visibilityState === 'visible' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  shownDark = dark;
  if (!smooth) {
    paintTheme(app.settings, darkQuery.matches);
    paintTitle(dark, titleColors());
    return;
  }
  // Окно меняется одним слоем: снимок «до» растворяется в «после», а поэлементные переходы на это время выключены.
  const from = titleColors();
  root.classList.add('theme-switch');
  const transition = document.startViewTransition(() => paintTheme(app.settings, darkQuery.matches));
  transition.ready.then(() => fadeTitle(from, titleColors(), dark, run, 420), () => paintTitle(dark, titleColors()));
  transition.finished.finally(() => {
    if (run === themeRun) root.classList.remove('theme-switch');
  });
}

app.setSettings = (patch) => {
  Object.assign(app.settings, patch);
  if ('theme' in patch || 'accent' in patch || 'fontSize' in patch) applyTheme();
  if ('quickNote' in patch) applyHotkey().catch(fail);
  if ('uiScale' in patch) applyZoom();
  if ('captureBlur' in patch) applyCapture();
  if ('groupByDate' in patch) renderList();
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(saveSettings, 300);
};

const applyZoom = () => os('zoom', { factor: app.settings.uiScale / 100 }).catch(() => {});
const applyCapture = () => os('capture', { enabled: app.settings.captureBlur ? 1 : 0 }).catch(() => {});
const applyHotkey = (key = app.settings.quickKey, enabled = app.settings.quickNote) => os('hotkey', { enabled: enabled ? 1 : 0, key });
app.applyHotkey = applyHotkey;

function saveSettings() {
  clearTimeout(settingsTimer);
  settingsTimer = 0;
  if (frozen) return Promise.resolve();
  return api('settings', app.settings).catch(fail);
}

// ================= данные =================

/** Папка по умолчанию называется на языке интерфейса, пока её не переименовали. */
function namedFolders(folders) {
  const main = folders.find((f) => f.id === 'notes');
  if (main?.name === 'Заметки') main.name = L('Заметки');
  return folders;
}

function load(snapshot) {
  state.folders = namedFolders(snapshot.folders);
  state.notes = new Map(snapshot.notes.map((n) => [n.id, n]));
  app.settings = { ...DEFAULTS, ...snapshot.settings, accent: accentOf(snapshot.settings), palette: 2 };
  app.lock = snapshot.lock;
  app.dataDir = snapshot.dataDir;
  app.version = snapshot.version;
  app.vault = snapshot.vault;
}

const folderById = (id) => state.folders.find((f) => f.id === id);
const liveNotes = () => [...state.notes.values()].filter((n) => !n.deleted);
// Коды цвета не теги, даже если старая заметка успела сохранить их тегами.
const allTags = () => [...new Set(liveNotes().flatMap((n) => n.tags))].filter((t) => !isHexColor(t)).sort(collator.compare);

const collator = new Intl.Collator('ru');
const inSmart = (f, n) => Boolean(f?.match_all ? f.tags.every((t) => n.tags.includes(t)) : f?.tags.some((t) => n.tags.includes(t)));

const FILTERS = {
  checklist: [L('С чек-листами'), (n) => n.items.some((i) => i.kind === 'checklist')],
  files: [L('С вложениями'), (n) => n.items.some((i) => ['file', 'image', 'audio', 'video'].includes(i.kind))],
  drawing: [L('С рисунками'), (n) => n.items.some((i) => i.kind === 'drawing')],
  tags: [L('С тегами'), (n) => n.tags.length > 0],
  locked: [L('Заблокированные'), (n) => n.locked],
};

function visibleNotes() {
  const { type, id } = state.view;
  let list = [...state.notes.values()].filter((n) => (type === 'trash' ? n.deleted : !n.deleted));
  const searching = state.results || state.filters.size;
  if (searching) {
    if (state.results) list = list.filter((n) => state.results.has(n.id));
    for (const f of state.filters) list = list.filter(FILTERS[f][1]);
  } else if (type === 'folder') list = list.filter((n) => n.folder === id);
  else if (type === 'smart') {
    const f = folderById(id);
    list = list.filter((n) => inSmart(f, n));
  } else if (type === 'tags') list = list.filter((n) => [...state.tags].every((t) => n.tags.includes(t)));
  const by = app.settings.sortBy;
  list.sort(by === 'title' ? (a, b) => collator.compare(a.title, b.title) : (a, b) => b[by] - a[by]);
  return list;
}

function viewTitle() {
  if (state.results || state.filters.size) return L('Результаты поиска');
  const { type, id } = state.view;
  if (type === 'all') return L('Все заметки');
  if (type === 'trash') return L('Корзина');
  if (type === 'tags') return [...state.tags].map((t) => `#${t}`).join(' ');
  return folderById(id)?.name || L('Заметки');
}

// ================= сохранение =================

async function hold(fn) {
  holding++;
  try {
    return await fn();
  } finally {
    holding--;
  }
}

const unsaved = () => dirty || Boolean(side?.dirty);

function markDirty(ed = editor) {
  if (side && ed && ed === side.editor) side.dirty = true;
  else dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 350);
}

function save(ed, id) {
  const payload = { id, ...serialize(ed) };
  saving = saving
    .then(() => {
      // Читаем здесь: предыдущее сохранение из очереди уже обновило версию.
      const base = bases.get(id);
      return api('note/save', { ...payload, base: base?.modified || 0, locked: Boolean(base?.locked) });
    })
    .then((meta) => {
      bases.set(id, meta);
      state.notes.set(id, meta);
      showSize(ed, meta.size);
      renderList();
      renderSidebar();
    })
    .catch((e) => {
      if (state.current === id) dirty = true;
      else if (side?.id === id) side.dirty = true;
      fail(e);
    });
}

function flush() {
  clearTimeout(saveTimer);
  if (frozen) return saving;
  if (side?.dirty && side.editor) {
    side.dirty = false;
    save(side.editor, side.id);
  }
  if (dirty && editor) {
    dirty = false;
    save(editor, state.current);
  }
  return saving;
}
app.flush = () => Promise.all([flush(), canvasView?.flush()]);

/** Перед восстановлением из копии: всё записывается, и дальше страница на диск не пишет. */
app.freeze = async () => {
  await stopRecording(true);
  await app.flush();
  if (settingsTimer) await saveSettings();
  if (unsaved()) throw new Error(L('Последние правки записать не удалось'));
  frozen = true;
};
app.thaw = () => {
  frozen = false;
  flush();
};

/** Новый язык: всё сохраняется, и страница загружается заново уже на нём. */
app.setLanguage = async (next) => {
  if (next === lang) return;
  await stopRecording(true);
  await app.flush();
  if (unsaved()) return;
  app.settings.lang = next;
  clearTimeout(settingsTimer);
  settingsTimer = 0;
  await api('settings', app.settings);
  await os('quick', { action: 'reset' }).catch(() => {});
  sessionStorage.setItem('blank-settings', '1');
  location.reload();
};

/** Картинки, вставленные вместе с текстом как data:, переносятся во вложения. */
async function adoptImages(ed = editor, id = state.current) {
  const found = [];
  ed.state.doc.descendants((node) => { if (node.type.name === 'image' && node.attrs.src?.startsWith('data:')) found.push(node.attrs.src); });
  for (const src of found) {
    if (adopting.has(src)) continue;
    adopting.add(src);
    try {
      const blob = await (await fetch(src)).blob();
      const name = await upload(blob, blob.type.split('/')[1]?.replace('+xml', '') || 'png', id);
      if (ed.isDestroyed) return;
      const tr = ed.state.tr;
      ed.state.doc.descendants((node, pos) => {
        if (node.type.name === 'image' && node.attrs.src === src) tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: `assets/${name}` });
      });
      ed.view.dispatch(tr);
    } catch {
      /* картинка останется внутри текста */
    } finally {
      adopting.delete(src);
    }
  }
}
const adopting = new Set();

// ================= открытие заметки =================

/** Сохраняет и закрывает открытую заметку. Пустую заметку удаляет. */
const leaveNote = () => hold(leaveActive);
async function leaveActive() {
  // Пока заметка сохраняется, ввод в неё закрыт: иначе набранное в этот момент потеряется.
  const wasEditable = editor?.isEditable;
  editor?.setEditable(false, false);
  try {
    await stopRecording(true);
    await flush();
    if (dirty) throw new Error(L('Изменения не сохранены, заметка остаётся открытой'));
  } catch (e) {
    editor?.setEditable(wasEditable, false);
    throw e;
  }
  const id = state.current;
  const note = state.notes.get(id);
  if (editor) {
    let empty = false;
    if (note && !note.locked && !note.deleted) {
      const s = serialize(editor);
      empty = !s.content.text && !s.content.items.length && !s.assets.length;
    }
    editor.destroy();
    editor = null;
    if (empty) {
      await api('note/delete', { ids: [id] });
      state.notes.delete(id);
      state.selected.delete(id);
    }
  }
  state.current = null;
}

const openNote = (id, options) => {
  // Эта заметка уже открыта в другой половине: переходим туда, а не открываем дважды.
  if (id && side?.id === id) {
    activatePane(side.sheet);
    return Promise.resolve();
  }
  return hold(() => openHere(id, options));
};
async function openHere(id, { focus = false } = {}) {
  if (state.current === id && (editor || !id)) {
    if (focus) editor?.commands.focus('end');
    return;
  }
  const seq = ++openSeq;
  await leaveNote();
  if (seq !== openSeq) return;
  state.current = id;
  closeFind();
  if (!id) { showPlaceholder(); renderList(); return; }
  const data = await api('note/get', { id });
  if (seq !== openSeq) return;
  if (data.needsPassword) showLockScreen(data.meta);
  else mountEditor(data, focus);
  renderList();
  renderSidebar();
  rememberOpen();
}

/** Сохраняет и закрывает редактор. false — сохранить не удалось, редактор остаётся открытым. */
const closeEditor = () => hold(closeActive);
async function closeActive() {
  if (!editor) return true;
  const wasEditable = editor.isEditable;
  editor.setEditable(false, false);
  await flush();
  if (dirty) {
    editor.setEditable(wasEditable, false);
    return false;
  }
  editor.destroy();
  editor = null;
  return true;
}

/** Перечитывает открытую заметку (после блокировки, восстановления, внешних изменений). */
async function reload() {
  const id = state.current;
  if (!(await closeEditor())) return;
  state.current = null;
  if (state.notes.has(id)) await openNote(id);
  else { showPlaceholder(); renderList(); }
}

const longDate = (ts) => new Date(ts).toLocaleString(locale, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function showCount(el, ed) {
  const { all, solid } = countChars(ed.state.doc);
  const num = (v) => v.toLocaleString(locale);
  el.textContent = L`${num(all)} ${plural(all, L('знак'), L('знака'), L('знаков'))}, ${num(solid)} без пробелов`;
}

function mountEditor(data, focus) {
  const { meta } = data;
  bases.set(meta.id, meta);
  const host = h('div', { class: 'editor-host' });
  const count = h('span', { class: 'note-count' });
  const size = h('span', { class: 'note-size', title: L('Вес заметки вместе с вложениями') });
  let ed = null;
  ui.sheet.replaceChildren(
    meta.deleted ? h('div', { class: 'banner' }, L('Заметка в корзине. Через 30 дней после удаления она сотрётся.'),
      h('button', { type: 'button', class: 'btn small', onclick: () => restore([meta.id]) }, L('Восстановить'))) : '',
    h('div', { class: 'note-date' }, h('span', {}, longDate(meta.created)), count, size),
    host,
  );
  const empty = app.settings.newStyle === 'title' ? '<h1></h1>' : '<p></p>';
  ed = createEditor({
    element: host,
    content: data.html || empty,
    settings: app.settings,
    onChange: () => {
      if (!ed) return;
      showCount(count, ed);
      markDirty(ed);
      keepPlace(meta.id, ed.state.selection.head);
      // Изменение могло прийти и в другую половину: например, догрузился предпросмотр ссылки.
      if (ed !== editor) return;
      adoptImages();
      updateToolbar();
    },
    onSelect: updateToolbar,
    onTag: showTag,
    onLink: followLink,
    onFiles: (files) => addFiles(files).catch(fail),
    onNoteLink: () => insertNoteLink().catch(fail),
    onDrawing: (node) => openImage(node).catch(fail),
    onUrl: (url) => insertLinkCard(url).catch(fail),
    onCardMenu: cardMenu,
    onContextMenu: (view, event) => editor?.view === view && textMenu(editor, event, textActions),
    noteCard: { get: cardData, onMenu: noteCardMenu },
    avatar: { get: () => shownAvatar(state.notes.get(meta.id)), onClick: (anchor) => avatarMenu(meta.id, anchor) },
  });
  editor = ed;
  showCount(count, ed);
  ed.sizeEl = size;
  showSize(ed, meta.size);
  if (meta.deleted) editor.setEditable(false);
  else if (focus) editor.commands.focus('end');
  ui.sheet.parentElement.scrollTop = 0;
  updateToolbar();
  const at = resume.get(meta.id);
  if (at != null) {
    resume.delete(meta.id);
    showPlace(ed, at);
  }
}

/** Вес показывается, только когда он заметен: из-за вложений. */
function showSize(ed, bytes) {
  if (bytes === undefined || !ed.sizeEl) return;
  ed.sizeEl.hidden = bytes <= BIG_NOTE;
  ed.sizeEl.textContent = bytes > BIG_NOTE ? formatSize(bytes) : '';
}

// ----- с чего начать после перезапуска -----

const PLACES = 200;
/** Что вернуть на место при запуске: id заметки → позиция последней правки. */
const resume = new Map();

/** Запоминает место правки заметки. */
function keepPlace(id, pos) {
  const places = { ...app.settings.places };
  delete places[id];
  places[id] = pos;
  for (const old of Object.keys(places).slice(0, -PLACES)) delete places[old];
  app.settings.places = places;
  // Во время набора настройки не переписываются на каждую букву.
  if (!settingsTimer) settingsTimer = setTimeout(saveSettings, 1500);
}

/** Какие заметки открыты и в какой половине курсор. */
function rememberOpen() {
  if (!ui.panes || !startDone) return;
  const sheets = [...ui.panes.querySelectorAll('.pane:not(.closing) .sheet')];
  const panes = sheets.map((sheet) => (sheet === ui.sheet ? state.current : side?.id) || null);
  const last = { panes, active: Math.max(0, sheets.indexOf(ui.sheet)) };
  if (JSON.stringify(last) !== JSON.stringify(app.settings.last)) app.setSettings({ last });
}

/** Открывает то, что было открыто перед выходом, там же, где остановились. */
async function restoreOpen() {
  const last = app.settings.last;
  const alive = (id) => Boolean(id && state.notes.get(id) && !state.notes.get(id).deleted);
  const panes = (last?.panes || []).map((id) => (alive(id) ? id : null));
  for (const id of panes) if (id && app.settings.places?.[id] != null) resume.set(id, app.settings.places[id]);
  const [first, second] = panes;
  await show({ type: 'all', id: null }, first);
  if (panes.length === 2 && second && second !== state.current) {
    const left = ui.sheet;
    await openSplit(second, { focus: false });
    if (last.active !== 1) activatePane(left);
  }
  startDone = true;
  if (state.current) scrollToNote(state.current);
}

/** Ставит курсор на место последней правки и показывает его посреди листа. */
function showPlace(ed, pos) {
  const { view } = ed;
  const scroller = view.dom.closest('.sheet').parentElement;
  const at = Math.min(pos, ed.state.doc.content.size);
  view.dispatch(ed.state.tr.setSelection(TextSelection.near(ed.state.doc.resolve(at))));
  if (ed.isEditable && ed === editor) view.focus();
  let touched = false;
  const place = () => {
    if (ed.isDestroyed || touched) return;
    const box = scroller.getBoundingClientRect();
    scroller.scrollTop += view.coordsAtPos(ed.state.selection.head).top - box.top - box.height * 0.45;
  };
  place();
  requestAnimationFrame(place);
  // Картинки выше места правки догружаются и сдвигают текст; если человек уже листает сам — не мешаем.
  for (const type of ['wheel', 'pointerdown', 'keydown']) scroller.addEventListener(type, () => { touched = true; }, { once: true, capture: true, passive: true });
  const loading = [...view.dom.querySelectorAll('img')].filter((img) => !img.complete).map((img) => img.decode().catch(() => {}));
  if (loading.length) Promise.race([Promise.all(loading), new Promise((done) => setTimeout(done, 2000))]).then(place);
}

function showPlaceholder() {
  ui.sheet.replaceChildren(h('div', { class: 'blank' },
    h('div', { class: 'blank-icon' }, icon('notes', 44)),
    h('p', {}, side?.id ? L('Выберите вторую заметку в списке') : liveNotes().length ? L('Выберите заметку') : L('Заметок пока нет')),
    h('button', { type: 'button', class: 'btn primary', onclick: () => newNote().catch(fail) }, icon('compose', 16), L('Новая заметка'))));
  updateToolbar();
}

function showLockScreen(meta, focus = true) {
  const input = h('input', { class: 'field', type: 'password', placeholder: L('Пароль'), autocomplete: 'off' });
  const form = h('form', {
    class: 'blank',
    onsubmit: async (e) => {
      e.preventDefault();
      try {
        await api('lock/unlock', { password: input.value });
        app.lock.unlocked = true;
        await reload();
        if (side?.id && !side.editor) await syncSide(true);
      } catch (err) {
        input.select();
        fail(err);
      }
    },
  },
  h('div', { class: 'blank-icon' }, icon('lock', 44)),
  h('h2', {}, meta.title || L('Заблокированная заметка')),
  h('p', {}, L('Эта заметка заблокирована')),
  input,
  h('button', { type: 'submit', class: 'btn primary' }, L('Разблокировать')));
  ui.sheet.replaceChildren(form);
  if (focus) input.focus();
  updateToolbar();
}

// ================= две заметки рядом =================

function swapPanes() {
  const held = { id: state.current, editor, sheet: ui.sheet, dirty };
  ({ id: state.current, editor, sheet: ui.sheet, dirty } = side);
  side = held;
}

function markPanes() {
  ui.panes.classList.toggle('split', Boolean(side));
  for (const pane of ui.panes.children) pane.classList.toggle('active', pane.contains(ui.sheet));
  ui.splitButton.setAttribute('aria-pressed', String(Boolean(side)));
  rememberOpen();
}

/** После перехода в другую половину или закрытия одной из них. */
function showActive() {
  state.selected = new Set(state.current ? [state.current] : []);
  markPanes();
  renderList();
  updateToolbar();
}

function activatePane(sheet) {
  if (!side || side.sheet !== sheet || holding) return;
  flush();
  closeFind();
  swapPanes();
  showActive();
}

function caretFromMargin({ clientX, clientY, shiftKey }) {
  const { view } = editor;
  const box = view.dom.getBoundingClientRect();
  const last = view.dom.lastElementChild?.getBoundingClientRect() || box;
  if (clientY > last.bottom && !shiftKey) {
    editor.commands.focus('end');
    return;
  }
  // Ближайшее место в тексте на высоте щелчка. Лист при этом никуда не прокручивается.
  const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
  const hit = view.posAtCoords({ left: clamp(clientX, box.left + 1, box.right - 1), top: clamp(clientY, box.top + 1, last.bottom - 1) });
  if (hit) {
    const to = view.state.doc.resolve(hit.pos);
    const { selection } = view.state;
    view.dispatch(view.state.tr.setSelection(shiftKey ? TextSelection.between(selection.$anchor, to) : TextSelection.near(to)));
  }
  view.focus();
}

function makePane(sheet) {
  const scroll = h('div', { class: 'sheet-scroll' }, sheet);
  // Щелчок по пустому месту листа: под текстом — курсор в конец, на полях — в ту же строку.
  scroll.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !editor?.isEditable) return;
    if (e.target !== sheet && e.target !== scroll && !e.target.classList.contains('editor-host')) return;
    // Полоса прокрутки — не пустое место.
    if (e.target === scroll && (e.offsetX >= scroll.clientWidth || e.offsetY >= scroll.clientHeight)) return;
    e.preventDefault();
    caretFromMargin(e);
  });
  const pane = h('div', { class: 'pane' }, scroll,
    iconButton('x', L('Закрыть эту половину'), () => closePane(sheet).catch(fail), 'small pane-close'));
  const here = () => activatePane(sheet);
  for (const type of ['pointerdown', 'focusin', 'dragenter', 'drop']) pane.addEventListener(type, here, true);
  return pane;
}

const SLIDE_MS = 260;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let folding = null; // половина, которая сейчас уезжает

/** Вторая половина выезжает и уезжает так же плавно, как боковая панель. */
function slide(pane, open) {
  if (calm.matches) return Promise.resolve();
  // Пока половина движется, ширина текста в ней не меняется: строки не перескакивают.
  if (getComputedStyle(ui.panes).flexDirection === 'row') {
    pane.style.setProperty('--slide', `${open ? (ui.panes.clientWidth - 14) / 2 : pane.offsetWidth}px`);
  }
  // Начальное положение ставится без перехода: стили новой половины уже могли посчитаться.
  pane.style.transition = 'none';
  pane.classList.add('sliding');
  pane.classList.toggle('folded', open);
  pane.getBoundingClientRect();
  pane.style.transition = '';
  pane.classList.toggle('folded', !open);
  return new Promise((resolve) => setTimeout(() => {
    if (open) {
      pane.classList.remove('sliding');
      pane.style.removeProperty('--slide');
    }
    resolve();
  }, SLIDE_MS + 20));
}

/** Открывает заметку (или пустое место под неё) в другой половине. */
async function openSplit(id = null, { focus = true } = {}) {
  if (mode !== 'notes') await setMode('notes');
  await folding;
  if (!side) {
    const sheet = h('article', { class: 'sheet' });
    const pane = makePane(sheet);
    ui.panes.append(pane);
    side = { id: null, editor: null, sheet, dirty: false };
    activatePane(sheet);
    slide(pane, true);
  } else activatePane(side.sheet);
  if (id) await openNote(id, { focus });
  else if (!state.current) showPlaceholder();
  markPanes();
}

async function closePane(sheet) {
  if (!side || folding) return;
  const pane = sheet.closest('.pane');
  folding = slide(pane, false);
  await folding;
  folding = null;
  if (!side || !pane.isConnected) return;
  if (side.sheet === sheet) activatePane(sheet);
  if (ui.sheet !== sheet) return;
  await leaveNote();
  closeFind();
  swapPanes();
  side = null;
  pane.remove();
  if (!state.current) showPlaceholder();
  showActive();
}

/** Кнопка в панели: пустую половину убираем первой, открытая заметка остаётся. */
const toggleSplit = () => {
  if (!side) return openSplit();
  return closePane(!state.current && side.id ? ui.sheet : side.sheet);
};

/** Неактивная половина перечитывается, если её заметку изменили мимо неё: переместили, удалили, заблокировали. */
async function syncSide(force = false) {
  const at = side;
  if (!at?.id || at.dirty) return;
  const meta = state.notes.get(at.id);
  if (!force && meta && JSON.stringify(meta) === JSON.stringify(bases.get(at.id))) return;
  await saving;
  const data = meta ? await api('note/get', { id: at.id }) : null;
  if (side !== at || at.dirty) return;
  swapPanes();
  try {
    editor?.destroy();
    editor = null;
    if (!data) {
      state.current = null;
      showPlaceholder();
    } else if (data.needsPassword) showLockScreen(data.meta, false);
    else mountEditor(data, false);
  } finally {
    swapPanes();
  }
  markPanes();
  updateToolbar();
}

// ================= аватарки и ссылки на заметки =================

/** Картинка заблокированной заметки без пароля не читается, поэтому не показывается. */
function shownAvatar(n) {
  if (!n?.avatar || (n.avatar.startsWith('a:') && n.locked && !app.lock.unlocked)) return '';
  return n.avatar;
}

function avatarMenu(id, anchor) {
  const note = state.notes.get(id);
  if (!note) return;
  const set = async (avatar) => {
    await flush();
    state.notes.set(id, await api('note/avatar', { id, avatar }));
    if (state.current === id && editor) editor.view.dispatch(editor.state.tr.setMeta('avatar', true));
    renderList();
  };
  iconPicker(anchor, {
    value: note.avatar,
    onPick: set,
    extra: [{
      label: L('Фото…'),
      action: async () => {
        const [file] = await pickFiles('image/*');
        if (file) await set(`a:${await upload(await squareImage(file), 'webp', id)}`);
      },
    }],
  });
}

function cardData(id) {
  const n = state.notes.get(id);
  if (!n || n.deleted) return null;
  const thumb = !n.locked && n.items.find((i) => (i.kind === 'image' || i.kind === 'drawing') && assetName(i.src));
  return {
    title: n.title || L('Новая заметка'), snippet: n.snippet, locked: n.locked,
    avatar: n.title ? shownAvatar(n) : '', thumb: thumb?.src || '', folder: folderById(n.folder)?.name || '',
  };
}

/** Заменяет абзац (from–to) карточкой и оставляет после неё одну пустую строку для текста. */
function putCard(ed, from, to, card) {
  const next = ed.state.doc.nodeAt(to);
  ed.chain().focus()
    .insertContentAt({ from, to }, next?.type.name === 'paragraph' && !next.content.size ? [card] : [card, { type: 'paragraph' }])
    .setTextSelection(from + 2)
    .run();
}

function linkToCard(href, range) {
  const ed = editor;
  const $from = ed.state.doc.resolve(range.from);
  const text = ed.state.doc.textBetween(range.from, range.to);
  const alone = $from.depth === 1 && $from.parent.type.name === 'paragraph' && $from.parent.textContent.trim() === text.trim();
  if (!href.startsWith('note://')) {
    const at = $from.after(1);
    return insertLinkCard(href, alone ? { from: $from.before(1), to: at } : { from: at, to: at });
  }
  const id = href.slice(7).replace(/\/$/, '');
  const card = { type: 'noteCard', attrs: { id, title: state.notes.get(id)?.title || text } };
  if (alone) putCard(ed, $from.before(1), $from.after(1), card);
  else ed.chain().focus().insertContentAt(range, card).run();
  return undefined;
}

/** Правый щелчок по ссылке в тексте. */
function linkMenu(href, pos, anchor) {
  const ed = editor;
  if (!ed) return;
  const note = href.startsWith('note://');
  const range = () => (ed === editor && !ed.isDestroyed ? linkRange(ed.state.doc, pos, href) : null);
  const edit = ed.isEditable;
  menu([
    { label: note ? L('Открыть заметку') : L('Открыть ссылку'), icon: 'external', action: () => followLink(href) },
    !note && { label: L('Копировать адрес'), icon: 'copy', action: async () => { await navigator.clipboard.writeText(href); toast(L('Скопировано')); } },
    edit && '-',
    edit && { label: L('Показывать текстом'), icon: 'type', checked: true },
    edit && { label: L('Показывать карточкой'), icon: note ? 'notes' : 'image', action: () => { const r = range(); return r ? linkToCard(href, r) : undefined; } },
    edit && '-',
    edit && { label: L('Сноска…'), icon: 'footnote', action: () => { const r = range(); if (r) { ed.commands.setTextSelection(r); return addFootnote(ed); } return undefined; } },
    edit && { label: L('Убрать ссылку'), icon: 'x', action: () => { const r = range(); if (r) ed.chain().focus().setTextSelection(r).unsetLink().run(); } },
  ], anchor);
}

function noteCardMenu(pos, node, anchor) {
  const ed = editor;
  const { id } = node.attrs;
  const same = () => ed === editor && ed.state.doc.nodeAt(pos)?.type.name === 'noteCard';
  const range = () => ({ from: pos, to: pos + ed.state.doc.nodeAt(pos).nodeSize });
  const edit = ed?.isEditable;
  menu([
    { label: L('Открыть заметку'), icon: 'external', action: () => followLink(`note://${id}`) },
    edit && '-',
    edit && { label: L('Показывать текстом'), icon: 'type', action: () => {
      if (!same()) return;
      const href = `note://${id}`;
      const text = state.notes.get(id)?.title || node.attrs.title || L('Заметка');
      ed.chain().focus().insertContentAt(range(), { type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] }] }).run();
    } },
    edit && { label: L('Показывать карточкой'), icon: 'notes', checked: true },
    edit && '-',
    edit && { label: L('Удалить'), icon: 'trash', danger: true, action: () => { if (same()) ed.chain().focus().deleteRange(range()).run(); } },
  ], anchor);
}

// ================= перетаскивание фрагмента =================

const paneAt = (sheet) => (sheet === ui.sheet ? { editor, id: state.current, sheet } : side && { editor: side.editor, id: side.id, sheet });
const paneWith = (id) => (state.current === id ? paneAt(ui.sheet) : side?.id === id ? paneAt(side.sheet) : null);

/** Заметка под задержавшимся курсором открывается в той половине, откуда фрагмент не тащат. */
async function openForDrop(id, source) {
  await folding;
  // Без постановки курсора: заметка открывается с начала, а не с конца.
  if (!side) { await openSplit(id, { focus: false }); return; }
  if (paneWith(id)) { activatePane(paneWith(id).sheet); return; }
  if (editor === source) activatePane(side.sheet);
  if (editor !== source) await openNote(id);
}

/** Папка под курсором: в списке появляются её заметки, открытое не меняется. */
function showForDrop(view) {
  if (view.type === 'folder') delete app.settings.collapsed[view.id];
  state.view = view;
  if (view.type !== 'tags') state.tags.clear();
  state.selected = new Set(state.current ? [state.current] : []);
  ui.list.scrollTop = 0;
  renderSidebar();
  renderList();
}

/** Что было на экране: вернуть, если фрагмент никуда не положили. */
function dragSnapshot(source) {
  const view = state.view;
  const tags = new Set(state.tags);
  const split = Boolean(side);
  const other = !side ? null : editor === source ? side.id : state.current;
  return async () => {
    state.view = view;
    state.tags = tags;
    await folding;
    if (!split && side) await closePane(editor === source ? side.sheet : ui.sheet);
    else if (split && side && editor !== source) {
      if (state.current !== other) await openNote(other);
      activatePane(side.sheet);
    }
    renderSidebar();
    renderList();
  };
}

function dropDone(target, { copy, own }) {
  if (own) return;
  activatePane(target.sheet);
  flush();
  state.selected = new Set([target.id]);
  renderList();
  const title = state.notes.get(target.id)?.title || L('Заметка');
  toast(copy ? L`Скопировано в «${title}»` : L`Перенесено в «${title}»`);
}

// ================= разделы: заметки, карта, холсты =================

function renderMap() {
  let folders = state.folders.filter((f) => !f.tags);
  let notes = liveNotes();
  const root = mapScope && folders.find((f) => f.id === mapScope);
  if (!root) mapScope = null;
  else {
    const inside = new Set();
    const walk = (id) => { inside.add(id); childFolders(id).forEach((f) => walk(f.id)); };
    walk(root.id);
    folders = folders.filter((f) => f !== root && inside.has(f.id));
    notes = notes.filter((n) => inside.has(n.folder));
  }
  mindMap.render({ folders, notes: notes.map((n) => ({ ...n, avatar: shownAvatar(n) })), children: childFolders, root: root || null, current: state.current });
}

/** Папка для «Карты этой папки»: открытой заметки, а без неё — выбранная в боковой панели. */
function folderForMap() {
  const note = state.notes.get(state.current);
  if (note && !note.deleted) return folderById(note.folder)?.id || null;
  return state.view.type === 'folder' ? state.view.id : null;
}

async function showFolderMap() {
  const folder = folderForMap();
  if (!folder) return;
  mapScope = folder;
  await setMode('map');
}

/** Кнопка карты в боковой панели всегда показывает все папки. */
function toggleMap() {
  if (mode === 'map' && mapScope) { mapScope = null; return renderMap(); }
  mapScope = null;
  return toggleMode('map');
}

async function setMode(next) {
  if (mode !== next) {
    await flush();
    await canvasView.flush();
    closeMenu();
    mode = next;
    ui.app.dataset.mode = next;
    for (const [key, button] of [['canvas', ui.canvasButton], ['map', ui.mapButton]]) {
      button.classList.toggle('on', key === next);
      button.setAttribute('aria-pressed', String(key === next));
    }
    renderSidebar();
  }
  if (next === 'canvas') await canvasView.show();
  else if (next === 'map') renderMap();
  else renderList();
}

const toggleMode = (next) => setMode(mode === next ? 'notes' : next);

const toggleSidebar = () => { app.setSettings({ sidebar: !app.settings.sidebar }); layout(); };

// ================= действия с заметками =================

let creating = false;

async function newNote() {
  if (creating) return;
  creating = true;
  try {
    await createNote();
  } finally {
    creating = false;
  }
}

async function createNote() {
  if (mode !== 'notes') await setMode('notes');
  const { type, id } = state.view;
  const tags = type === 'smart' ? folderById(id)?.tags || [] : type === 'tags' ? [...state.tags] : [];
  const request = { folder: type === 'folder' ? id : 'notes' };
  if (tags.length) {
    const line = tags.map((t) => `#${t}`).join(' ');
    Object.assign(request, {
      title: '',
      content: { html: `${app.settings.newStyle === 'title' ? '<h1></h1>' : '<p></p>'}<p>${line}</p>`, text: line, tags },
    });
  }
  await leaveNote();
  if (type === 'trash') state.view = { type: 'all', id: null };
  clearSearch();
  const meta = await api('note/create', request);
  state.notes.set(meta.id, meta);
  state.selected = new Set([meta.id]);
  renderSidebar();
  await openNote(meta.id);
  scrollToNote(meta.id);
  if (tags.length) editor?.commands.focus('start');
  else editor?.commands.focus('end');
  layout();
}

async function deleteNotes(ids) {
  if (!ids.length) return;
  const inTrash = ids.every((i) => state.notes.get(i)?.deleted);
  if (inTrash && !(await confirmDialog(L('Удалить навсегда?'), L`Заметок: ${ids.length}. Отменить это нельзя.`))) return;
  const list = visibleNotes();
  const at = list.findIndex((n) => ids.includes(n.id));
  if (side && ids.includes(side.id)) await closePane(side.sheet);
  if (ids.includes(state.current)) await leaveNote();
  await api(inTrash ? 'note/delete' : 'note/trash', { ids: ids.filter((i) => state.notes.has(i)) });
  await resync();
  state.selected.clear();
  const rest = visibleNotes().filter((n) => n.id !== side?.id);
  const next = state.current || rest[Math.min(Math.max(at, 0), rest.length - 1)]?.id || null;
  if (next) state.selected.add(next);
  if (!state.current) await openNote(next);
  if (!state.current) showPlaceholder();
  renderAll();
}

async function resync() {
  const snapshot = await api('bootstrap');
  state.folders = namedFolders(snapshot.folders);
  state.notes = new Map(snapshot.notes.map((n) => [n.id, n]));
  app.lock = snapshot.lock;
  app.vault = snapshot.vault;
  await syncSide();
}

async function changeNotes(route, body) {
  await flush();
  await api(route, body);
  await resync();
  renderAll();
}

const restore = async (ids) => {
  await changeNotes('note/restore', { ids });
  if (ids.includes(state.current)) await reload();
};
const pin = (ids, pinned) => changeNotes('note/meta', { ids, pinned });
async function move(ids, folder) {
  await changeNotes('note/meta', { ids, folder });
  toast(L`Перемещено в «${folderById(folder).name}»`);
  if (ids.includes(state.current)) await reload();
}

async function duplicate(id) {
  await flush();
  const meta = await api('note/duplicate', { id });
  state.notes.set(meta.id, meta);
  state.selected = new Set([meta.id]);
  renderSidebar();
  await openNote(meta.id);
}

async function ensureUnlocked() {
  if (!app.lock.hasPassword) return newPasswordDialog(app);
  return app.lock.unlocked || unlockDialog(app);
}

async function toggleLock(id) {
  if (side?.id === id) activatePane(side.sheet);
  const note = state.notes.get(id);
  if (!note || !(await ensureUnlocked())) return;
  const current = state.current === id;
  if (current) {
    await stopRecording(true);
    if (!(await closeEditor())) return;
    state.current = null;
  } else await flush();
  let meta;
  try {
    meta = await api(note.locked ? 'lock/remove' : 'lock/note', { id });
    state.notes.set(id, meta);
    if (meta.locked) refreshBackup();
  } finally {
    if (current) await openNote(id);
  }
  renderAll();
  toast(meta.locked ? L('Заметка заблокирована паролем') : L('Блокировка снята'));
}

async function relockAll() {
  if (!app.lock.unlocked) return;
  const here = state.notes.get(state.current)?.locked;
  const there = side && state.notes.get(side.id)?.locked;
  if (here || there) {
    await stopRecording(true);
    await flush();
    if (unsaved()) return;
    closeMenu();
    document.querySelectorAll('.backdrop').forEach((b) => b.remove());
  }
  await api('lock/relock');
  app.lock.unlocked = false;
  if (there) await syncSide(true);
  if (here) await reload();
  renderList();
}

function folderTargets(action, { skip = new Set(), root = false } = {}) {
  const items = root ? [{ label: L('Верхний уровень'), icon: 'up', action: () => action(null) }] : [];
  const walk = (parent, depth) => {
    for (const f of childFolders(parent)) {
      if (skip.has(f.id)) continue;
      items.push({ label: f.name, icon: 'folder', glyph: glyph(f.icon, 15), depth, action: () => action(f.id) });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return items;
}

// ================= выгрузка пачкой =================

const exportItem = (run) => ({
  label: L('Экспортировать'),
  icon: 'upload',
  sub: [
    { label: L('Веб-страницы (HTML)'), icon: 'upload', action: () => run('html') },
    { label: 'Markdown (.md)', icon: 'upload', action: () => run('md') },
    { label: L('Простой текст (.txt)'), icon: 'upload', action: () => run('txt') },
    { label: 'Word (.docx)', icon: 'docx', action: () => run('docx') },
  ],
});

/** Редактор вне страницы: им сохранённый HTML разбирается так же, как в открытой заметке. */
const offscreen = (content = '') => createEditor({
  element: h('div'), content, settings: app.settings,
  onChange() {}, onSelect() {}, onTag() {}, onLink() {}, onFiles() {}, onNoteLink() {}, onDrawing() {},
});

async function exportOne(format, note) {
  await flush();
  const temp = offscreen((await api('note/get', { id: note.id })).html);
  try {
    if ((await exportNote(format, temp, note.title)).saved) toast(L('Сохранено'));
  } finally {
    temp.destroy();
  }
}

/** entries: [{ note, dir }]. Заметки под паролем в открытом виде не выгружаются. */
async function exportBatch(format, root, entries) {
  await flush();
  const open = entries.filter(({ note }) => !note.locked);
  const skipped = entries.length - open.length;
  if (!open.length) {
    toast(skipped ? L`Пропущено под паролем: ${skipped}` : L('Нет заметок для экспорта'));
    return;
  }
  const temp = offscreen();
  try {
    const parser = SchemaParser.fromSchema(temp.schema);
    const result = await exportMany(format, root, open, async (note) => {
      const { html } = await api('note/get', { id: note.id });
      if (format === 'html') return html || '<p></p>';
      return parser.parse(new window.DOMParser().parseFromString(html || '<p></p>', 'text/html').body).toJSON();
    });
    if (!result.saved) return;
    toast([
      L`Выгружено заметок: ${result.count}`,
      skipped && L`Пропущено под паролем: ${skipped}`,
      result.missing && L`Не найдено вложений: ${result.missing}`,
    ].filter(Boolean).join('. '));
  } finally {
    temp.destroy();
  }
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Названия папок от root (не включая его) до id. */
function folderChain(id, root = null) {
  const chain = [];
  for (let f = folderById(id), n = 0; f && f.id !== root && n < 32; f = folderById(f.parent), n++) chain.unshift(f.name);
  return chain;
}

const exportSelected = (format, notes) => exportBatch(format, `Blank ${today()}`, notes.map((note) => ({ note, dir: [] })));
const exportAll = (format) => exportBatch(format, `Blank ${today()}`, liveNotes().map((note) => ({ note, dir: folderChain(note.folder) })));
const exportSmart = (format, f) => exportBatch(format, f.name, liveNotes().filter((n) => inSmart(f, n)).map((note) => ({ note, dir: [] })));

function exportFolder(format, f) {
  const inside = (id, n = 0) => id === f.id || (n < 32 && Boolean(folderById(id)?.parent) && inside(folderById(id).parent, n + 1));
  return exportBatch(format, f.name, liveNotes().filter((n) => inside(n.folder)).map((note) => ({ note, dir: folderChain(note.folder, f.id) })));
}

app.exportAll = exportAll;

function noteMenu(ids, at) {
  const notes = ids.map((i) => state.notes.get(i)).filter(Boolean);
  if (!notes.length) return;
  const one = notes.length === 1 ? notes[0] : null;
  if (notes[0].deleted) {
    menu([
      { label: L('Восстановить'), icon: 'restore', action: () => restore(ids) },
      { label: L('Удалить навсегда'), icon: 'trash', danger: true, action: () => deleteNotes(ids) },
    ], at);
    return;
  }
  const allPinned = notes.every((n) => n.pinned);
  menu([
    one && one.id !== state.current && one.id !== side?.id && { label: L('Открыть рядом'), icon: 'columns', action: () => openSplit(one.id) },
    { label: allPinned ? L('Открепить') : L('Закрепить'), icon: allPinned ? 'unpin' : 'pin', action: () => pin(ids, !allPinned) },
    one && { label: one.locked ? L('Снять блокировку') : L('Заблокировать'), icon: one.locked ? 'unlock' : 'lock', action: () => toggleLock(one.id) },
    one && !one.locked && { label: L('Дублировать'), icon: 'copy', action: () => duplicate(one.id) },
    { label: L('Переместить в'), icon: 'move', sub: folderTargets((f) => move(ids, f)) },
    !one?.locked && exportItem((format) => (one ? exportOne(format, one) : exportSelected(format, notes))),
    '-',
    { label: ids.length > 1 ? L`Удалить (${ids.length})` : L('Удалить'), icon: 'trash', danger: true, action: () => deleteNotes(ids) },
  ], at);
}

// ================= папки =================

/** Сначала расставленные вручную, затем остальные: «Заметки», дальше по алфавиту. */
const byOrder = (a, b) => (a.order ?? 1e9) - (b.order ?? 1e9)
  || (a.id === 'notes' ? -1 : b.id === 'notes' ? 1 : a.name.localeCompare(b.name, 'ru'));

const smartFolders = () => state.folders.filter((f) => f.tags).sort(byOrder);

const childFolders = (parent) => state.folders
  .filter((f) => !f.tags && (f.parent || null) === parent)
  .sort(byOrder);

async function refreshFolders() {
  await resync();
  renderAll();
}

async function newFolder(parent = null) {
  const name = await promptDialog(parent ? L('Новая подпапка') : L('Новая папка'), '', L('Название'));
  if (!name) return;
  const f = await api('folder/create', { name, parent });
  if (parent) delete app.settings.collapsed[parent];
  await refreshFolders();
  await show({ type: 'folder', id: f.id });
}

async function newSmartFolder() {
  const result = await smartFolderDialog(allTags());
  if (!result) return;
  const f = await api('folder/create', result);
  await refreshFolders();
  await show({ type: 'smart', id: f.id });
}

function folderMenu(f, at) {
  const rename = { label: L('Переименовать'), icon: 'pencil', action: async () => {
    const name = await promptDialog(L('Название папки'), f.name);
    if (name) { await api('folder/update', { id: f.id, name }); await refreshFolders(); }
  } };
  const remove = f.id !== 'notes' && { label: L('Удалить папку'), icon: 'trash', danger: true, action: async () => {
    const text = f.tags ? L('Заметки останутся на своих местах.') : L('Заметки из этой папки и её подпапок переместятся в «Корзину».');
    if (!(await confirmDialog(L`Удалить «${f.name}»?`, text))) return;
    await leaveNote();
    await api('folder/delete', { id: f.id });
    state.view = { type: 'all', id: null };
    await refreshFolders();
    showPlaceholder();
  } };
  if (f.tags) {
    menu([rename, { label: L('Изменить теги'), icon: 'hash', action: async () => {
      const result = await smartFolderDialog(allTags(), f);
      if (result) { await api('folder/update', { id: f.id, ...result }); await refreshFolders(); }
    } }, exportItem((format) => exportSmart(format, f)), '-', remove], at);
    return;
  }
  const skip = new Set([f.id]);
  menu([
    { label: L('Новая подпапка'), icon: 'folderPlus', action: () => newFolder(f.id) },
    rename,
    f.id !== 'notes' && { label: L('Переместить в'), icon: 'move', sub: folderTargets(async (parent) => { await api('folder/update', { id: f.id, parent }); await refreshFolders(); }, { skip, root: true }) },
    exportItem((format) => exportFolder(format, f)),
    remove && '-',
    remove,
  ], at);
}

function folderIconPicker(f, anchor) {
  iconPicker(anchor, {
    value: f.icon || '',
    plain: true,
    onPick: async (icon_) => {
      f.icon = icon_ || null;
      await api('folder/update', { id: f.id, icon: icon_ || null });
      await refreshFolders();
    },
  });
}

function tagIconPicker(tag, anchor) {
  iconPicker(anchor, {
    icons: false,
    value: app.settings.tagIcons[tag] || '',
    onPick: (v) => {
      const tagIcons = { ...app.settings.tagIcons };
      if (v) tagIcons[tag] = v;
      else delete tagIcons[tag];
      app.setSettings({ tagIcons });
      renderSidebar();
    },
  });
}

// ================= отрисовка =================

async function show(view, open) {
  if (mode !== 'notes') await setMode('notes');
  state.view = view;
  if (view.type !== 'tags') state.tags.clear();
  clearSearch();
  state.selected.clear();
  const first = open || visibleNotes()[0]?.id || null;
  ui.list.scrollTop = 0;
  if (first) state.selected.add(first);
  await openNote(first);
  if (!first) showPlaceholder();
  renderAll();
}

function showTag(tag) {
  state.tags = new Set([tag]);
  show({ type: 'tags', id: null }).catch(fail);
}

function dropTarget(el, types, onDrop) {
  el.addEventListener('dragover', (e) => {
    if (!types.some((t) => e.dataTransfer.types.includes(t))) return;
    e.preventDefault();
    el.classList.add('drop');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop'));
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop');
    const type = types.find((t) => e.dataTransfer.types.includes(t));
    if (!type) return;
    e.preventDefault();
    Promise.resolve(onDrop(type, e.dataTransfer.getData(type))).catch(fail);
  });
}

// ---------- порядок папок перетаскиванием ----------

const clearDrop = () => ui.folders.querySelectorAll('.drop, .drop-before, .drop-after, .drop-first')
  .forEach((el) => el.classList.remove('drop', 'drop-before', 'drop-after', 'drop-first'));

const unfolded = (f) => !f.tags && !app.settings.collapsed[f.id] && childFolders(f.id).some((c) => c !== ui.dragged);

/** Куда лягет папка: 'before' и 'after' — рядом, 'first' — первой внутрь, 'into' — внутрь; null — нельзя. */
function dropZone(e, el, target) {
  const dragged = ui.dragged;
  if (!dragged || dragged.id === target.id || Boolean(dragged.tags) !== Boolean(target.tags)) return null;
  for (let f = target; f; f = folderById(f.parent)) if (f.id === dragged.id) return null; // внутрь себя нельзя
  const box = el.getBoundingClientRect();
  const y = (e.clientY - box.top) / box.height;
  const rootOnly = dragged.id === 'notes'; // «Заметки» всегда остаются на верхнем уровне
  if (rootOnly && target.parent) return null;
  if (!rootOnly && !target.tags && y > 0.28 && y < 0.72) return 'into';
  if (y < 0.5) return 'before';
  return !rootOnly && unfolded(target) ? 'first' : 'after';
}

function folderDrop(el, target) {
  const type = 'application/x-folder';
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes(type)) return;
    const zone = dropZone(e, el, target);
    clearDrop();
    if (!zone) return;
    e.preventDefault();
    el.classList.add(zone === 'into' ? 'drop' : `drop-${zone}`);
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop-before', 'drop-after', 'drop-first'); });
  el.addEventListener('drop', (e) => {
    if (!e.dataTransfer.types.includes(type)) return;
    e.preventDefault();
    const zone = dropZone(e, el, target);
    const dragged = ui.dragged;
    clearDrop();
    ui.dragged = null;
    if (zone) arrangeFolder(dragged, target, zone).catch(fail);
  });
}

async function arrangeFolder(dragged, target, zone) {
  const inside = zone === 'into' || zone === 'first';
  const parent = dragged.tags ? null : inside ? target.id : target.parent || null;
  const list = (dragged.tags ? smartFolders() : childFolders(parent)).filter((f) => f.id !== dragged.id);
  if (zone === 'into') list.push(dragged);
  else if (zone === 'first') list.unshift(dragged);
  else list.splice(list.findIndex((f) => f.id === target.id) + (zone === 'after' ? 1 : 0), 0, dragged);
  if (inside && app.settings.collapsed[target.id]) {
    delete app.settings.collapsed[target.id];
    app.setSettings({});
  }
  const before = rowTops();
  await api('folder/arrange', { id: dragged.id, parent, ids: list.map((f) => f.id) });
  await refreshFolders();
  slideRows(before);
}

const rowTops = () => new Map([...ui.folders.querySelectorAll('[data-folder]')].map((el) => [el.dataset.folder, el.getBoundingClientRect().top]));

/** Строки плавно переезжают на новые места. */
function slideRows(before) {
  if (calm.matches) return;
  for (const el of ui.folders.querySelectorAll('[data-folder]')) {
    const from = before.get(el.dataset.folder);
    const shift = from === undefined ? 0 : from - el.getBoundingClientRect().top;
    if (shift) el.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
  }
}

function sideRow({ view, label, iconName, count, depth = 0, folder, toggle }) {
  const active = mode === 'notes' && state.view.type === view.type && (state.view.id || null) === (view.id || null);
  const picture = glyph(folder?.icon, 15) || icon(iconName, 15);
  // Щелчок по значку папки выбирает значок, по остальной строке — открывает папку.
  const mark = folder
    ? h('button', {
      type: 'button', class: 'fi', title: L('Выбрать значок'), 'aria-label': L`Значок папки «${label}»`,
      onclick: (e) => { e.stopPropagation(); folderIconPicker(folder, e.currentTarget); },
      onkeydown: (e) => e.stopPropagation(),
    }, picture)
    : h('span', { class: 'fi flat' }, picture);
  const el = h('div', {
    class: `side-row${active ? ' on' : ''}`,
    'data-view': view.type === 'trash' ? null : JSON.stringify(view),
    style: `padding-left:${8 + depth * 14}px; --indent:${8 + depth * 14}px`,
    role: 'button',
    tabindex: '0',
    draggable: folder ? 'true' : null,
    'data-folder': folder?.id,
    onclick: () => show(view).catch(fail),
    onkeydown: (e) => { if (e.key === 'Enter') show(view).catch(fail); },
    oncontextmenu: (e) => {
      e.preventDefault();
      const at = { x: e.clientX, y: e.clientY };
      if (folder) folderMenu(folder, at);
      else if (view.type === 'all') menu([exportItem(exportAll)], at);
    },
    ondragstart: (e) => {
      e.dataTransfer.setData('application/x-folder', folder.id);
      ui.dragged = folder;
    },
    ondragend: () => { ui.dragged = null; clearDrop(); },
  },
  toggle || h('span', { class: 'twisty' }),
  mark,
  h('span', { class: 'side-label' }, label),
  h('span', { class: 'count' }, count === undefined ? '' : String(count)),
  folder ? h('button', { type: 'button', class: 'row-more', title: L('Действия с папкой'), onclick: (e) => { e.stopPropagation(); folderMenu(folder, e.currentTarget); } }, icon('more', 14)) : null);
  if (view.type === 'folder') dropTarget(el, ['application/x-notes'], (_t, value) => move(JSON.parse(value), view.id));
  if (folder) folderDrop(el, folder);
  if (view.type === 'trash') dropTarget(el, ['application/x-notes'], (_t, value) => deleteNotes(JSON.parse(value)));
  return el;
}

function renderSidebar() {
  const live = liveNotes();
  const counts = new Map();
  for (const n of live) counts.set(n.folder, (counts.get(n.folder) || 0) + 1);
  const rows = [sideRow({ view: { type: 'all' }, label: L('Все заметки'), iconName: 'notes', count: live.length })];
  const walk = (parent, depth) => {
    for (const f of childFolders(parent)) {
      const children = childFolders(f.id);
      const closed = app.settings.collapsed[f.id];
      const toggle = children.length ? h('button', {
        type: 'button', class: 'twisty', title: closed ? L('Развернуть') : L('Свернуть'),
        onclick: (e) => {
          e.stopPropagation();
          if (closed) delete app.settings.collapsed[f.id];
          else app.settings.collapsed[f.id] = true;
          app.setSettings({});
          renderSidebar();
        },
      }, icon(closed ? 'right' : 'down', 13)) : null;
      rows.push(sideRow({ view: { type: 'folder', id: f.id }, label: f.name, iconName: 'folder', count: counts.get(f.id) || 0, depth, folder: f, toggle }));
      if (!closed) walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const f of smartFolders()) {
    rows.push(sideRow({ view: { type: 'smart', id: f.id }, label: f.name, iconName: 'smart', folder: f }));
  }
  const trashed = state.notes.size - live.length;
  if (trashed) rows.push(sideRow({ view: { type: 'trash' }, label: L('Корзина'), iconName: 'trash', count: trashed }));
  ui.folders.replaceChildren(...rows);

  const tags = allTags();
  ui.tags.replaceChildren(...(tags.length ? [
    h('h4', {}, L('Теги')),
    h('div', { class: 'chips' }, tags.map((t) => h('span', { class: `chip tagchip${mode === 'notes' && state.tags.has(t) ? ' on' : ''}` },
      h('button', {
        type: 'button', class: 'tag-ico', title: L('Эмодзи тега'), 'aria-label': L`Эмодзи тега ${t}`,
        onclick: (e) => tagIconPicker(t, e.currentTarget),
      }, glyph(app.settings.tagIcons[t], 14) || '#'),
      h('button', {
        type: 'button', class: 'tag-name', title: L('Ctrl+щелчок — выбрать несколько'),
        oncontextmenu: (e) => { e.preventDefault(); tagIconPicker(t, { x: e.clientX, y: e.clientY }); },
        onclick: (e) => {
          if (e.ctrlKey && state.view.type === 'tags') state.tags.has(t) ? state.tags.delete(t) : state.tags.add(t);
          else state.tags = state.tags.has(t) && state.tags.size === 1 ? new Set() : new Set([t]);
          show({ type: state.tags.size ? 'tags' : 'all', id: null }).catch(fail);
        },
      }, t)))),
  ] : []));
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

const MONTHS = [L('Январь'), L('Февраль'), L('Март'), L('Апрель'), L('Май'), L('Июнь'), L('Июль'), L('Август'), L('Сентябрь'), L('Октябрь'), L('Ноябрь'), L('Декабрь')];

/** Подписи групп по дате. Границы считаются один раз на отрисовку, а не для каждой заметки. */
function dateGrouper() {
  const now = new Date();
  const back = (days) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime();
  const [today, yesterday, week, month] = [0, 1, 7, 30].map(back);
  return (ts) => {
    if (ts >= today) return L('Сегодня');
    if (ts >= yesterday) return L('Вчера');
    if (ts >= week) return L('Предыдущие 7 дней');
    if (ts >= month) return L('Предыдущие 30 дней');
    const d = new Date(ts);
    return d.getFullYear() === now.getFullYear() ? MONTHS[d.getMonth()] : String(d.getFullYear());
  };
}

function shortDate(ts) {
  const d = new Date(ts);
  const days = Math.round((startOfDay(new Date()) - startOfDay(d)) / 864e5);
  if (days <= 0) return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return L('Вчера');
  if (days < 7) return d.toLocaleDateString(locale, { weekday: 'long' });
  return d.toLocaleDateString(locale);
}

function selectFromList(e, id) {
  if (e.ctrlKey || e.metaKey) {
    state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
    renderList();
    return;
  }
  if (e.shiftKey && state.current) {
    const a = state.listed.findIndex((n) => n.id === state.current);
    const b = state.listed.findIndex((n) => n.id === id);
    if (a >= 0) {
      state.selected = new Set(state.listed.slice(Math.min(a, b), Math.max(a, b) + 1).map((n) => n.id));
      renderList();
      return;
    }
  }
  state.selected = new Set([id]);
  rememberSearch(id);
  openNote(id).catch(fail);
  renderList();
}

// В DOM только видимые строки, поэтому тысячи заметок не тормозят.
// Высоты строк фиксированы и должны совпадать со стилями.
const HEAD_H = 34;
const ROW_GAP = 7;
const virtual = { rows: [], height: 60, showFolder: false, nodes: new Map() };

function noteView(n) {
  const thumb = n.items.find((i) => (i.kind === 'image' || i.kind === 'drawing') && assetName(i.src));
  return {
    title: n.title || L('Новая заметка'),
    snippet: n.locked ? L('Заблокировано') : state.results?.get(n.id) || n.snippet || L('Нет дополнительного текста'),
    date: shortDate(n[app.settings.sortBy === 'created' ? 'created' : 'modified']),
    where: virtual.showFolder && !n.deleted ? folderById(n.folder)?.name || '' : '',
    whereIcon: folderById(n.folder)?.icon || '',
    avatar: n.title ? shownAvatar(n) : '',
    thumb: thumb?.src || '',
    pinned: n.pinned,
    lock: n.locked ? (app.lock.unlocked ? 'unlock' : 'lock') : '',
  };
}

function noteElement(id, v) {
  return h('div', {
    class: 'note',
    'data-id': id,
    role: 'option',
    tabindex: '0',
    draggable: 'true',
    onclick: (e) => selectFromList(e, id),
    onkeydown: (e) => { if (e.key === 'Enter') selectFromList(e, id); },
    oncontextmenu: (e) => {
      e.preventDefault();
      if (!state.selected.has(id)) { state.selected = new Set([id]); renderList(); }
      noteMenu([...state.selected], { x: e.clientX, y: e.clientY });
    },
    ondragstart: (e) => {
      const ids = state.selected.has(id) ? [...state.selected] : [id];
      e.dataTransfer.setData('application/x-notes', JSON.stringify(ids));
    },
  },
  avatarNode(v.avatar, 36, 'n-avatar'),
  h('div', { class: 'n-main' },
    h('div', { class: 'n-title' }, v.pinned ? icon('pin', 13) : null, v.lock ? icon(v.lock, 13) : null, h('span', {}, v.title)),
    h('div', { class: 'n-sub' }, h('span', { class: 'n-date' }, v.date), h('span', { class: 'n-snippet' }, v.snippet)),
    v.where ? h('div', { class: 'n-folder' }, glyph(v.whereIcon, 12) || icon('folder', 12), h('span', {}, v.where)) : null),
  v.thumb ? h('img', { class: 'n-thumb', src: v.thumb, alt: '', loading: 'lazy' }) : null);
}

/** Первая строка, нижний край которой ниже y. */
function rowAt(y) {
  let lo = 0;
  let hi = virtual.rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const row = virtual.rows[mid];
    if (row.top + row.height <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function paintList() {
  const box = ui.vlist;
  const top = ui.list.scrollTop;
  const bottom = top + (ui.list.clientHeight || 900) + 250;
  const used = new Map();
  let at = 0;
  for (let i = rowAt(top - 250); i < virtual.rows.length && virtual.rows[i].top < bottom; i++) {
    const row = virtual.rows[i];
    let entry;
    if (row.note) {
      const id = row.note.id;
      const view = noteView(row.note);
      const signature = JSON.stringify(view);
      entry = virtual.nodes.get(id);
      // Неизменившуюся строку оставляем: так плавно меняется выбор и не мигают картинки.
      if (entry?.signature !== signature) {
        const el = noteElement(id, view);
        if (entry) {
          const focused = entry.el === document.activeElement;
          entry.el.replaceWith(el);
          if (focused) el.focus({ preventScroll: true });
        }
        entry = { el, signature };
      }
      const selected = state.selected.has(id);
      entry.el.classList.toggle('on', selected);
      entry.el.setAttribute('aria-selected', String(selected));
      used.set(id, entry);
    } else {
      const key = `head:${row.head}`;
      entry = virtual.nodes.get(key) || { el: h('div', { class: 'vhead' }, h('h4', {}, row.head)) };
      used.set(key, entry);
    }
    entry.el.style.top = `${row.top}px`;
    if (row.note) entry.el.style.height = `${virtual.height}px`;
    if (box.children[at] !== entry.el) box.insertBefore(entry.el, box.children[at] || null);
    at++;
  }
  while (box.children.length > at) box.lastChild.remove();
  virtual.nodes = used;
}

function renderList() {
  const list = visibleNotes();
  state.listed = list;
  virtual.showFolder = state.view.type !== 'folder' || Boolean(state.results);
  virtual.height = virtual.showFolder && state.view.type !== 'trash' ? 78 : 60;
  ui.listTitle.textContent = viewTitle();
  ui.listCount.textContent = `${list.length} ${plural(list.length, L('заметка'), L('заметки'), L('заметок'))}`;

  const rows = [];
  let top = 0;
  const head = (label) => { if (label) { rows.push({ head: label, top, height: HEAD_H }); top += HEAD_H; } };
  const row = (note) => { rows.push({ note, top: top + 2, height: virtual.height }); top += virtual.height + ROW_GAP; };
  const pinned = list.filter((n) => n.pinned);
  if (pinned.length) { head(L('Закреплённые')); pinned.forEach(row); }
  const by = app.settings.sortBy;
  const dated = app.settings.groupByDate && by !== 'title' ? dateGrouper() : null;
  let last = null;
  for (const n of list) {
    if (n.pinned) continue;
    const label = dated ? dated(n[by]) : pinned.length ? L('Заметки') : '';
    if (label !== last) { head(label); last = label; }
    row(n);
  }
  virtual.rows = rows;
  ui.vlist.style.height = `${top + 4}px`;

  const extra = [];
  if (!list.length) extra.push(h('p', { class: 'hint center' }, state.results || state.filters.size ? L('Ничего не найдено') : L('Здесь пока пусто')));
  ui.listExtra.replaceChildren(...extra);
  // Над списком, а не в его конце: в длинной корзине кнопка всегда на виду.
  const clearing = state.view.type === 'trash' && list.length > 0;
  ui.listTools.hidden = !clearing;
  ui.listTools.replaceChildren(...(clearing ? [h('button', {
    type: 'button', class: 'btn danger empty-trash',
    onclick: () => deleteNotes(state.listed.map((n) => n.id)).catch(fail),
  }, icon('trash', 16), L('Очистить корзину'))] : []));
  paintList();
}

function scrollToNote(id) {
  const row = virtual.rows.find((r) => r.note?.id === id);
  if (!row) return;
  const { scrollTop, clientHeight } = ui.list;
  if (row.top < scrollTop) ui.list.scrollTop = Math.max(0, row.top - HEAD_H);
  else if (row.top + row.height > scrollTop + clientHeight) ui.list.scrollTop = row.top + row.height + ROW_GAP - clientHeight;
  paintList();
}

/** Регулятор ширины левой панели: список заметок своей ширины не меняет, сжимается только лист. */
function sideResizer(sidebar) {
  const width = () => sidebar.getBoundingClientRect().width;
  const set = (px) => ui.app.style.setProperty('--side-user', `${Math.round(Math.max(SIDE_MIN, Math.min(SIDE_MAX, px)))}px`);
  const save = () => app.setSettings({ sideWidth: Math.round(width()) });
  const bar = h('div', {
    class: 'side-resize', role: 'separator', 'aria-orientation': 'vertical', tabindex: '0',
    title: L('Потяните, чтобы изменить ширину панели. Двойной щелчок вернёт обычную.'), 'aria-label': L('Ширина боковой панели'),
  });
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = e.clientX;
    const from = width();
    let moved = false;
    bar.setPointerCapture(e.pointerId);
    ui.app.classList.add('resizing');
    const move = (ev) => { moved ||= ev.clientX !== start; set(from + ev.clientX - start); };
    const stop = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('lostpointercapture', stop);
      ui.app.classList.remove('resizing');
      if (moved) save();
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('lostpointercapture', stop);
  });
  bar.addEventListener('dblclick', () => { ui.app.style.removeProperty('--side-user'); app.setSettings({ sideWidth: null }); });
  bar.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
    if (!step) return;
    e.preventDefault();
    set(width() + step);
    requestAnimationFrame(() => setTimeout(save, 280));
  });
  return bar;
}

const SIDE_MIN = 150;
const SIDE_MAX = 420;

function layout() {
  const root = ui.app;
  root.dataset.sidebar = String(app.settings.sidebar);
}

function renderAll() {
  layout();
  renderSidebar();
  renderList();
  updateToolbar();
  if (mode === 'map') renderMap();
}

function updateToolbar() {
  const note = state.notes.get(state.current);
  const editable = Boolean(editor?.isEditable);
  for (const b of ui.editButtons) b.disabled = !editable;
  ui.deleteButton.disabled = !note;
  ui.shareButton.disabled = !editor;
  ui.folderMapButton.disabled = !folderForMap();
  ui.lockButton.disabled = !note || Boolean(note.deleted);
  ui.lockButton.replaceChildren(icon(note?.locked ? 'lock' : 'unlock'));
  ui.relockButton.hidden = !(app.lock.unlocked && [...state.notes.values()].some((n) => n.locked));
  renderTableBar();
}

// ================= вставка в заметку =================

async function addFiles(files) {
  const ed = editor;
  const id = state.current;
  if (!ed?.isEditable) return;
  const texts = files.filter(isTextFile);
  const how = texts.length ? await askTextFiles(texts) : null;
  if (ed.isDestroyed) return;
  for (const file of files) {
    if (file.size > MAX_FILE) { toast(L`«${file.name}» больше 200 МБ`); continue; }
    if (texts.includes(file)) {
      if (!how) continue;
      if (how === 'insert') { await insertText(ed, id, file); continue; }
    }
    const ext = (file.name.includes('.') ? file.name.split('.').pop() : file.type.split('/')[1]) || 'bin';
    const name = await upload(file, ext, id);
    if (ed.isDestroyed) return;
    const src = `assets/${name}`;
    const label = file.name || L('Файл');
    let node;
    if (/^image\/(png|jpe?g|gif|webp|bmp|svg\+xml)$/.test(file.type)) node = { type: 'image', attrs: { src, name: label } };
    else if (/^(audio|video)\//.test(file.type) && h(file.type.split('/')[0]).canPlayType(file.type)) {
      // Файл .webm система называет видео, даже если внутри только звук.
      const kind = (file.type === 'video/webm' && await mediaKind(file)) || file.type.split('/')[0];
      node = { type: 'media', attrs: { src, name: label, kind } };
    }
    else node = { type: 'attachment', attrs: { src, name: label, size: file.size } };
    insertBlock(ed, node);
  }
}

/** Содержимое текстового файла — прямо в заметку; Markdown сразу с оформлением. */
async function insertText(ed, id, file) {
  const doc = new DOMParser().parseFromString(await fileToHtml(file), 'text/html');
  await embed(doc, async () => null, async (blob, ext) => `assets/${await upload(blob, ext, id)}`);
  if (ed.isDestroyed) return;
  ed.chain().focus().insertContentAt(ed.state.selection.to, `${doc.body.innerHTML}<p></p>`, { parseOptions: { preserveWhitespace: /\.txt$/i.test(file.name) ? 'full' : false } }).run();
}

function insertBlock(ed, node) {
  ed.chain().focus().insertContentAt(ed.state.selection.to, [node, { type: 'paragraph' }]).run();
}

function pickFiles(accept = '') {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', multiple: true, accept, hidden: true });
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); });
    document.body.append(input);
    input.click();
  });
}

app.importFiles = async () => {
  const files = await pickFiles('.zip,.txt,.md,.markdown,.html,.htm');
  if (!files.length) return;
  const here = state.view.type === 'folder' ? state.view.id : null;
  const folders = new Map();
  let done = 0;
  let missing = 0;
  for (const file of files) {
    try {
      for (const source of await notesIn(file)) {
        const folder = source.dir.length ? await importFolder(source.dir, here, folders) : here || 'notes';
        const doc = new DOMParser().parseFromString(await source.html(), 'text/html');
        const meta = await api('note/create', { folder });
        missing += await embed(doc, source.find, async (blob, ext) => `assets/${await upload(blob, ext, meta.id)}`);
        const temp = createEditor({ element: h('div'), content: doc.body.innerHTML, settings: app.settings, onChange() {}, onSelect() {}, onTag() {}, onLink() {}, onFiles() {}, onNoteLink() {}, onDrawing() {} });
        const s = serialize(temp);
        temp.destroy();
        if (!s.title) s.title = source.name.replace(/\.\w+$/, '');
        await api('note/save', { id: meta.id, ...s });
        done++;
      }
    } catch (e) {
      fail(e);
    }
  }
  await resync();
  renderAll();
  toast([L`Импортировано: ${done}`, missing && L`Не найдено вложений: ${missing}. Переносите их ZIP-архивом`].filter(Boolean).join('. '));
};

/** Папка для заметки из архива: одноимённая берётся готовой, недостающие создаются. */
async function importFolder(names, root, cache) {
  let parent = root;
  for (const name of names) {
    const key = `${parent || ''}/${name}`;
    let id = cache.get(key) || state.folders.find((f) => !f.tags && f.name === name && (f.parent || null) === parent)?.id;
    if (!id) id = (await api('folder/create', { name, parent })).id;
    cache.set(key, id);
    parent = id;
  }
  return parent;
}

async function saveDrawing(ed, id, png, strokes) {
  const src = `assets/${await upload(png, 'png', id)}`;
  const data = `assets/${await upload(strokes, 'json', id)}`;
  if (ed.isDestroyed) throw new Error(L('Заметка уже закрыта'));
  return { src, strokes: data, name: L('Рисунок') };
}

function newDrawing() {
  const ed = editor;
  const id = state.current;
  openDrawing(null, async (png, strokes) => insertBlock(ed, { type: 'image', attrs: await saveDrawing(ed, id, png, strokes) }));
}

async function openImage(node) {
  const ed = editor;
  const id = state.current;
  if (node.attrs.strokes && ed.isEditable) {
    const res = await fetch(node.attrs.strokes);
    if (!res.ok) throw new Error(L('Штрихи рисунка не найдены'));
    openDrawing(await res.json(), async (png, strokes) => {
      const attrs = await saveDrawing(ed, id, png, strokes);
      const tr = ed.state.tr;
      ed.state.doc.descendants((n, pos) => {
        if (n.type.name === 'image' && n.attrs.src === node.attrs.src) tr.setNodeMarkup(pos, undefined, { ...n.attrs, ...attrs });
      });
      ed.view.dispatch(tr);
    });
    return;
  }
  const shut = () => { leave(box); removeEventListener('keydown', esc, true); };
  const box = h('div', { class: 'backdrop viewer', onclick: () => shut() }, h('img', { src: node.attrs.src, alt: '' }));
  const esc = (e) => { if (e.key === 'Escape') shut(); };
  addEventListener('keydown', esc, true);
  document.body.append(box);
}

async function record() {
  if (recording) return stopRecording(true);
  const ed = editor;
  const id = state.current;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    throw new Error(L('Нет доступа к микрофону. Проверьте разрешения в параметрах Windows.'));
  }
  if (ed.isDestroyed) {
    stream.getTracks().forEach((t) => t.stop());
    return undefined;
  }
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  const time = h('b', {}, '0:00');
  const started = Date.now();
  const timer = setInterval(() => {
    const s = Math.floor((Date.now() - started) / 1000);
    time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 250);
  const pill = h('div', { class: 'recorder' }, h('span', { class: 'dot' }), time,
    h('button', { type: 'button', class: 'btn primary small', onclick: () => stopRecording(true).catch(fail) }, L('Сохранить')),
    h('button', { type: 'button', class: 'btn small', onclick: () => stopRecording(false).catch(fail) }, L('Отмена')));
  document.body.append(pill);
  recorder.ondataavailable = (e) => chunks.push(e.data);
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
  recorder.start(1000);
  recording = {
    async stop(keep) {
      recorder.stop();
      await stopped;
      clearInterval(timer);
      pill.remove();
      stream.getTracks().forEach((t) => t.stop());
      if (!keep || ed.isDestroyed) return;
      const name = await upload(new Blob(chunks, { type: 'audio/webm' }), 'weba', id);
      const label = L`Запись ${new Date(started).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}`;
      insertBlock(ed, { type: 'media', attrs: { src: `assets/${name}`, kind: 'audio', name: label } });
    },
  };
  return undefined;
}

async function stopRecording(keep) {
  const r = recording;
  recording = null;
  await r?.stop(keep);
}

async function editLink() {
  const ed = editor;
  if (!ed?.isEditable) return;
  if (ed.isActive('link')) ed.commands.extendMarkRange('link');
  const { from, to, empty, $from } = ed.state.selection;
  const onEmptyLine = onOwnLine(ed.state);
  const result = await linkDialog(ed.getAttributes('link').href, empty);
  if (!result || ed !== editor) return;
  if (onEmptyLine && !result.remove && !result.text && /^https?:/i.test(result.href)) {
    await insertLinkCard(result.href);
    return;
  }
  const chain = ed.chain().focus().setTextSelection({ from, to });
  if (result.remove) chain.unsetLink().run();
  else if (empty) chain.insertContent({ type: 'text', text: result.text || result.href, marks: [{ type: 'link', attrs: { href: result.href } }] }).run();
  else chain.setLink({ href: result.href }).run();
}

// ----- предпросмотр ссылок -----

const linkText = (href) => ({ type: 'paragraph', content: [{ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }] });

/** Карточка с загрузкой появляется сразу; когда придёт ответ, в ней появятся данные страницы. */
async function insertLinkCard(href, range) {
  const ed = editor;
  const id = state.current;
  if (!ed?.isEditable) return;
  const token = `${Date.now()}-${Math.random()}`;
  const { $from } = ed.state.selection;
  const target = range || { from: $from.before($from.depth), to: $from.after($from.depth) };
  const card = { type: 'linkCard', attrs: { href, loading: token } };
  const at = ed.state.doc.resolve(target.from);
  if (['listItem', 'taskItem'].includes(at.parent.type.name) && at.index() === 0 && ed.state.doc.nodeAt(target.from)?.nodeSize === target.to - target.from) {
    // Карточка занимает весь пункт списка, а курсор переходит в следующий: пустой или новый.
    const after = at.after() - (target.to - target.from) + 1;
    const chain = ed.chain().focus().insertContentAt(target, card);
    chain.command(({ tr, state }) => {
      const next = tr.doc.nodeAt(after);
      if (!next || next.textContent || next.childCount > 1 || next.firstChild?.type.name !== 'paragraph') {
        tr.insert(after, state.schema.nodes[at.parent.type.name].createAndFill());
      }
      tr.setSelection(TextSelection.create(tr.doc, after + 2));
      return true;
    }).run();
  } else {
    // Пустая строка после карточки нужна одна: если она уже есть, вторую не добавляем.
    const next = ed.state.doc.nodeAt(target.to);
    ed.chain().focus()
      .insertContentAt(target, next?.type.name === 'paragraph' && !next.content.size ? [card] : [card, { type: 'paragraph' }])
      .setTextSelection(target.from + 2)
      .run();
  }
  await fillCard(ed, id, token, href, true);
}

async function fillCard(ed, id, token, href, fallbackToText) {
  let attrs = null;
  try {
    const page = await api('preview', { url: href, lang });
    let image = null;
    if (page.image && !ed.isDestroyed) {
      const bytes = Uint8Array.from(atob(page.image.data), (c) => c.charCodeAt(0));
      image = `assets/${await upload(new Blob([bytes]), page.image.ext, id)}`;
    }
    attrs = { title: page.title || href, description: page.description, site: page.site, image };
  } catch (e) {
    console.warn(e);
  }
  if (ed.isDestroyed) return;
  let found = null;
  ed.state.doc.descendants((node, pos) => {
    if (node.type.name === 'linkCard' && node.attrs.loading === token) found = { node, pos };
  });
  if (!found) return;
  const { node, pos } = found;
  const tr = ed.state.tr;
  if (attrs || !fallbackToText) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs, loading: null });
  else tr.replaceWith(pos, pos + node.nodeSize, ed.schema.nodeFromJSON(linkText(href)));
  // Отмена (Ctrl+Z) должна убирать всю карточку, а не возвращать её к загрузке.
  ed.view.dispatch(tr.setMeta('addToHistory', false));
  if (!attrs) toast(fallbackToText ? L('Предпросмотр не загрузился, вставлена обычная ссылка') : L('Предпросмотр не загрузился'));
}

/** Превращает ссылку в тексте в карточку: на месте абзаца, если в нём только она, иначе под ним. */
function previewLink() {
  const ed = editor;
  const href = ed?.getAttributes('link').href;
  if (!href) return undefined;
  const { $from } = ed.state.selection;
  const block = $from.node(1);
  const alone = block.type.name === 'paragraph' && block.textContent.trim().replace(/\/$/, '') === href.replace(/\/$/, '');
  const range = alone ? { from: $from.before(1), to: $from.after(1) } : { from: $from.after(1), to: $from.after(1) };
  return insertLinkCard(href, range);
}

function cardMenu(pos, node, anchor) {
  const ed = editor;
  const { href } = node.attrs;
  const editable = ed?.isEditable;
  const same = () => ed === editor && ed.state.doc.nodeAt(pos)?.type.name === 'linkCard';
  menu([
    { label: L('Открыть'), icon: 'external', action: () => followLink(href) },
    { label: L('Копировать адрес'), icon: 'copy', action: async () => { await navigator.clipboard.writeText(href); toast(L('Скопировано')); } },
    editable && { label: L('Обновить предпросмотр'), icon: 'restore', action: async () => {
      if (!same()) return;
      const token = `${Date.now()}-${Math.random()}`;
      ed.view.dispatch(ed.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, loading: token }).setMeta('addToHistory', false));
      await fillCard(ed, state.current, token, href, false);
    } },
    editable && { label: L('Сделать обычной ссылкой'), icon: 'link', action: () => {
      if (same()) ed.chain().focus().insertContentAt({ from: pos, to: pos + ed.state.doc.nodeAt(pos).nodeSize }, linkText(href)).run();
    } },
    editable && { label: L('Удалить'), icon: 'trash', danger: true, action: () => {
      if (same()) ed.chain().focus().deleteRange({ from: pos, to: pos + ed.state.doc.nodeAt(pos).nodeSize }).run();
    } },
  ], anchor);
}

async function insertNoteLink() {
  const ed = editor;
  if (!ed?.isEditable) return;
  const { from, to, empty } = ed.state.selection;
  const note = await pickNoteDialog([...state.notes.values()], state.current);
  if (!note || ed !== editor) return;
  // Выделенные слова становятся ссылкой; без выделения вставляется название заметки.
  if (!empty && ed.state.doc.textBetween(from, to).trim()) {
    ed.chain().focus().setTextSelection({ from, to }).setLink({ href: `note://${note.id}` }).setTextSelection(to).run();
    return;
  }
  ed.chain().focus().insertContent([
    { type: 'text', text: note.title, marks: [{ type: 'link', attrs: { href: `note://${note.id}` } }] },
    { type: 'text', text: ' ' },
  ]).run();
}

function followLink(href) {
  if (href.startsWith('note://')) {
    const id = href.slice(7).replace(/\/$/, '');
    const target = state.notes.get(id);
    if (!target) { toast(L('Эта заметка удалена')); return; }
    setMode('notes').then(async () => {
      state.view = target.deleted ? { type: 'trash', id: null } : { type: 'all', id: null };
      state.selected = new Set([id]);
      clearSearch();
      await openNote(id);
      renderAll();
      scrollToNote(id);
    }).catch(fail);
  } else if (/^(https?|mailto):/i.test(href)) {
    os('open-url', { url: href }).catch(fail);
  }
}

// ================= панели редактора =================

/** Что умеет меню по правой кнопке в тексте. */
const textActions = {
  onLinkMenu: linkMenu,
  follow: followLink,
  link: () => editLink(),
  noteLink: () => insertNoteLink(),
  footnote: () => addFootnote(editor),
  onFiles: (files) => addFiles(files).catch(fail),
  onUrl: (url) => insertLinkCard(url).catch(fail),
};

function formatPanel(anchor) {
  const ed = editor;
  if (!ed) return;
  const run = (fn) => (e) => { e.preventDefault(); fn(); closeMenu(); ed.commands.focus(); };
  const style = (label, key, cls, active) => h('button', { type: 'button', class: `style ${cls}${active ? ' on' : ''}`, onclick: run(() => setStyle(ed, key)) }, label);
  const tool = (name, title, active, fn) => h('button', { type: 'button', class: `ib${active ? ' on' : ''}`, title, onclick: run(fn) }, icon(name, 16));
  popover(h('div', { class: 'format' },
    style(L('Название'), 'title', 's-title', ed.isActive('heading', { level: 1 })),
    style(L('Заголовок'), 'heading', 's-head', ed.isActive('heading', { level: 2 })),
    style(L('Подзаголовок'), 'sub', 's-sub', ed.isActive('heading', { level: 3 })),
    style(L('Основной текст'), 'body', '', ed.isActive('paragraph')),
    style(L('Моноширинный'), 'mono', 's-mono', ed.isActive('codeBlock')),
    h('div', { class: 'tools' },
      tool('bold', L('Жирный (Ctrl+B)'), ed.isActive('bold'), () => ed.chain().toggleBold().run()),
      tool('italic', L('Курсив (Ctrl+I)'), ed.isActive('italic'), () => ed.chain().toggleItalic().run()),
      tool('underline', L('Подчёркнутый (Ctrl+U)'), ed.isActive('underline'), () => ed.chain().toggleUnderline().run()),
      tool('strike', L('Зачёркнутый'), ed.isActive('strike'), () => ed.chain().toggleStrike().run())),
    h('div', { class: 'tools' },
      tool('list', L('Маркированный список'), ed.isActive('bulletList', { dashed: false }), () => setList(ed, 'bullet')),
      tool('dash', L('Список с тире'), ed.isActive('bulletList', { dashed: true }), () => setList(ed, 'dashed')),
      tool('ordered', L('Нумерованный список'), ed.isActive('orderedList'), () => setList(ed, 'ordered')),
      tool('quote', L('Цитата'), ed.isActive('blockquote'), () => ed.chain().toggleBlockquote().run())),
    h('div', { class: 'tools' },
      tool('alignLeft', L('По левому краю'), false, () => ed.chain().setTextAlign('left').run()),
      tool('alignCenter', L('По центру'), ed.isActive({ textAlign: 'center' }), () => ed.chain().setTextAlign('center').run()),
      tool('alignRight', L('По правому краю'), ed.isActive({ textAlign: 'right' }), () => ed.chain().setTextAlign('right').run()),
      tool('alignJustify', L('По ширине'), ed.isActive({ textAlign: 'justify' }), () => ed.chain().setTextAlign('justify').run()),
      tool('outdent', L('Уменьшить отступ'), false, () => (ed.isActive('taskItem') ? ed.commands.liftListItem('taskItem') : ed.isActive('listItem') ? ed.commands.liftListItem('listItem') : shiftIndent(ed, -1))),
      tool('indent', L('Увеличить отступ'), false, () => (ed.isActive('taskItem') ? ed.commands.sinkListItem('taskItem') : ed.isActive('listItem') ? ed.commands.sinkListItem('listItem') : shiftIndent(ed, 1)))),
    colorRow(ed, L('Маркер'), MARKERS, (c) => ed.chain().setHighlight({ color: c }).run(), () => ed.chain().unsetHighlight().run()),
    colorRow(ed, L('Текст'), INKS, (c) => ed.chain().setColor(c).run(), () => ed.chain().unsetColor().run()),
  ), anchor);
}

function checklistButton(anchor) {
  if (!editor.isActive('taskList')) { setList(editor, 'check'); return; }
  menu([
    { label: L('Отметить все'), icon: 'check', action: () => checklistAction(editor, 'all') },
    { label: L('Снять все отметки'), icon: 'restore', action: () => checklistAction(editor, 'none') },
    { label: L('Удалить отмеченные'), icon: 'trash', action: () => checklistAction(editor, 'clear') },
    { label: L('Убрать чек-лист'), icon: 'x', action: () => setList(editor, 'check') },
  ], anchor);
}

const insertTable = () => editor.chain().focus().insertTable({ rows: 2, cols: 2, withHeaderRow: false }).run();

/** Панель под редактором для таблиц и картинок. */
function renderTableBar() {
  const ed = editor;
  const bar = ui.context;
  const image = ed?.isEditable && ed.state.selection.node?.type.name === 'image' ? ed.state.selection.node : null;
  const table = ed?.isEditable && ed.isActive('table');
  const link = ed?.isEditable && !image && /^(https?|note):/i.test(ed.getAttributes('link').href || '');
  bar.hidden = !image && !table && !link;
  if (bar.hidden) return;
  const b = (label, fn, on) => h('button', {
    type: 'button', class: `btn small${on ? ' primary' : ''}`,
    onmousedown: (e) => e.preventDefault(), onclick: fn,
  }, label);
  if (link) {
    const href = ed.getAttributes('link').href;
    if (href.startsWith('note://')) {
      const toCard = () => { const r = linkRange(ed.state.doc, ed.state.selection.from, href); if (r) linkToCard(href, r); };
      bar.replaceChildren(b(L('Открыть заметку'), () => followLink(href)), b(L('Показать карточкой'), toCard));
      return;
    }
    bar.replaceChildren(
      b(L('Открыть ссылку'), () => followLink(href)),
      b(L('Показать предпросмотр'), () => previewLink()?.catch(fail)),
      b(L('Изменить'), () => editLink().catch(fail)));
    return;
  }
  if (image) {
    const size = (v) => () => ed.chain().focus().updateAttributes('image', { size: v }).run();
    bar.replaceChildren(...[
      b(L('Мелкий'), size('small'), image.attrs.size === 'small'),
      b(L('Средний'), size('medium'), image.attrs.size === 'medium'),
      b(L('Крупный'), size(null), !image.attrs.size),
      b(image.attrs.strokes ? L('Изменить рисунок') : L('Открыть'), () => openImage(image).catch(fail)),
      assetName(image.attrs.src) ? b(L('Сохранить как…'), () => os('save-asset', { name: assetName(image.attrs.src), filename: `${(image.attrs.name || L('Изображение')).replace(/\.\w+$/, '')}.${image.attrs.src.split('.').pop()}` }).catch(fail)) : null,
      b(L('Удалить'), () => ed.chain().focus().deleteSelection().run()),
    ].filter(Boolean));
    return;
  }
  const t = () => ed.chain().focus();
  bar.replaceChildren(
    b(L('+ Строка'), () => t().addRowAfter().run()), b(L('+ Столбец'), () => t().addColumnAfter().run()),
    b(L('− Строка'), () => t().deleteRow().run()), b(L('− Столбец'), () => t().deleteColumn().run()),
    b(L('Шапка'), () => t().toggleHeaderRow().run()), b(L('Объединить / разделить'), () => t().mergeOrSplit().run()),
    b(L('Удалить таблицу'), () => t().deleteTable().run()));
}

function exportMenu(anchor) {
  const title = state.notes.get(state.current)?.title;
  const save = (format) => async () => {
    await flush();
    const r = await exportNote(format, editor, title);
    if (r.saved) toast(L('Сохранено'));
  };
  menu([
    { label: L('Печать / сохранить в PDF'), icon: 'print', hint: 'Ctrl+P', action: () => window.print() },
    { label: L('Веб-страница (HTML)'), icon: 'upload', action: save('html') },
    { label: 'Markdown (.md)', icon: 'upload', action: save('md') },
    { label: L('Простой текст (.txt)'), icon: 'upload', action: save('txt') },
    { label: 'Word (.docx)', icon: 'docx', action: save('docx') },
    '-',
    { label: L('Копировать весь текст'), icon: 'copy', action: async () => { await navigator.clipboard.writeText(editor.getText({ blockSeparator: '\n' })); toast(L('Скопировано')); } },
  ], anchor);
}

function moreMenu(anchor) {
  const note = state.notes.get(state.current);
  const attachments = { label: L('Все вложения'), icon: 'clip', action: () => attachmentsDialog([...state.notes.values()], (id) => followLink(`note://${id}`)) };
  if (!note) { menu([attachments], anchor); return; }
  if (note.deleted) { noteMenu([note.id], anchor); return; }
  menu([
    { label: note.pinned ? L('Открепить') : L('Закрепить'), icon: note.pinned ? 'unpin' : 'pin', action: () => pin([note.id], !note.pinned) },
    editor && { label: L('Найти и заменить'), icon: 'search', hint: 'Ctrl+F', action: () => openFind() },
    editor && !note.locked && { label: L('Дублировать'), icon: 'copy', action: () => duplicate(note.id) },
    editor?.isEditable && { label: L('Ссылка на другую заметку'), icon: 'notes', hint: '>>', action: () => insertNoteLink() },
    { label: L('Переместить в'), icon: 'move', sub: folderTargets((f) => move([note.id], f)) },
    attachments,
  ], anchor);
}

function sortMenu(anchor) {
  const item = (key, label) => ({ label, checked: app.settings.sortBy === key, action: () => { app.setSettings({ sortBy: key }); renderList(); } });
  menu([
    item('modified', L('По дате изменения')), item('created', L('По дате создания')), item('title', L('По названию')),
  ], anchor);
}

// ----- поиск -----

let searchSeq = 0;
async function runSearch() {
  const query = ui.search.value.trim();
  state.query = query;
  const seq = ++searchSeq;
  let results = null;
  if (query) {
    await flush();
    results = new Map((await api('search', { query })).map((r) => [r.id, r.snippet]));
  }
  if (seq !== searchSeq) return;
  state.results = results;
  ui.list.scrollTop = 0;
  renderList();
}

// ----- недавние запросы -----

const SEARCHES = 5;
const searches = () => app.settings.searches || [];
const keepSearches = (list) => { app.setSettings({ searches: list }); paintSearches(); };

/** Запрос попадает в историю, только если по нему открыли найденную заметку. */
function rememberSearch(id) {
  const { query } = state;
  if (!query || !state.results?.has(id)) return;
  const same = query.toLocaleLowerCase();
  keepSearches([query, ...searches().filter((s) => s.toLocaleLowerCase() !== same)].slice(0, SEARCHES));
}

function paintSearches() {
  if (!ui.searches) return;
  const list = searches();
  const focused = document.activeElement === ui.search || ui.searches.contains(document.activeElement);
  ui.searches.hidden = !list.length || ui.search.value !== '' || !focused;
  if (ui.searches.hidden) return;
  ui.searches.replaceChildren(
    h('div', { class: 'searches-head' }, h('span', {}, L('Недавние запросы')),
      h('button', { type: 'button', class: 'link', onclick: () => keepSearches([]) }, L('Очистить'))),
    ...list.map((query) => h('div', { class: 'searches-row' },
      h('button', {
        type: 'button',
        class: 'searches-query',
        title: query,
        onclick: () => { ui.search.value = query; ui.search.focus(); paintSearches(); runSearch().catch(fail); },
      }, icon('history', 14), h('span', {}, query)),
      h('button', {
        type: 'button',
        class: 'searches-x',
        title: L('Убрать из истории'),
        'aria-label': L('Убрать из истории'),
        onclick: () => keepSearches(searches().filter((s) => s !== query)),
      }, icon('x', 13)))));
}

function clearSearch() {
  if (ui.searches) ui.searches.hidden = true;
  searchSeq++;
  ui.search.value = '';
  state.query = '';
  state.results = null;
  state.filters.clear();
  ui.filters.hidden = true;
  ui.filters.querySelectorAll('.chip').forEach((c) => c.classList.remove('on'));
}

function openFind() {
  if (!editor) return;
  const selected = editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, ' ');
  ui.findBar.hidden = false;
  if (selected && selected.length < 80) ui.findInput.value = selected;
  ui.findInput.focus();
  ui.findInput.select();
  updateFind(0);
}

function updateFind(step) {
  if (!editor) return;
  const { total, index } = find(editor, ui.findInput.value, step);
  ui.findCount.textContent = ui.findInput.value ? L`${total ? index + 1 : 0} из ${total}` : '';
}

function closeFind() {
  if (ui.findBar.hidden) return;
  ui.findBar.hidden = true;
  if (editor) find(editor, '');
}

// ================= каркас =================

function applyTools(animate = false) {
  const hidden = new Set(app.settings.hiddenTools || []);
  let order = 0; // когда возвращают все сразу, кнопки проступают по очереди
  for (const [key, , , button] of ui.tools) {
    if (setTool(button, !hidden.has(key), animate, order * 35)) order++;
  }
  setTool(ui.relockButton, !hidden.has('lock'), animate, 0);
}

/**
 * Убранная кнопка растворяется в панели: сравнивается с ней, оставляет на миг вмятину,
 * в которой тает значок, и место смыкается. Возвращённая проступает тем же путём обратно.
 */
function setTool(button, show, animate, delay) {
  const shown = button.sinking === undefined ? !button.classList.contains('gone') : !button.sinking;
  if (show === shown) return false;
  const stop = () => { button.motion?.forEach((a) => a.cancel()); button.motion = null; };
  stop();
  button.sinking = !show;
  button.classList.remove('gone');
  const rest = () => { button.classList.toggle('gone', !show); button.sinking = undefined; };
  if (!animate || calm.matches || !button.offsetWidth) { rest(); return true; }
  const size = `${button.offsetWidth}px`;
  const gap = parseFloat(getComputedStyle(button.parentElement).columnGap) || 0;
  const own = getComputedStyle(button);
  const full = Number(own.opacity); // недоступные кнопки и без того бледнее
  const margin = own.marginLeft;
  const shade = (inset, x) => `${inset}${-x}px ${-x}px ${x * 2}px var(--hi), ${inset}${x}px ${x}px ${x * 2}px var(--lo)`;
  const body = (offset, boxShadow, scale, { width = size, opacity = 1, marginLeft = margin, backgroundImage = 'none' } = {}) => ({
    offset, boxShadow, width, minWidth: width, marginLeft, backgroundImage, opacity: opacity * full, transform: `scale(${scale})`,
  });
  const face = (offset, opacity, scale, blur) => ({ offset, opacity, transform: `scale(${scale})`, filter: `blur(${blur}px)` });
  const shapes = [
    body(0, own.boxShadow, 1, { backgroundImage: own.backgroundImage }),
    body(0.24, shade('', 0), 0.97),
    body(0.24, shade('inset ', 0), 0.97),
    body(0.5, shade('inset ', 4), 0.95),
    body(0.72, shade('inset ', 3), 0.93),
    body(1, shade('inset ', 0), 0.6, { width: '0px', opacity: 0, marginLeft: `${-gap}px` }),
  ];
  const faces = [face(0, 1, 1, 0), face(0.24, 0.85, 0.94, 0), face(0.5, 0.45, 0.78, 0.4), face(0.72, 0, 0.55, 1.5), face(1, 0, 0.55, 1.5)];
  const timing = { duration: 560, delay, easing: 'cubic-bezier(0.4, 0.1, 0.4, 1)', fill: 'both' };
  const play = (el, frames) => {
    if (show) frames.reverse().forEach((f) => { f.offset = 1 - f.offset; });
    return el.animate(frames, timing);
  };
  const glyphs = [...button.children].map((el) => play(el, faces.map((f) => ({ ...f }))));
  button.motion = [play(button, shapes), ...glyphs];
  button.motion[0].onfinish = () => { rest(); stop(); };
  return true;
}

/** Что показать в миниатюре заметки под курсором. */
async function peekData(id) {
  const note = state.notes.get(id);
  if (!note || appLocked()) return null;
  if (note.locked && !app.lock.unlocked) return { title: note.title, locked: true };
  const data = await api('note/get', { id });
  if (data.needsPassword) return { title: note.title, locked: true };
  const open = id === state.current ? editor : id === side?.id ? side.editor : null;
  return { date: longDate(note.created), html: open ? open.getHTML() : data.html };
}

function build() {
  const run = (fn) => (e) => Promise.resolve(fn(e?.currentTarget)).catch(fail);
  const tb = (name, title, fn, extra) => iconButton(name, title, run(fn), extra);

  ui.folders = h('nav', { 'aria-label': L('Папки') });
  ui.tags = h('div', { class: 'tags' });
  const sidebar = h('aside', { class: 'sidebar' },
    h('div', { class: 'side-scroll' }, ui.folders, ui.tags),
    h('footer', {},
      tb('folderPlus', L('Новая папка (Ctrl+Shift+N)'), () => newFolder()),
      tb('smart', L('Новая смарт-папка'), newSmartFolder),
      ui.canvasButton = tb('canvas', L('Холсты (Ctrl+Shift+K)'), () => toggleMode('canvas'), 'mode'),
      ui.mapButton = tb('map', L('Карта папок и заметок (Ctrl+Shift+G)'), toggleMap, 'mode'),
      tb('settings', L('Настройки'), () => settingsDialog(app))));
  ui.canvasButton.setAttribute('aria-pressed', 'false');
  ui.mapButton.setAttribute('aria-pressed', 'false');

  ui.listTitle = h('h1');
  ui.listCount = h('span');
  ui.search = h('input', { type: 'search', placeholder: L('Поиск'), 'aria-label': L('Поиск по заметкам'), spellcheck: 'false' });
  ui.filters = h('div', { class: 'chips filters', hidden: true }, Object.entries(FILTERS).map(([key, [label]]) => h('button', {
    type: 'button',
    class: 'chip',
    onmousedown: (e) => e.preventDefault(),
    onclick: (e) => {
      state.filters.has(key) ? state.filters.delete(key) : state.filters.add(key);
      e.currentTarget.classList.toggle('on');
      renderList();
    },
  }, label)));
  let searchTimer = 0;
  // Щелчок по истории не уводит курсор из поля поиска.
  ui.searches = h('div', { class: 'searches', hidden: true, onmousedown: (e) => e.preventDefault() });
  ui.search.addEventListener('input', () => { paintSearches(); clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch().catch(fail), 90); });
  ui.search.addEventListener('focus', () => { ui.filters.hidden = false; paintSearches(); });
  // Прячем фильтры только после отпускания кнопки мыши: иначе список сдвигается
  // прямо под курсором, и щелчок по заметке попадает мимо.
  let pressed = false;
  const hideFilters = () => {
    paintSearches();
    if (!ui.search.value && !state.filters.size && document.activeElement !== ui.search) ui.filters.hidden = true;
  };
  addEventListener('pointerdown', () => { pressed = true; }, true);
  addEventListener('pointerup', () => { pressed = false; }, true);
  ui.search.addEventListener('blur', () => {
    if (pressed) addEventListener('pointerup', () => setTimeout(hideFilters, 50), { once: true });
    else hideFilters();
  });
  ui.search.addEventListener('keydown', (e) => { if (e.key === 'Escape') { clearSearch(); ui.search.blur(); renderList(); } });
  ui.vlist = h('div', { class: 'vlist' });
  ui.listExtra = h('div');
  ui.listTools = h('div', { class: 'list-tools', hidden: true });
  ui.list = h('div', { class: 'list-scroll', role: 'listbox', 'aria-multiselectable': 'true' }, ui.vlist, ui.listExtra);
  ui.list.addEventListener('scroll', paintList, { passive: true });
  new ResizeObserver(() => paintList()).observe(ui.list);
  ui.peek = createPeek(ui.list, peekData, (id) => id === state.current || id === side?.id);
  const listPane = h('section', { class: 'listpane' },
    h('header', {},
      tb('sidebar', L('Боковая панель (Ctrl+\\)'), toggleSidebar),
      h('div', { class: 'heading' }, ui.listTitle, ui.listCount),
      tb('sort', L('Сортировка'), sortMenu),
      tb('compose', L('Новая заметка (Ctrl+N)'), newNote, 'accent')),
    h('div', { class: 'search' }, icon('search', 16), ui.search),
    ui.searches,
    ui.filters,
    ui.listTools,
    ui.list);

  ui.deleteButton = tb('trash', L('Удалить заметку'), () => deleteNotes([state.current]));
  ui.lockButton = tb('unlock', L('Заблокировать паролем'), () => toggleLock(state.current));
  ui.relockButton = tb('lock', L('Закрыть все заблокированные'), relockAll, 'accent');
  ui.shareButton = tb('share', L('Экспорт и печать'), exportMenu);
  ui.moreButton = tb('more', L('Ещё'), moreMenu);
  ui.folderMapButton = tb('map', L('Карта этой папки'), () => showFolderMap().catch(fail));
  ui.splitButton = tb('columns', L('Две заметки рядом (Ctrl+Shift+\\)'), toggleSplit, 'mode');
  ui.splitButton.setAttribute('aria-pressed', 'false');
  ui.editButtons = [
    tb('type', L('Формат'), formatPanel),
    tb('checklist', L('Чек-лист (Ctrl+Shift+L)'), checklistButton),
    tb('table', L('Таблица (Ctrl+Alt+T)'), insertTable),
    tb('clip', L('Фото или файл'), (anchor) => attach(anchor, pickFiles, addFiles)),
    tb('draw', L('Рисунок'), newDrawing),
    tb('mic', L('Аудиозапись'), record),
    tb('link', L('Ссылка (Ctrl+K)'), editLink),
    tb('footnote', L('Сноска (Ctrl+Alt+F)'), () => addFootnote(editor)),
  ];
  // Кнопки форматирования не должны забирать фокус у текста.
  for (const b of ui.editButtons) b.addEventListener('mousedown', (e) => e.preventDefault());
  const [format, checklist, table, clip, draw, mic, link, footnote] = ui.editButtons;
  ui.tools = [
    ['delete', 'trash', L('Удалить заметку'), ui.deleteButton], ['format', 'type', L('Формат'), format],
    ['checklist', 'checklist', L('Чек-лист'), checklist], ['table', 'table', L('Таблица'), table],
    ['clip', 'clip', L('Фото или файл'), clip], ['draw', 'draw', L('Рисунок'), draw],
    ['mic', 'mic', L('Аудиозапись'), mic], ['link', 'link', L('Ссылка'), link],
    ['footnote', 'footnote', L('Сноска'), footnote],
    ['foldermap', 'map', L('Карта этой папки'), ui.folderMapButton],
    ['split', 'columns', L('Две заметки рядом'), ui.splitButton], ['lock', 'unlock', L('Пароль на заметку'), ui.lockButton],
    ['share', 'share', L('Экспорт и печать'), ui.shareButton], ['more', 'more', L('Ещё'), ui.moreButton],
  ];
  ui.toolsButton = tb('pencil', L('Настроить панель инструментов'), () => toolsDialog(app, ui.tools, () => applyTools(true), ui.toolsButton), 'tool-edit');
  applyTools();

  ui.findInput = h('input', { class: 'field', placeholder: L('Найти в заметке'), oninput: () => updateFind(0) });
  const replaceInput = h('input', { class: 'field', placeholder: L('Заменить на') });
  ui.findCount = h('span', { class: 'find-count' });
  const doReplace = (all) => () => { if (editor?.isEditable) { replace(editor, ui.findInput.value, replaceInput.value, all); updateFind(0); } };
  ui.findBar = h('div', { class: 'findbar', hidden: true },
    ui.findInput, ui.findCount,
    tb('up', L('Предыдущее'), () => updateFind(-1), 'small'),
    tb('down', L('Следующее'), () => updateFind(1), 'small'),
    replaceInput,
    h('button', { type: 'button', class: 'btn small', onclick: doReplace(false) }, L('Заменить')),
    h('button', { type: 'button', class: 'btn small', onclick: doReplace(true) }, L('Все')),
    tb('x', L('Закрыть'), closeFind, 'small'));
  ui.findBar.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeFind(); editor?.commands.focus(); }
    if (e.key === 'Enter' && e.target === ui.findInput) { e.preventDefault(); updateFind(e.shiftKey ? -1 : 1); }
  });

  ui.sheet = h('article', { class: 'sheet' });
  ui.context = h('div', { class: 'context', hidden: true });
  ui.panes = h('div', { class: 'panes' }, makePane(ui.sheet));
  ui.panes.firstChild.classList.add('active');
  ui.peek.watch(ui.panes);
  const footnotes = createFootnotes(ui.panes, (el) => (ui.sheet.contains(el) ? editor : side?.editor));
  ui.textDrag = createTextDrag({
    panes: ui.panes,
    paneOf: (el) => paneAt(el.closest('.pane').querySelector('.sheet')),
    paneWith,
    open: openForDrop,
    show: showForDrop,
    snapshot: dragSnapshot,
    done: dropDone,
    follow: followLink,
    hide: () => { ui.peek.hide(); footnotes.hide(); closeMenu(); },
  });
  const main = h('main', { class: 'editorpane' },
    h('div', { class: 'toolbar' },
      ui.deleteButton,
      h('span', { class: 'grow' }),
      h('div', { class: 'tool-group' }, ui.editButtons),
      h('span', { class: 'grow' }),
      ui.relockButton, ui.folderMapButton, ui.splitButton, ui.lockButton, ui.shareButton,
      // Карандаш не переносится на новую строку в одиночку.
      h('div', { class: 'tool-group tail' }, ui.moreButton, h('span', { class: 'sep tool-sep' }), ui.toolsButton)),
    ui.findBar,
    ui.panes,
    ui.context);

  mindMap = createMindMap({
    openNote: (id) => followLink(`note://${id}`),
    toggleSidebar,
    showAll: () => { mapScope = null; renderMap(); },
    close: () => setMode('notes').catch(fail),
  });
  canvasView = createCanvasView({ notes: () => state.notes, openNote: (id) => followLink(`note://${id}`), toggleSidebar, pickFiles });
  ui.peek.watch(mindMap.el);
  ui.peek.watch(canvasView.stage);

  // Состояние панели задаётся до первой отрисовки, чтобы при запуске она не анимировалась.
  ui.app = h('div', { class: 'layout', 'data-sidebar': String(app.settings.sidebar), 'data-mode': mode },
    sidebar, listPane, main, canvasView.list, canvasView.stage, mindMap.el, sideResizer(sidebar));
  if (app.settings.sideWidth) ui.app.style.setProperty('--side-user', `${app.settings.sideWidth}px`);
  document.body.append(ui.app);
}

// ================= клавиши и события =================

function shortcuts(e) {
  if (appLocked() || modalOpen() || ui.textDrag?.active()) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const typing = e.target.closest?.('input, textarea, [contenteditable="true"]');
  const done = () => { e.preventDefault(); e.stopPropagation(); };
  const go = (fn) => { done(); Promise.resolve(fn()).catch(fail); };
  // e.code не зависит от раскладки: сочетания работают и в русской.
  if (ctrl && !e.altKey) {
    if (e.code === 'KeyN') return go(e.shiftKey ? () => newFolder() : newNote);
    if (e.code === 'KeyF') return go(async () => { if (mode !== 'notes') await setMode('notes'); if (e.shiftKey || !editor) ui.search.focus(); else openFind(); });
    if (e.shiftKey && e.code === 'KeyK') return go(() => toggleMode('canvas'));
    if (e.shiftKey && e.code === 'KeyG') return go(toggleMap);
    if (['Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract'].includes(e.code) && e.shiftKey) {
      const at = SCALES.findIndex((v) => v >= app.settings.uiScale);
      const next = e.code === 'Digit0' ? 100 : SCALES[Math.max(0, Math.min(SCALES.length - 1, at + (e.code === 'Minus' || e.code === 'NumpadSubtract' ? -1 : 1)))];
      return go(() => app.setSettings({ uiScale: next }));
    }
    if (e.code === 'KeyK' && editor) return go(editLink);
    if (e.code === 'KeyP') return go(() => editor && window.print());
    if (e.code === 'KeyS') return go(flush);
    if (e.code === 'Backslash') return go(e.shiftKey ? toggleSplit : toggleSidebar);
    if (['Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract'].includes(e.code) && !e.shiftKey) {
      const size = e.code === 'Digit0' ? 16 : app.settings.fontSize + (e.code === 'Minus' || e.code === 'NumpadSubtract' ? -1 : 1);
      return go(() => app.setSettings({ fontSize: Math.max(13, Math.min(24, size)) }));
    }
  }
  if (ctrl && e.altKey && e.code === 'KeyT' && editor?.isEditable) return go(insertTable);
  if (ctrl && e.altKey && e.code === 'KeyF' && editor?.isEditable) return go(() => addFootnote(editor));
  if (typing || mode !== 'notes') return undefined;
  if (e.key === 'Delete' && state.selected.size) return go(() => deleteNotes([...state.selected]));
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const list = visibleNotes().filter((n) => n.id !== side?.id);
    const at = list.findIndex((n) => n.id === state.current);
    const next = list[Math.max(0, Math.min(list.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) {
      return go(async () => {
        rememberSearch(next.id);
        state.selected = new Set([next.id]);
        await openNote(next.id);
        scrollToNote(next.id);
        ui.list.querySelector(`[data-id="${next.id}"]`)?.focus({ preventScroll: true });
      });
    }
  }
  return undefined;
}

let idleTimer = 0;
function bumpIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (recording || document.querySelector('.backdrop:not(.closing) .modal.draw')) bumpIdle();
    else relockAll().catch(fail);
  }, IDLE_LOCK_MS);
}

async function onFocus() {
  if (document.querySelector('.modal.draw')) return; // перезагрузка заметки потеряла бы рисунок
  await flush();
  if (unsaved()) return;
  const snapshot = await api('refresh');
  if (snapshot.unchanged || unsaved()) return;
  // Шифрование включили на другом компьютере: нужен пароль.
  if (snapshot.vault?.sealed) { location.reload(); return; }
  const before = state.notes.get(state.current)?.modified;
  state.folders = snapshot.folders;
  state.notes = new Map(snapshot.notes.map((n) => [n.id, n]));
  app.lock = snapshot.lock;
  if (state.current && state.notes.get(state.current)?.modified !== before) await reload();
  await syncSide();
  renderAll();
}

function lock() {
  if (!app.hello.enabled || appLocked()) return;
  relockAll().catch(fail);
  verifyHello = lockApp(ui.app);
}

/** Вызывается оболочкой Windows. */
window.zametki = {
  /** Быстрая заметка появилась из другого окна. */
  async externalChange() {
    await flush();
    if (unsaved()) return;
    await resync();
    renderAll();
  },
  capture: (mode_) => { ui.peek?.hide(); if (app.settings.captureBlur) capture(mode_); },
  /** Крестик окна: программа остаётся в трее, поэтому всё набранное записывается заранее. */
  async hide() {
    if (!ui.app) { await os('hide'); return; }
    await os('closing');
    try {
      await stopRecording(true);
      await app.flush();
      if (settingsTimer) await saveSettings();
    } catch (e) {
      fail(e);
      dirty = true;
    }
    if (!app.settings.trayHint && !appLocked()) await trayHint();
    await os('hide');
  },
  /** Пункт «Новая заметка» в меню значка. */
  newNote: () => { if (ui.app && !appLocked() && !modalOpen()) newNote(); },
  lock: () => { ui.peek?.hide(); ui.textDrag?.cancel(); return ui.app && lock(); },
  unlockPrompt: () => { if (appLocked()) verifyHello?.(); },
  async close() {
    if (!ui.app) { await os('exit'); return; }
    await os('closing');
    if (document.querySelector('.modal.draw')) {
      await os('show');
      toast(L('Сначала сохраните или закройте рисунок'));
      return;
    }
    try {
      await stopRecording(true);
      await app.flush();
      if (settingsTimer) await saveSettings();
    } catch (e) {
      fail(e);
      dirty = true;
    }
    if (unsaved()) await os('show');
    if (unsaved() && !(await confirmDialog(L('Изменения не сохранены'), L('Последние правки записать не удалось. Всё равно закрыть программу?'), L('Закрыть без сохранения')))) return;
    await os('exit');
  },
};

/** При первом закрытии объясняет, куда делось окно. */
function trayHint() {
  app.setSettings({ trayHint: true });
  saveSettings();
  return new Promise((done) => {
    modal({
      title: L('Blank остаётся рядом'),
      body: h('p', {}, L('Окно свернётся в значок рядом с часами: быстрая заметка и программа всегда под рукой. Выйти совсем — правой кнопкой по значку, «Выход». Отключить это можно в настройках.')),
      actions: [{ label: L('Понятно'), primary: true }],
      onClose: done,
    });
  });
}

/** Один раз после первого запуска новой версии; за экраном Windows Hello ждёт разблокировки. */
function showNews() {
  if (appLocked() || app.settings.seenVersion === app.version) return;
  const releases = unseenNews(app.settings.seenVersion);
  app.setSettings({ seenVersion: app.version });
  saveSettings();
  if (releases.length) newsDialog(releases);
}

async function start() {
  const snapshot = await api('bootstrap');
  load(snapshot);
  darkQuery.addEventListener('change', applyTheme);
  // Файлы копируются как есть, поэтому копии не нужен пароль шифрования.
  keepBackup();
  if (sessionStorage.getItem('blank-restored')) {
    sessionStorage.removeItem('blank-restored');
    toast(L('Заметки восстановлены из копии'));
  }
  if (app.vault?.sealed) {
    applyTheme();
    vaultScreen(app.dataDir);
    requestAnimationFrame(() => os('ready').catch(() => {}));
    return;
  }
  app.hello = await os('hello', { action: 'status' }).catch(() => ({}));
  await loadDisk().catch(() => {});
  build();
  applyTheme();
  applyZoom();
  // Размытие включается раньше первой отрисовки заметок.
  if (app.hello.enabled) verifyHello = lockApp(ui.app, showNews);
  addEventListener('keydown', shortcuts, true);
  for (const type of ['keydown', 'pointerdown', 'pointermove', 'wheel']) addEventListener(type, bumpIdle, { passive: true, capture: true });
  addEventListener('focus', () => onFocus().catch(fail));
  addEventListener('blur', () => flush());
  // Брошенный мимо редактора файл не должен открыться вместо приложения.
  for (const type of ['dragover', 'drop']) addEventListener(type, (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  bumpIdle();
  await restoreOpen();
  if (snapshot.broken) toast(L`Не удалось прочитать файлов заметок: ${snapshot.broken}. Они не изменены.`);
  // После смены языка настройки открываются снова: видно, что переключилось.
  if (sessionStorage.getItem('blank-settings')) {
    sessionStorage.removeItem('blank-settings');
    if (!appLocked()) settingsDialog(app);
  }
  showNews();
  requestAnimationFrame(async () => {
    const ready = await os('ready').catch(() => ({}));
    applyHotkey().catch(fail);
    applyCapture();
    // Окно Windows Hello открывается поверх уже видимого приложения; из трея — когда окно откроют.
    if (!ready.hidden) verifyHello?.();
  });
}

start().catch((e) => {
  document.body.append(h('pre', { class: 'fatal' }, L`Не удалось запустить: ${e.message}`));
  os('ready').catch(() => {});
});
