// Текстовые файлы можно не только прикрепить, но и вставить текстом прямо в заметку.
import { L } from './i18n.js';
import { h, modal } from './ui.js';

export const isTextFile = (file) => /\.(txt|md|markdown)$/i.test(file.name) && file.size <= 1024 * 1024;

/** 'insert' — вставить текст, 'attach' — прикрепить файлом, null — передумали. */
export function askTextFiles(files) {
  return new Promise((resolve) => {
    let answer = null;
    modal({
      title: files.length > 1 ? L`Текстовые файлы: ${files.length}` : L('Текстовый файл'),
      body: h('p', {}, files.length > 1 ? L('Вставить их текст в заметку или прикрепить файлами?') : L`«${files[0].name}»: вставить текст в заметку или прикрепить файлом?`),
      actions: [
        { label: L('Отмена') },
        { label: L('Прикрепить'), action: () => { answer = 'attach'; } },
        { label: L('Вставить текст'), primary: true, action: () => { answer = 'insert'; } },
      ],
      onClose: () => resolve(answer),
    });
  });
}
