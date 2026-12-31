// Цвета, записанные кодом после решётки: #RGB и #RRGGBB (с прозрачностью или без).
// Такая запись получает кружок своего цвета и не считается тегом.

const LONG = /^(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;
const SHORT = /^[0-9a-f]{3}$/i;

/**
 * Короткий код — это три одинаковых знака или смесь букв и цифр: «#add» остаётся тегом,
 * а «#123» и «#2024» — номерами.
 */
export const isHexColor = (word) => LONG.test(word)
  || (SHORT.test(word) && (/^(.)\1\1$/i.test(word) || (/\d/.test(word) && /[a-f]/i.test(word))));

const FOUND = /(?<![\p{L}\p{N}_#/])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![\p{L}\p{N}_-])/gu;

/** Все коды цвета в строке: где начинается запись и какой это цвет. */
export function hexColors(text) {
  return [...text.matchAll(FOUND)].filter((m) => isHexColor(m[1])).map((m) => ({ index: m.index, color: m[0] }));
}
