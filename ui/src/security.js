// Защита: вход по Windows Hello, шифрование хранилища, размытие при снимке экрана.
import { refreshBackup } from './backup.js';
import { fromCore, L } from './i18n.js';
import { api, fail, h, icon, modal, os, toast } from './ui.js';

const password = (placeholder) => h('input', { class: 'field', type: 'password', placeholder, autocomplete: 'off', 'aria-label': placeholder });

// ----- Windows Hello -----

let gate = null;
export const appLocked = () => Boolean(gate);

/** Закрывает приложение размытием, пока Windows Hello не подтвердит владельца. */
export function lockApp(root, onOpen) {
  if (gate) return;
  document.querySelectorAll('.backdrop, .pop').forEach((b) => b.remove());
  document.activeElement?.blur?.();
  root.inert = true;
  root.classList.add('veiled');
  let busy = false;
  const status = h('p', {}, L('Подтвердите, что это вы'));
  const button = h('button', { type: 'button', class: 'btn primary', onclick: () => verify() }, icon('finger', 18), L('Разблокировать через Windows Hello'));
  async function verify() {
    if (busy) return;
    busy = button.disabled = true;
    status.textContent = L('Ожидание Windows Hello…');
    try {
      const r = await os('hello', { action: 'verify' });
      if (r.ok) {
        root.inert = false;
        root.classList.remove('veiled');
        gate.remove();
        gate = null;
        onOpen?.();
        onOpen = null;
        return;
      }
      status.textContent = L('Не удалось подтвердить. Попробуйте ещё раз.');
    } catch (e) {
      status.textContent = fromCore(e.message);
    }
    busy = button.disabled = false;
    button.focus();
  }
  gate = h('div', { class: 'gate', role: 'dialog', 'aria-modal': 'true', 'aria-label': L('Приложение заблокировано') },
    h('div', { class: 'gate-card' }, h('div', { class: 'blank-icon' }, icon('finger', 44)), h('h2', {}, L('Blank заблокирован')), status, button));
  document.body.append(gate);
  button.focus();
  return verify;
}

// ----- шифрование хранилища -----

/** Экран вместо приложения: хранилище зашифровано, а ключа на этом компьютере нет. */
export function vaultScreen(dataDir) {
  const input = password(L('Пароль шифрования'));
  const submit = h('button', { type: 'submit', class: 'btn primary' }, L('Открыть заметки'));
  const form = h('form', {
    class: 'gate-card',
    onsubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        await api('vault/unlock', { password: input.value });
        location.reload();
      } catch (err) {
        submit.disabled = false;
        input.select();
        fail(err);
      }
    },
  },
  h('div', { class: 'blank-icon' }, icon('shield', 44)),
  h('h2', {}, L('Заметки зашифрованы')),
  h('p', {}, L('Введите пароль, заданный при включении шифрования. На этом компьютере он понадобится один раз.')),
  input, submit,
  h('p', { class: 'path' }, dataDir));
  document.body.append(h('div', { class: 'gate solid' }, form));
  input.focus();
}

export function enableVaultDialog() {
  return new Promise((resolve) => {
    let ok = false;
    const a = password(L('Пароль (от 6 символов)'));
    const b = password(L('Повторите пароль'));
    modal({
      title: L('Шифрование заметок'),
      body: [
        h('p', {}, L('Заметки, вложения и холсты будут зашифрованы на диске. На этом компьютере программа открывает их сама.')),
        h('p', {}, L('Пароль понадобится на другом компьютере или после переустановки Windows. Восстановить его нельзя: запишите и сохраните.')),
        a, b,
      ],
      actions: [{ label: L('Отмена') }, {
        label: L('Зашифровать'),
        primary: true,
        action: async () => {
          if (a.value !== b.value) { toast(L('Пароли не совпадают')); return false; }
          await api('vault/enable', { password: a.value });
          toast(L('Заметки зашифрованы'));
          refreshBackup();
          ok = true;
          return true;
        },
      }],
      onClose: () => resolve(ok),
    });
  });
}

export function disableVaultDialog() {
  return new Promise((resolve) => {
    let ok = false;
    const a = password(L('Пароль шифрования'));
    modal({
      title: L('Выключить шифрование'),
      body: [h('p', {}, L('Файлы заметок снова станут открытыми.')), a],
      actions: [{ label: L('Отмена') }, {
        label: L('Расшифровать'),
        primary: true,
        action: async () => {
          await api('vault/disable', { password: a.value });
          toast(L('Шифрование выключено'));
          ok = true;
        },
      }],
      onClose: () => resolve(ok),
    });
  });
}

// ----- снимок экрана -----

let captureTimer = 0;
let captureSince = 0;
const uncapture = () => {
  clearTimeout(captureTimer);
  document.documentElement.classList.remove('capturing');
};
addEventListener('focus', () => { if (Date.now() - captureSince > 700) uncapture(); });
addEventListener('pointerdown', uncapture, true);

/** Размывается список заметок. "snip" — пока открыты «Ножницы», "key" — на мгновение. */
export function capture(mode) {
  clearTimeout(captureTimer);
  captureSince = Date.now();
  document.documentElement.classList.add('capturing');
  captureTimer = setTimeout(uncapture, mode === 'snip' ? 20000 : 2500);
}
