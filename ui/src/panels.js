// Диалоги: настройки, пароль, ссылки, смарт-папки, все вложения.
import { L, lang } from './i18n.js';
import { newsDialog } from './whatsnew.js';
import { aboutDialog, soonButton } from './about.js';
import { backupSection } from './backup.js';
import { assetName } from './editor.js';
import { ACCENTS, isDarkTheme } from './theme.js';
import { disableVaultDialog, enableVaultDialog } from './security.js';
import { diskSection } from './disk.js';
import { api, closeMenu, confirmDialog, drawer, fail, formatSize, h, icon, modal, os, popover, stepper, toast } from './ui.js';

const TEXT_SIZES = [13, 14, 15, 16, 17, 18, 20, 22, 24];
const SCALES = [75, 80, 90, 100, 110, 125, 150, 175];

const keyNames = { control: 'Ctrl', alt: 'Alt', shift: 'Shift', super: 'Win' };
const showKeys = (keys) => keys.split('+').map((k) => keyNames[k] || k.replace(/^(Key|Digit)/, '').replace('Space', L('Пробел'))).join(' + ');

/** Кнопка, которая запоминает нажатое сочетание для быстрой заметки. */
function keyRecorder(app) {
  const s = app.settings;
  const button = h('button', { type: 'button', class: 'btn keycap', title: L('Нажмите, чтобы задать другое сочетание') }, showKeys(s.quickKey));
  const stop = () => {
    if (!button.hasAttribute('data-recording')) return;
    button.removeAttribute('data-recording');
    button.textContent = showKeys(s.quickKey);
    app.applyHotkey().catch(fail);
  };
  button.addEventListener('click', (e) => {
    e.preventDefault();
    button.setAttribute('data-recording', '');
    button.textContent = L('Нажмите сочетание…');
    // Пока записываем, старое сочетание не должно открывать окно заметки.
    app.applyHotkey(s.quickKey, false).catch(() => {});
  });
  button.addEventListener('blur', stop);
  button.addEventListener('keydown', async (e) => {
    if (!button.hasAttribute('data-recording')) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { stop(); return; }
    if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(e.key)) return;
    const mods = [e.ctrlKey && 'control', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'super'].filter(Boolean);
    if (!/^F\d+$/.test(e.code) && !mods.some((m) => m !== 'shift')) { toast(L('Добавьте Ctrl, Alt или Win')); return; }
    const combo = [...mods, e.code].join('+');
    button.removeAttribute('data-recording');
    try {
      await app.applyHotkey(combo, true);
      app.setSettings({ quickKey: combo, quickNote: true });
      button.closest('.modal').querySelector('[data-quick]').checked = true;
    } catch (err) {
      fail(err);
      app.applyHotkey().catch(() => {});
    }
    button.textContent = showKeys(s.quickKey);
  });
  return button;
}


const row = (label, control, hint) => h(control.matches('input') ? 'label' : 'div', { class: 'setting' },
  h('span', {}, label, hint ? h('small', {}, hint) : null), control);

function toggle(value, onchange) {
  return h('input', { type: 'checkbox', class: 'switch', checked: value, onchange: (e) => onchange(e.target.checked) });
}

/** Трей и запуск вместе с Windows. */
function startupSection(app) {
  const autostart = toggle(false, (on) => os('autostart', { action: 'set', on: on ? 1 : 0 })
    .then((r) => { autostart.checked = r.on; })
    .catch((e) => { autostart.checked = !on; fail(e); }));
  os('autostart', { action: 'get' }).then((r) => { autostart.checked = Boolean(r.on); }).catch(() => {});
  return [h('h3', {}, L('Запуск и трей')),
    row(L('Запускать вместе с Windows'), autostart, L('Blank сразу свернётся в трей, окно не появится')),
    row(L('Сворачивать в трей при закрытии'), toggle(app.settings.closeToTray !== false, (v) => app.setSettings({ closeToTray: v })),
      L('Выйти можно через значок рядом с часами'))];
}

