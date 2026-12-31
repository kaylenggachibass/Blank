// Резервная копия: раз в день всё хранилище складывается в ZIP-архив, и из него же восстанавливается.
import { L, locale } from './i18n.js';
import { fail, formatSize, h, modal, os, toast } from './ui.js';

const two = (n) => String(n).padStart(2, '0');

/** Местные дата и время для имени файла: оболочке взять их неоткуда. */
function stamp(time) {
  const d = new Date();
  const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return time ? `${date}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}` : date;
}

const when = (ms) => new Date(ms).toLocaleString(locale, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const call = (action, body = '') => os('backup', { action, date: stamp(action === 'restore') }, body);

/** Копия делается первой за день: вскоре после запуска, а если программу не закрывали — на следующий день. */
export function keepBackup() {
  let warned = false;
  const run = () => call('daily').catch((e) => {
    if (!warned) fail(e);
    warned = true;
  });
  setTimeout(run, 2000);
  setInterval(run, 15 * 60 * 1000);
}

/** Что-то только что закрыли паролем: в прежней копии оно открыто, поэтому копия сразу делается заново. */
export const refreshBackup = () => call('refresh').then((s) => {
  if (s.refreshed) toast(L('Резервная копия сделана заново — уже с паролем'));
}).catch(fail);

/** Раздел настроек. */
export function backupSection(app) {
  const info = h('small', { class: 'backup-info' }, '\u00a0');
  const folder = h('p', { class: 'path backup-path' });
  const paint = (s) => {
    folder.textContent = s.dir;
    info.textContent = s.last ? `${when(s.last.created)}, ${formatSize(s.last.size)}` : L('Копии пока нет');
  };
  const button = (label, extra, action) => h('button', { type: 'button', class: `btn ${extra}`, onclick: () => Promise.resolve(action()).catch(fail) }, label);
  const now = button(L('Сделать сейчас'), 'backup-now', async () => {
    now.disabled = true;
    try {
      await app.flush();
      paint(await call('now'));
      toast(L('Резервная копия сделана'));
    } finally {
      now.disabled = false;
    }
  });
  call('status').then(paint).catch(fail);
  return [
    h('h3', {}, L('Резервная копия')),
    h('p', { class: 'hint' }, L('Каждый день при первом запуске все заметки с вложениями складываются в один ZIP-архив, а прежний удаляется, как только новый проверен. Зашифрованные заметки лежат в нём зашифрованными: пароль понадобится при восстановлении, в том числе на другом компьютере.')),
    h('div', { class: 'setting' }, h('span', {}, L('Последняя копия'), info), now),
    folder,
    h('div', { class: 'buttons' },
      button(L('Открыть папку'), 'backup-open', () => call('open')),
      button(L('Другая папка…'), 'backup-folder', () => call('folder').then(paint)),
      button(L('Восстановить из копии…'), 'backup-restore', () => restoreDialog(app))),
  ];
}

async function restoreDialog(app) {
  const found = await call('pick');
  if (!found.picked) return;
  const password = found.encrypted
    ? h('input', { class: 'field', type: 'password', placeholder: L('Пароль шифрования из копии'), 'aria-label': L('Пароль шифрования из копии'), autocomplete: 'off' })
    : null;
  const progress = h('p', { class: 'hint', role: 'status' });
  let busy = false;
  modal({
    title: L('Восстановить из копии?'),
    body: [
      h('p', {}, L`Копия от ${when(found.created)}. Заметок и холстов в ней: ${found.notes}.`),
      h('p', {}, L('Всё, что есть в Blank сейчас, заменится содержимым копии. Нынешнее состояние перед этим сохранится отдельным архивом в папке копий.')),
      password,
      progress,
    ],
    actions: [{ label: L('Отмена') }, {
      label: L('Восстановить'),
      primary: true,
      action: async () => {
        if (busy) return false;
        busy = true;
        progress.textContent = L('Восстанавливаю…');
        try {
          // Открытые заметки не должны записаться поверх восстановленных.
          await app.freeze();
          await call('restore', JSON.stringify({ password: password?.value || '' }));
        } catch (e) {
          app.thaw();
          busy = false;
          progress.textContent = '';
          throw e;
        }
        await os('quick', { action: 'reset' }).catch(() => {});
        sessionStorage.setItem('blank-restored', '1');
        location.reload();
        return false;
      },
    }],
  });
}
