// Окно «Что нового». Перед каждой новой сборкой сверху добавляется запись: пункты парами [по-русски, по-английски].
// installer/release.sh не соберёт версию, для которой записи нет.
import { h, modal } from './ui.js';
import { L, lang } from './i18n.js';

const NEWS = [
  {
    version: '2.9.0',
    items: [
      ['Резервные копии: раз в день все заметки с вложениями складываются в ZIP-архив, и из него их можно восстановить. Раздел «Резервная копия» в настройках.', 'Backups: once a day all notes and attachments are packed into a ZIP archive, and they can be restored from it. See “Backup” in Settings.'],
      ['Экспорт в Word (.docx). Выгрузка в любом формате теперь забирает вложения, а импорт возвращает их в заметки.', 'Export to Word (.docx). Exports in every format now include attachments, and import puts them back into notes.'],
      ['Значок в трее: крестик сворачивает окно туда, а в настройках можно включить запуск вместе с Windows.', 'A tray icon: the close button now hides the window there, and Settings can start Blank together with Windows.'],
      ['Ссылка на отдельной строке сразу становится карточкой с предпросмотром.', 'A link on its own line becomes a preview card right away.'],
      ['История поиска: пять последних запросов под строкой поиска, с очисткой.', 'Search history: the last five queries under the search field, and you can clear them.'],
      ['После перезапуска заметки открываются там, где вы остановились, в том числе обе в разделённом окне.', 'After a restart, notes open where you left off, both of them in split view.'],
      ['Текст из файлов .txt и .md можно вставить прямо в заметку, а не только прикрепить.', 'Text from .txt and .md files can be inserted straight into a note, not only attached.'],
      ['Вес заметки виден, если он больше 10 МБ. Миниатюра открытой заметки больше не всплывает, списки библиотек свёрнуты.', 'A note’s size is shown when it exceeds 10 MB. No hover preview for the open note, and library lists are folded away.'],
      ['Мелочи: кружки выбора в окне Яндекс Диска продавливаются, у пункта «С компьютера» значок компьютера, у Диска — его логотип.', 'Small things: selection circles in the Yandex Disk window press down, “From computer” has a computer icon and Disk has its logo.'],
    ],
  },
  {
    version: '2.8.1',
    items: [
      ['В окне Яндекс Диска у фото и видео появились миниатюры: они показаны плиткой.', 'Photos and videos in the Yandex Disk window now have thumbnails and are shown as tiles.'],
    ],
  },
  {
    version: '2.8.0',
    items: [
      ['Файлы с Яндекс Диска: подключите Диск в настройках, и кнопка «Фото или файл» предложит взять файл и оттуда.', 'Files from Yandex Disk: connect it in Settings, and the “Photo or file” button will offer files from there too.'],
      ['Диск используется только для чтения: Blank ничего на нём не меняет и не загружает туда заметки.', 'The Disk is read only: Blank changes nothing there and uploads no notes to it.'],
    ],
  },
  {
    version: '2.7.1',
    items: [
      ['Окошко быстрой заметки теперь появляется и исчезает плавно.', 'The quick note window now appears and disappears smoothly.'],
      ['Список горячих клавиш в настройках свёрнут: его показывает и прячет стрелка у заголовка.', 'The list of keyboard shortcuts in Settings is folded away: the arrow by its heading shows and hides it.'],
      ['Новое описание программы в окне «О программе».', 'A new description of the app in the About window.'],
    ],
  },
  {
    version: '2.7.0',
    items: [
      ['Валюты пересчитываются прямо в тексте: наберите «100$ в рублях =» или «50 евро =». Понимаются значки и слова на русском и английском, курсы берутся из интернета.', 'Currencies convert right in your text: type “$100 in rubles =” or “50 euros =”. Symbols and words in English and Russian both work; rates come from the internet.'],
      ['Цвет акцента по умолчанию теперь голубой. Если вы выбирали свой, он остался.', 'The default accent colour is now sky blue. A colour you picked yourself stays.'],
      ['Щелчок по полям слева и справа от текста больше не прокручивает заметку в конец.', 'Clicking the margins beside the text no longer scrolls the note to the end.'],
      ['Картинки, перенесённые в заметку под паролем, больше не оставляют незащищённых копий.', 'Pictures moved into a password-protected note no longer leave unprotected copies behind.'],
      ['В настройках появились «Сведения и лицензии»: версия и открытые библиотеки программы.', 'Settings now have “Info and licenses”: the version and the open-source libraries used.'],
    ],
  },
  {
    version: '2.6.2',
    items: [
      ['Папки и заметки в картах разворачиваются и сворачиваются плавно.', 'Folders and notes in the maps now unfold and fold smoothly.'],
      ['«Замок заметки» на панели инструментов теперь называется «Пароль на заметку».', 'The toolbar’s “Note lock” is now called “Note password”.'],
    ],
  },
  {
    version: '2.6.1',
    items: [
      ['В окне «Что нового» теперь только два последних обновления, долго листать не придётся.', 'The What’s New window now lists only the two latest updates, so there is no long scrolling.'],
    ],
  },
  {
    version: '2.6.0',
    items: [
      ['Вместо номеров и пунктира слова со сносками отмечены маленьким кружком цвета акцента. У кнопки сноски новый значок.', 'Words with footnotes now carry a small accent dot instead of numbers and a dotted line. The footnote button has a new icon.'],
      ['Задержите курсор на аватарке заметки, и она откроется крупно.', 'Point at a note’s avatar for a moment to see it large.'],
      ['Папки, подпапки и смарт-папки можно расставить перетаскиванием.', 'Drag folders, subfolders and smart folders to put them in any order.'],
      ['Ширину левой панели можно менять, потянув за цветную ручку на её краю.', 'Change the sidebar width by dragging the coloured handle on its edge.'],
      ['Новая кнопка на панели инструментов показывает карту только открытой папки.', 'A new toolbar button shows a map of just the open folder.'],
      ['Полосы прокрутки окрашены в цвет акцента.', 'Scrollbars take the accent colour.'],
      ['Убранные инструменты растворяются в панели, а возвращённые проступают из неё.', 'Tools you remove melt into the toolbar, and restored ones rise out of it.'],
    ],
  },
  {
    version: '2.5.1',
    items: [
      ['Подменю (пункты со стрелкой, например «Экспортировать») открываются при наведении, как в Windows.', 'Submenus (items with an arrow, such as “Export”) open when you point at them, as in Windows.'],
    ],
  },
  {
    version: '2.5.0',
    items: [
      ['Сноски к любому слову: кнопка на панели, меню по правой кнопке или Ctrl+Alt+F. Текст всплывает при наведении.', 'Footnotes on any word: a toolbar button, the right-click menu or Ctrl+Alt+F. The text pops up when you point at the word.'],
      ['Меню по правой кнопке в тексте: оформление, ссылка на сайт или заметку, сноска, буфер обмена.', 'A right-click menu in the text: formatting, a link to a website or a note, a footnote and the clipboard.'],
      ['Выделенный фрагмент можно перетащить в другую заметку: задержите его над ней в списке или над папкой. С Ctrl — копия.', 'Drag selected text into another note: hold it over the note in the list, or over a folder. Hold Ctrl to copy.'],
      ['Карандаш справа на панели убирает с неё ненужные кнопки.', 'The pencil at the right end of the toolbar hides the buttons you don’t need.'],
      ['Значкам папок и заметок можно дать любой цвет.', 'Folder and note icons can be any colour.'],
      ['Свой цвет акцента теперь не пропадает, когда выбран другой.', 'Your own accent colour is now kept when you pick another one.'],
      ['Если задержать курсор на заметке в списке, появится её миниатюра.', 'Rest the pointer on a note in the list to see its thumbnail.'],
      ['Вторая половина открывается и закрывается плавно.', 'The second half now slides open and closed.'],
    ],
  },
  {
    version: '2.4.0',
    items: [
      ['В шапке заметки теперь дата создания, а не последнего изменения.', 'The note header now shows when the note was created, not when it was last changed.'],
      ['Появилось это окно: оно показывается один раз после установки новой версии.', 'This window is new: it appears once after a new version is installed.'],
      ['Открыть его снова можно в настройках, в разделе «О программе».', 'You can open it again in Settings, under About.'],
    ],
  },
  {
    version: '2.3.0',
    items: [
      ['Две заметки рядом: кнопка с двумя колонками, Ctrl+Shift+\\ или «Открыть рядом» в меню заметки.', 'Two notes side by side: the two-column button, Ctrl+Shift+\\, or “Open side by side” in a note’s menu.'],
      ['Счётчик знаков после даты: с пробелами и без.', 'A character counter after the date, with and without spaces.'],
      ['Кнопка обновления в настройках. Она заработает позже.', 'An update button in Settings. It will start working later.'],
    ],
  },
];

const newer = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;

const SHOWN = 2; // больше двух обновлений разом не показываем, чтобы не листать

/** Что показать после обновления: новее виденного, а если отметки ещё нет — только последнюю версию. */
export const unseenNews = (seen) => (seen ? NEWS.filter((r) => newer(r.version, seen)).slice(0, SHOWN) : NEWS.slice(0, 1));

export function newsDialog(releases = NEWS.slice(0, SHOWN)) {
  modal({
    title: L('Что нового'),
    body: h('div', { class: 'news-wrap' }, releases.map((r) => h('section', {},
      h('h3', {}, L`Версия ${r.version}`),
      h('ul', { class: 'news' }, r.items.map(([ru, en]) => h('li', {}, h('span', {}, lang === 'en' ? en : ru))))))),
    actions: [{ label: L('Понятно'), primary: true }],
  });
}
