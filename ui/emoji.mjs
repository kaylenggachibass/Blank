// Готовит список эмодзи с названиями для поиска: [[значок, "русские слова", "english words"], …].
// Флаги и самые новые эмодзи пропускаются: шрифт Windows их не рисует.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const read = (lang) => JSON.parse(readFileSync(new URL(`node_modules/emojibase-data/${lang}/data.json`, import.meta.url)));
const data = read('ru');
const english = new Map(read('en').map((e) => [e.hexcode, e]));
const words = (e) => [e.label, ...(e.tags || [])].join(' ').toLowerCase();
const list = data
  .filter((e) => e.group !== undefined && e.group !== 2 && e.group !== 9 && e.version <= 14)
  .sort((a, b) => a.order - b.order)
  .map((e) => [e.emoji, words(e).replaceAll('ё', 'е'), words(english.get(e.hexcode) || e)]);
mkdirSync(new URL('dist/', import.meta.url), { recursive: true });
writeFileSync(new URL('dist/emoji.json', import.meta.url), JSON.stringify(list));