/** Какие кнопки показывать на панели инструментов. tools — [ключ, значок, подпись]. */
export function toolsDialog(app, tools, apply, anchor) {
  const hidden = () => new Set(app.settings.hiddenTools || []);
  const boxes = [];
  const rows = tools.map(([key, name, label]) => {
    const box = toggle(!hidden().has(key), (on) => {
      const next = hidden();
      if (on) next.delete(key);
      else next.add(key);
      app.setSettings({ hiddenTools: [...next] });
      apply();
    });
    box.setAttribute('aria-label', label);
    boxes.push(box);
    return h('label', { class: 'setting tool-row', 'data-tool': key }, h('span', { class: 'tool-name' }, icon(name, 17), label), box);
  });
  const all = () => {
    app.setSettings({ hiddenTools: [] });
    for (const box of boxes) box.checked = true;
    apply();
  };
  // Не окно поверх всего, а меню у кнопки: панель остаётся на виду, и видно, как меняются инструменты.
  const el = popover(h('div', { class: 'tools-panel', role: 'dialog', 'aria-label': L('Панель инструментов') },
    h('h2', {}, L('Панель инструментов')),
    h('p', { class: 'hint' }, L('Выключенные кнопки исчезают с панели. Сочетания клавиш и меню работают как прежде.')),
    h('div', { class: 'tool-list' }, rows),
    h('footer', {},
      h('button', { type: 'button', class: 'btn small', onclick: all }, L('Вернуть все')),
      h('button', { type: 'button', class: 'btn small primary', onclick: closeMenu }, L('Готово')))), anchor);
  // Всегда под кнопкой, чтобы не заслонять панель: длинный список прокручивается.
  const list = el.querySelector('.tool-list');
  const r = anchor.getBoundingClientRect();
  list.style.maxHeight = `${Math.max(90, innerHeight - r.bottom - 16 - (el.offsetHeight - list.offsetHeight))}px`;
  el.style.top = `${Math.max(8, Math.min(r.bottom + 8, innerHeight - el.offsetHeight - 8))}px`;
  el.style.transformOrigin = `${parseFloat(el.style.transformOrigin)}px 0px`;
}

function segmented(options, value, onchange) {
  const box = h('div', { class: 'segmented' });
  for (const [v, label] of options) {
    box.append(h('button', {
      type: 'button',
      class: v === value ? 'on' : '',
      onclick: (e) => {
        e.preventDefault();
        [...box.children].forEach((c) => c.classList.toggle('on', c === e.currentTarget));
        onchange(v);
      },
    }, label));
  }
  return box;
}

