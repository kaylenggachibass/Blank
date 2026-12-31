// Яндекс Диск: подключение и выбор файлов, которые копируются в заметку. Сеть и ключ — в ядре (yadisk.rs).
import { L, fromCore, lang } from './i18n.js';
import { api, fail, formatSize, h, icon, iconButton, menu, modal, os, toast } from './ui.js';

const MAX_FILE = 200 * 1024 * 1024;
const ROOT = 'disk:/';
let connected = false;

export async function loadDisk() {
  connected = Boolean((await api('disk', { action: 'status' })).connected);
}

// ---------- откуда взять файл ----------

const sources = (pick, add) => [
  { label: L('С компьютера'), icon: 'monitor', action: async () => add(await pick()) },
  { label: L('С Яндекс Диска'), icon: 'yadisk', action: async () => add(await diskPicker()) },
];

/** «Фото или файл»: с компьютера, а если подключён Диск, то меню растёт из кнопки и предлагает оба места. */
export function attach(anchor, pick, add) {
  if (!connected) return pick().then(add);
  menu(sources(pick, add), anchor);
}

/** То же строкой контекстного меню: с подключённым Диском у неё появляется подменю. */
export const attachItem = (label, pick, add) => (connected
  ? { label, icon: 'clip', sub: sources(pick, add) }
  : { label, icon: 'clip', action: async () => add(await pick()) });

// ---------- настройки ----------

export function diskSection() {
  const host = h('div', { class: 'setting disk-setting' });
  const button = (text, onclick, extra = '') => h('button', { type: 'button', class: `btn ${extra}`, onclick: () => Promise.resolve(onclick()).catch(fail) }, text);
  const paint = () => host.replaceChildren(
    h('span', {}, connected ? L('Диск подключён') : L('Файлы с Диска в заметки'),
      h('small', {}, connected ? L('Кнопка «Фото или файл» предлагает взять файл и с Диска') : L('Blank только читает файлы: на Диске ничего не меняется'))),
    connected
      ? button(L('Отключить'), async () => {
        await api('disk', { action: 'disconnect' });
        connected = false;
        paint();
      }, 'disk-off')
      : button(L('Подключить'), () => connectDialog(paint), 'disk-on'));
  paint();
  loadDisk().then(paint).catch(() => {});
  return [h('h3', { class: 'yadisk-title' }, icon('yadisk', 20), L('Яндекс Диск')), host, h('p', { class: 'hint' }, L('Работает с API Яндекс Диска.'))];
}

/** Вход в Яндекс в браузере. Обычно Blank узнаёт о нём сам; иначе принимает код, показанный Яндексом. */
async function connectDialog(done) {
  let attempt = await api('disk', { action: 'connect', lang });
  let finished = false;
  let timer = 0;
  const browse = () => os('open-url', { url: attempt.url });
  const input = h('input', { class: 'field', autocomplete: 'off', spellcheck: 'false', placeholder: L('Код из браузера'), 'aria-label': L('Код из браузера') });
  const text = h('p', {}, attempt.manual
    ? L('В браузере войдите в Яндекс и разрешите доступ, а код, который он покажет, введите здесь.')
    : L('В браузере войдите в Яндекс и нажмите «Разрешить». Blank подключится сам.'));
  const problem = h('p', { class: 'hint disk-problem', role: 'alert' });
  let dialog = null;
  const finish = () => {
    if (finished) return;
    finished = true;
    connected = true;
    toast(L('Яндекс Диск подключён'));
    done();
    dialog.close();
  };
  dialog = modal({
    title: h('span', { class: 'yadisk-title' }, icon('yadisk', 22), L('Подключение Яндекс Диска')),
    body: [text, attempt.manual ? null : h('p', { class: 'hint' }, L('Если вместо этого Яндекс покажет код, введите его здесь:')), input, problem],
    actions: [
      {
        label: L('Открыть браузер снова'),
        action: async () => {
          attempt = await api('disk', { action: 'connect', lang });
          problem.textContent = '';
          await browse();
          return false;
        },
      },
      {
        label: L('Подключить'),
        primary: true,
        action: async () => {
          await api('disk', { action: 'code', code: input.value });
          finish();
          return false;
        },
      },
    ],
    onClose: () => {
      clearInterval(timer);
      if (!finished) api('disk', { action: 'cancel' }).catch(() => {});
    },
  });
  timer = setInterval(async () => {
    const status = await api('disk', { action: 'status' }).catch(() => null);
    if (!status || finished) return;
    if (status.error) problem.textContent = fromCore(status.error);
    else if (status.connected) finish();
  }, 700);
  await browse();
}

// ---------- выбор файлов ----------

async function download(path, signal) {
  const res = await fetch('/api/disk', { method: 'POST', body: JSON.stringify({ action: 'file', path }), signal });
  if (res.ok) return res.blob();
  const answer = await res.json().catch(() => ({}));
  throw new Error(answer.error || L`Ошибка ${res.status}`);
}

