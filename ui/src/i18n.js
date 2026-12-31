// Язык интерфейса. Исходные надписи в коде русские, они же служат ключами словаря.
// Язык страницы проставляет ядро (атрибут lang), смена языка перезагружает страницу.
import EN from './en.js';

export const lang = document.documentElement.lang === 'en' ? 'en' : 'ru';

/** Для дат и времени: у английского берём привычки системы, если она англоязычная. */
export const locale = lang === 'ru' ? 'ru-RU' : navigator.language?.startsWith('en') ? navigator.language : 'en-GB';

/** L('Готово') или L`Удалить «${name}»?` — подстановки в словаре обозначены как {}. */
export function L(strings, ...values) {
  const key = typeof strings === 'string' ? strings : strings.join('{}');
  const found = lang === 'en' ? EN.text[key] ?? key : key;
  if (!values.length) return found;
  let i = 0;
  return found.replace(/\{\}/g, () => String(values[i++]));
}

/** Число и слово в нужной форме. */
export function plural(n, one, few, many) {
  if (lang === 'en') return L(n === 1 ? one : many);
  const a = n % 10;
  const b = n % 100;
  if (a === 1 && b !== 11) return one;
  return a >= 2 && a <= 4 && (b < 10 || b >= 20) ? few : many;
}

/** Сообщения ядра приходят по-русски: переводим их на стороне страницы. */
export function fromCore(message) {
  if (lang === 'ru') return message;
  if (EN.text[message]) return EN.text[message];
  for (const [pattern, out] of EN.core) {
    const m = pattern.exec(message);
    if (m) return out.replace(/\{\}/, EN.text[m[1]] ?? m[1] ?? '').replace(/\{\}/, EN.text[m[2]] ?? m[2] ?? '');
  }
  return message;
}