export function settingsDialog(app) {
  const s = app.settings;
  const set = (patch) => app.setSettings(patch);
  const swatches = h('div', { class: 'swatches' });
  const preset = (c) => ACCENTS.some(([, v]) => v === c);
  let mine = s.customAccent || (preset(s.accent) ? '' : s.accent);
  const choose = (c) => {
    // Свой цвет, выбранный в прошлых версиях, запоминаем перед тем, как его сменить.
    set({ accent: c, ...(mine ? { customAccent: mine } : {}) });
    swatches.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('on', b.dataset.c === c));
  };
  const own = h('button', { type: 'button', class: 'swatch mine', title: L('Мой цвет'), 'aria-label': L('Мой цвет'), onclick: (e) => { e.preventDefault(); choose(mine); } });
  const showOwn = () => {
    own.hidden = !mine;
    own.style.setProperty('--c', mine);
    own.dataset.c = mine;
    own.classList.toggle('on', mine === app.settings.accent);
  };
  const custom = h('input', { type: 'color', class: 'color', value: mine || s.accent, title: L('Свой цвет'), oninput: (e) => { mine = e.target.value; showOwn(); choose(mine); } });
  swatches.append(...ACCENTS.map(([name, c]) => h('button', {
    type: 'button', class: `swatch${s.accent === c ? ' on' : ''}`, style: `--c:${c}`, 'data-c': c, title: name,
    onclick: (e) => { e.preventDefault(); choose(c); },
  })), own, custom);
  showOwn();

  const button = (label, action) => h('button', { type: 'button', class: 'btn', onclick: () => Promise.resolve(action()).catch(fail) }, label);

  // Тема: одна круглая кнопка. Что на ней светится (солнце или луна), решают стили по текущей теме.
  // Темноту берём из настроек: сама перекраска идёт с переходом и наступает кадром позже.
  const isDark = () => isDarkTheme(s, matchMedia('(prefers-color-scheme: dark)').matches);
  const label = () => (isDark() ? L('Тёмная тема. Нажмите, чтобы включить светлую') : L('Светлая тема. Нажмите, чтобы включить тёмную'));
  const retitle = () => {
    orb.title = label();
    orb.setAttribute('aria-label', label());
  };
  const follow = toggle(s.theme === 'system', (on) => {
    set({ theme: on ? 'system' : isDark() ? 'dark' : 'light' });
    retitle();
  });
  const orb = h('button', {
    type: 'button', class: 'theme-orb', title: label(), 'aria-label': label(),
    onclick: () => {
      set({ theme: isDark() ? 'light' : 'dark' });
      follow.checked = false;
      retitle();
    },
  }, h('span', { class: 'orb-face' }, h('span', { class: 'orb-sun' }, icon('sun', 18)), h('span', { class: 'orb-moon' }, icon('moon', 18))));

  // Windows Hello включается и выключается только после подтверждения владельца.
  const hello = toggle(app.hello.enabled, async (on) => {
    hello.disabled = true;
    try {
      const r = await os('hello', { action: on ? 'enable' : 'disable' });
      if (!r.ok) throw new Error(L('Windows Hello не подтвердил личность'));
      app.hello.enabled = on;
    } catch (e) {
      hello.checked = !on;
      fail(e);
    }
    hello.disabled = false;
  });
  hello.disabled = !app.hello.available && !app.hello.enabled;

  const vault = toggle(app.vault.enabled, async (on) => {
    await app.flush();
    const done = await (on ? enableVaultDialog() : disableVaultDialog());
    if (done) app.vault.enabled = on;
    else vault.checked = !on;
  });

  const quick = toggle(s.quickNote, (quickNote) => set({ quickNote }));
  quick.setAttribute('data-quick', '');

  modal({
    title: L('Настройки'),
    wide: true,
    body: [
      h('h3', {}, L('Оформление')),
      row(L('Язык'), segmented([['ru', 'Русский'], ['en', 'English']], lang, (next) => app.setLanguage(next).catch(fail))),
      row(L('Тема'), orb),
      row(L('Тема как в Windows'), follow),
      row(L('Цветовой акцент'), swatches),
      row(L('Масштаб интерфейса'), stepper(SCALES, s.uiScale, (v) => `${v}%`, (uiScale) => set({ uiScale }), L('Масштаб'))),
      row(L('Размер текста заметок'), stepper(TEXT_SIZES, s.fontSize, (v) => `${v}`, (fontSize) => set({ fontSize }), L('Размер текста'))),
      h('h3', {}, L('Заметки')),
      row(L('Новая заметка начинается с'), segmented([['title', L('Названия')], ['body', L('Обычного текста')]], s.newStyle, (newStyle) => set({ newStyle }))),
      row(L('Отмеченные пункты — вниз списка'), toggle(s.sortChecked, (sortChecked) => set({ sortChecked }))),
      row(L('Группировать по дате'), toggle(s.groupByDate, (groupByDate) => set({ groupByDate }))),
      h('h3', {}, L('Быстрая заметка')),
      row(L('Окно поверх любой программы'), quick, L('Работает, пока Blank запущен, даже свёрнутый')),
      row(L('Сочетание клавиш'), keyRecorder(app)),
      h('h3', {}, L('Данные')),
      h('p', { class: 'path' }, app.dataDir),
      h('div', { class: 'buttons' },
        button(L('Открыть папку'), () => os('reveal')),
        button(L('Перенести…'), async () => {
          await app.flush();
          if ((await os('data-dir')).changed) location.reload();
        }),
        button(L('Импорт из файлов…'), () => app.importFiles())),
      row(L('Экспорт всех заметок'), h('span', { class: 'buttons' },
        button('HTML', () => app.exportAll('html')),
        button('Word', () => app.exportAll('docx')),
        button('Markdown', () => app.exportAll('md')),
        button('TXT', () => app.exportAll('txt'))), L('Одним ZIP-архивом, с папками и вложениями. Заметки под паролем не выгружаются')),
      h('p', { class: 'hint' }, L('Для синхронизации между компьютерами перенесите папку в OneDrive, Яндекс Диск или Dropbox.')),
      backupSection(app),
      diskSection(),
      startupSection(app),
      h('h3', {}, L('Защита')),
      row(L('Вход через Windows Hello'), hello, app.hello.available
        ? L('Без подтверждения приложение не откроется, а заметки будут размыты')
        : L('Windows Hello на этом компьютере не настроен')),
      row(L('Размывать при снимке экрана'), toggle(s.captureBlur, (captureBlur) => set({ captureBlur })), L('PrtScn и Win+Shift+S: список заметок размывается')),
      row(L('Шифровать заметки на диске'), vault, L('Файлы нельзя прочитать вне приложения')),
      h('div', { class: 'buttons' },
        app.lock.hasPassword
          ? button(L('Сменить пароль заметок…'), () => changePasswordDialog())
          : button(L('Задать пароль заметок…'), () => newPasswordDialog(app))),
      h('h3', {}, L('О программе')),
      row(`Blank ${app.version}`, soonButton(L('Обновить'))),
      h('div', { class: 'buttons' },
        h('button', { type: 'button', class: 'btn news-open', onclick: () => newsDialog() }, L('Что нового')),
        h('button', { type: 'button', class: 'btn about-open', onclick: () => aboutDialog(app) }, L('Сведения и лицензии'))),
      hotkeyList(),
    ],
  });
}