/** Окно с папками Диска. Отдаёт скачанные файлы (пустой список, если окно закрыли). */
export function diskPicker() {
  return new Promise((resolve) => {
    const chosen = new Map();
    const stop = new AbortController();
    let folder = ROOT;
    let turn = 0;
    let result = [];
    let add = null;

    const back = iconButton('left', L('Назад'), () => open(parent(folder)), 'small disk-back');
    const crumbs = h('nav', { class: 'disk-crumbs', 'aria-label': L('Путь') });
    const list = h('div', { class: 'disk-list' });
    const progress = h('p', { class: 'hint disk-progress', role: 'status' });

    const parent = (path) => {
      const cut = path.slice(0, path.lastIndexOf('/'));
      return cut.length > ROOT.length - 1 ? cut : ROOT;
    };

    const count = () => {
      add.textContent = chosen.size ? L`Добавить (${chosen.size})` : L('Добавить');
      add.disabled = !chosen.size;
    };

    const path = () => {
      back.disabled = folder === ROOT;
      const names = folder.slice(ROOT.length).split('/').filter(Boolean);
      const crumb = (name, to) => h('button', { type: 'button', onclick: () => open(to) }, name);
      crumbs.replaceChildren(...[crumb(L('Диск'), ROOT), ...names.map((name, i) => crumb(name, ROOT + names.slice(0, i + 1).join('/')))]
        .flatMap((el, i) => (i ? [icon('right', 13), el] : [el])));
      crumbs.scrollLeft = crumbs.scrollWidth;
    };

    const kind = (item) => (item.mime.startsWith('image/') ? 'image' : 'file');
    const name = (item) => h('span', { class: 'disk-name' }, item.name);
    const tick = () => h('span', { class: 'disk-tick' }, icon('check', 12));

    // Папка открывается, файл отмечается.
    const entry = (item, cls, ...content) => {
      const big = !item.dir && item.size > MAX_FILE;
      const el = h('button', {
        type: 'button',
        class: cls,
        title: big ? L`«${item.name}» больше 200 МБ` : item.name,
        'aria-pressed': item.dir ? null : String(chosen.has(item.path)),
        disabled: big,
      }, ...content);
      el.addEventListener('click', () => {
        if (item.dir) { open(item.path); return; }
        if (!chosen.delete(item.path)) chosen.set(item.path, item);
        el.setAttribute('aria-pressed', String(chosen.has(item.path)));
        const mark = el.querySelector('.disk-tick');
        mark.classList.remove('poke');
        void mark.offsetWidth; // повторный щелчок проигрывает движение заново
        mark.classList.add('poke');
        count();
      });
      return el;
    };

    const row = (item) => entry(item, `disk-row${item.dir ? ' dir' : ''}`,
      icon(item.dir ? 'folder' : kind(item), 17),
      name(item),
      h('span', { class: 'disk-size' }, item.dir ? '' : formatSize(item.size)),
      item.dir ? icon('right', 15) : tick());

    // Плитка с миниатюрой — для всего, что Яндекс умеет показать картинкой.
    const tile = (item) => {
      const img = h('img', { src: `/api/disk/preview?path=${encodeURIComponent(item.path)}`, alt: '', loading: 'lazy', draggable: 'false' });
      img.addEventListener('error', () => img.replaceWith(icon(kind(item), 28)));
      return entry(item, 'disk-tile',
        h('span', { class: 'disk-thumb' }, img, tick()),
        name(item),
        h('span', { class: 'disk-size' }, formatSize(item.size)));
    };

    // Сначала папки, потом плитки, потом остальные файлы; следующие страницы дописываются в свои группы.
    let groups = null;
    const lay = (items) => items.forEach((item) => {
      if (item.dir) groups.folders.append(row(item));
      else if (item.preview) groups.tiles.append(tile(item));
      else groups.files.append(row(item));
    });

    const note = (text, ...more) => h('div', { class: 'disk-note' }, h('p', {}, text), more);

    const load = async (offset, mine) => {
      try {
        const data = await api('disk', { action: 'list', path: folder, offset });
        if (mine !== turn) return;
        if (!offset) {
          groups = { folders: h('div', { class: 'disk-group' }), tiles: h('div', { class: 'disk-tiles' }), files: h('div', { class: 'disk-group' }) };
          list.replaceChildren(groups.folders, groups.tiles, groups.files);
        }
        list.querySelector('.disk-more')?.remove();
        lay(data.items);
        if (data.next !== null) {
          const more = h('button', { type: 'button', class: 'btn small disk-more' }, L('Показать ещё'));
          more.addEventListener('click', () => { more.disabled = true; load(data.next, mine); });
          list.append(more);
        } else if (!list.querySelector('.disk-row, .disk-tile')) list.append(note(L('Здесь пусто')));
      } catch (e) {
        if (mine !== turn) return;
        list.querySelector('.disk-more')?.remove();
        const again = h('button', { type: 'button', class: 'btn small', onclick: () => open(folder) }, L('Повторить'));
        list[offset ? 'append' : 'replaceChildren'](note(fromCore(e.message), again));
        // Вход мог устареть: настройки и меню должны это знать.
        loadDisk().catch(() => {});
      }
    };

    const open = (to) => {
      folder = to;
      turn += 1;
      path();
      list.replaceChildren(note(L('Загружаю…')));
      list.scrollTop = 0;
      load(0, turn);
    };

    const dialog = modal({
      title: h('span', { class: 'yadisk-title' }, icon('yadisk', 22), L('Яндекс Диск')),
      wide: true,
      body: [h('div', { class: 'disk-path' }, back, crumbs), list, progress],
      actions: [
        { label: L('Отмена') },
        {
          label: L('Добавить'),
          primary: true,
          action: async () => {
            if (!chosen.size) return false;
            add.disabled = true;
            list.inert = true;
            try {
              const files = [];
              for (const item of chosen.values()) {
                progress.textContent = L`Скачиваю ${files.length + 1} из ${chosen.size}…`;
                const data = await download(item.path, stop.signal);
                files.push(new window.File([data], item.name, { type: item.mime }));
              }
              result = files;
            } catch (e) {
              if (stop.signal.aborted) return false;
              progress.textContent = '';
              list.inert = false;
              count();
              throw e;
            }
            return true;
          },
        },
      ],
      onClose: () => {
        stop.abort();
        resolve(result);
      },
    });
    add = dialog.el.querySelector('footer .btn.primary');
    count();
    open(ROOT);
  });
}
