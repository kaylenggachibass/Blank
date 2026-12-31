// Окно «О программе»: версия, ссылки, источник курсов и лицензии открытых библиотек.
import { L } from './i18n.js';
import { drawer, h, icon, modal, os } from './ui.js';

/** Кнопка того, что появится вместе со страницей программы на GitHub. */
export const soonButton = (label) => h('button', { type: 'button', class: 'btn update', disabled: true },
  h('span', {}, label), h('b', {}, L('скоро')));

const GROUPS = [['ui', L('Интерфейс')], ['core', L('Ядро программы')], ['other', L('Остальное')]];

function library({ names, license, text }) {
  const box = h('details', { class: 'lib' },
    h('summary', {}, icon('right', 16), h('span', { class: 'lib-names' }, names.join(', ')), h('span', { class: 'lib-id' }, license)));
  // Текст вставляется при первом раскрытии: лицензий много, а читают единицы.
  box.addEventListener('toggle', () => { if (box.open && box.children.length === 1) box.append(h('pre', {}, text)); });
  return box;
}

export function aboutDialog(app) {
  const libraries = h('div', { class: 'libs' }, h('p', { class: 'hint' }, L('Загрузка…')));
  const source = h('button', { type: 'button', class: 'link', onclick: () => os('open-url', { url: 'https://www.exchangerate-api.com' }).catch(() => {}) },
    'Rates By Exchange Rate API');
  modal({
    title: L('О программе'),
    wide: true,
    body: [
      h('div', { class: 'about-head' },
        h('img', { class: 'about-icon', src: 'icon.png', alt: '' }),
        h('div', {}, h('b', {}, 'Blank'), h('span', { class: 'about-version' }, L`Версия ${app.version}`),
          h('span', {}, L('Лёгкий и функциональный текстовый редактор')))),
      h('div', { class: 'buttons' }, soonButton('GitHub'), soonButton(L('Сообщить о проблеме'))),
      h('p', { class: 'hint' }, L('Интернет нужен только для предпросмотра ссылок, курсов валют и Яндекс Диска, если вы его подключите. Заметки никуда не отправляются.')),
      h('p', { class: 'hint' }, L('Курсы валют:'), ' ', source, L('; запасной источник — Банк России')),
      h('h3', {}, L('Открытые библиотеки')),
      libraries,
    ],
  });
  fetch('licenses.json').then((r) => r.json()).then((groups) => {
    libraries.replaceChildren(...GROUPS.flatMap(([id, name]) => drawer(name, h('div', { class: 'lib-list' }, groups[id].map(library)), `libs-${id}`, 'h4')));
  }).catch(() => libraries.replaceChildren(h('p', { class: 'hint' }, L('Не удалось показать список'))));
}