/** Список горячих клавиш свёрнут: стрелка у заголовка показывает и прячет его. */
function hotkeyList() {
  const list = h('dl', { class: 'keys' }, [
    ['Ctrl+N', L('новая заметка')], ['Ctrl+Shift+N', L('новая папка')], ['Ctrl+F', L('найти в заметке')], ['Ctrl+Shift+F', L('поиск по всем')],
    ['Ctrl+Shift+T / H / J / B', L('название, заголовок, подзаголовок, текст')], ['Ctrl+Shift+M', L('моноширинный')],
    ['Ctrl+Shift+L', L('чек-лист')], ['Ctrl+Shift+U', L('отметить пункт')], ['Ctrl+Shift+7 / 8 / 9', L('маркеры, тире, нумерация')],
    ['Ctrl+B / I / U', L('жирный, курсив, подчёркнутый')], ['Ctrl+K', L('ссылка')], ['>>', L('ссылка на заметку')], ['Ctrl+Alt+T', L('таблица')], ['Ctrl+Alt+F', L('сноска')],
    ['Ctrl+\\', L('боковая панель')], ['Ctrl+Shift+\\', L('две заметки рядом')], ['Ctrl+P', L('печать и PDF')], ['Ctrl+Shift+K', L('холсты')], ['Ctrl+Shift+G', L('карта заметок')],
    ['Ctrl + / −', L('размер текста')], ['Ctrl+Shift + / −', L('масштаб интерфейса')],
  ].map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  return drawer(L('Горячие клавиши'), list, 'hotkey-list');
}

function passwordField(placeholder) {
  return h('input', { class: 'field', type: 'password', placeholder, autocomplete: 'off' });
}

export function newPasswordDialog(app) {
  return new Promise((resolve) => {
    let ok = false;
    const a = passwordField(L('Пароль (от 4 символов)'));
    const b = passwordField(L('Повторите пароль'));
    modal({
      title: L('Пароль для заметок'),
      body: [h('p', {}, L('Один пароль для всех заблокированных заметок. Восстановить его нельзя: забытый пароль означает потерю этих заметок.')), a, b],
      actions: [{ label: L('Отмена') }, {
        label: L('Задать'),
        primary: true,
        action: async () => {
          if (a.value !== b.value) { toast(L('Пароли не совпадают')); return false; }
          await api('lock/set', { password: a.value });
          app.lock.hasPassword = app.lock.unlocked = true;
          ok = true;
          return true;
        },
      }],
      onClose: () => resolve(ok),
    });
  });
}

export function unlockDialog(app) {
  return new Promise((resolve) => {
    let ok = false;
    const input = passwordField(L('Пароль'));
    modal({
      title: L('Разблокировать заметки'),
      body: input,
      actions: [{ label: L('Отмена') }, {
        label: L('Разблокировать'),
        primary: true,
        action: async () => {
          await api('lock/unlock', { password: input.value });
          app.lock.unlocked = true;
          ok = true;
        },
      }],
      onClose: () => resolve(ok),
    });
  });
}

function changePasswordDialog() {
  const old = passwordField(L('Текущий пароль'));
  const a = passwordField(L('Новый пароль'));
  const b = passwordField(L('Повторите новый пароль'));
  modal({
    title: L('Смена пароля'),
    body: [old, a, b],
    actions: [{ label: L('Отмена') }, {
      label: L('Сменить'),
      primary: true,
      action: async () => {
        if (a.value !== b.value) { toast(L('Пароли не совпадают')); return false; }
        await api('lock/change', { old: old.value, new: a.value });
        toast(L('Пароль изменён'));
        return true;
      },
    }],
  });
}

export function linkDialog(initial, needText) {
  return new Promise((resolve) => {
    let result = null;
    const url = h('input', { class: 'field', value: initial || '', placeholder: 'https://…', spellcheck: 'false' });
    const text = needText ? h('input', { class: 'field', placeholder: L('Текст ссылки (необязательно)') }) : null;
    modal({
      title: L('Ссылка'),
      body: [url, text],
      actions: [
        initial ? { label: L('Убрать ссылку'), danger: true, action: () => { result = { remove: true }; } } : { label: L('Отмена') },
        {
          label: L('Готово'),
          primary: true,
          action: () => {
            let href = url.value.trim();
            if (!href) return true;
            if (/^[\w.+-]+@[\w-]+\.[\w.]+$/.test(href)) href = `mailto:${href}`;
            else if (!/^[a-z][\w+.-]*:/i.test(href)) href = `https://${href}`;
            if (!/^(https?|mailto|note):/i.test(href)) { toast(L('Поддерживаются только веб-ссылки и адреса почты')); return false; }
            result = { href, text: text?.value.trim() };
            return true;
          },
        },
      ],
      onClose: () => resolve(result),
    });
  });
}

export function pickNoteDialog(notes, currentId) {
  return new Promise((resolve) => {
    let chosen = null;
    let close;
    const list = h('div', { class: 'picker' });
    const input = h('input', { class: 'field', placeholder: L('Название заметки') });
    const draw = () => {
      const q = input.value.toLowerCase();
      list.replaceChildren(...notes
        .filter((n) => n.id !== currentId && !n.deleted && n.title && n.title.toLowerCase().includes(q))
        .sort((a, b) => b.modified - a.modified)
        .slice(0, 50)
        .map((n) => h('button', { type: 'button', class: 'mi', onclick: () => { chosen = n; close(); } }, icon('notes', 16), h('span', {}, n.title))));
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); list.firstChild?.click(); } });
    draw();
    ({ close } = modal({ title: L('Ссылка на заметку'), body: [input, list], onClose: () => resolve(chosen) }));
  });
}

export function smartFolderDialog(allTags, folder) {
  return new Promise((resolve) => {
    let result = null;
    const chosen = new Set(folder?.tags || []);
    let matchAll = Boolean(folder?.match_all);
    const name = h('input', { class: 'field', value: folder?.name || '', placeholder: L('Название смарт-папки') });
    const chips = h('div', { class: 'chips' }, [...new Set([...allTags, ...chosen])].map((t) => h('button', {
      type: 'button',
      class: `chip${chosen.has(t) ? ' on' : ''}`,
      onclick: (e) => {
        chosen.has(t) ? chosen.delete(t) : chosen.add(t);
        e.currentTarget.classList.toggle('on');
      },
    }, `#${t}`)));
    modal({
      title: folder ? L('Смарт-папка') : L('Новая смарт-папка'),
      body: [
        name,
        allTags.length ? chips : h('p', { class: 'hint' }, L('Сначала добавьте в заметки теги, например #работа.')),
        row(L('Нужны все выбранные теги'), toggle(matchAll, (v) => { matchAll = v; })),
      ],
      actions: [{ label: L('Отмена') }, {
        label: L('Готово'),
        primary: true,
        action: () => {
          if (!name.value.trim() || !chosen.size) { toast(L('Нужны название и хотя бы один тег')); return false; }
          result = { name: name.value.trim(), tags: [...chosen], match_all: matchAll };
          return true;
        },
      }],
      onClose: () => resolve(result),
    });
  });
}

export function attachmentsDialog(notes, openNote) {
  const groups = [[L('Фото и рисунки'), ['image', 'drawing']], [L('Файлы'), ['file']], [L('Аудио и видео'), ['audio', 'video']], [L('Ссылки'), ['link']]];
  const all = notes.filter((n) => !n.deleted && !n.locked).sort((a, b) => b.modified - a.modified)
    .flatMap((n) => n.items.map((item) => ({ ...item, note: n })));
  const grid = h('div', { class: 'att-grid' });
  let close;
  const show = (kinds) => {
    const items = all.filter((i) => kinds.includes(i.kind));
    grid.replaceChildren(...items.map((i) => h('button', {
      type: 'button',
      class: 'att-card',
      title: L`Открыть заметку «${i.note.title}»`,
      onclick: () => { close(); openNote(i.note.id); },
    },
    (i.kind === 'image' || i.kind === 'drawing') && assetName(i.src)
      ? h('img', { src: i.src, loading: 'lazy', alt: '' })
      : h('div', { class: 'att-icon' }, icon(i.kind === 'link' ? 'link' : i.kind === 'file' ? 'file' : 'mic', 28)),
    h('b', {}, i.name || (i.kind === 'link' ? i.src : i.note.title) || L('Без названия')),
    h('span', {}, i.note.title))));
    if (!items.length) grid.append(h('p', { class: 'hint' }, L('Здесь пока пусто.')));
  };
  const tabs = segmented(groups.map(([label], i) => [i, label]), 0, (i) => show(groups[i][1]));
  show(groups[0][1]);
  ({ close } = modal({ title: L('Все вложения'), wide: true, body: [tabs, grid] }));
}

export { confirmDialog, formatSize };
