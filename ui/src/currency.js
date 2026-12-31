// Валюты в тексте: как их узнать по значку или слову на двух языках, как пересчитать и записать.
import { api } from './ui.js';

export const SIGNS = {
  '$': 'USD', 'US$': 'USD', 'HK$': 'HKD', 'C$': 'CAD', 'A$': 'AUD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₽': 'RUB', '₴': 'UAH',
  '₸': 'KZT', '₺': 'TRY', '₩': 'KRW', '₹': 'INR', '₪': 'ILS', '฿': 'THB', '₾': 'GEL', '֏': 'AMD', '₼': 'AZN',
};

const CODES = new Set(('RUB USD EUR GBP CNY JPY CHF BYN KZT UAH TRY AED GEL AMD KGS UZS AZN TJS TMT MDL INR KRW PLN CZK SEK NOK DKK HKD CAD AUD NZD SGD '
  + 'THB ILS BRL MXN VND IDR EGP RSD HUF BGN RON PHP MYR SAR QAR KWD ZAR ARS CLP COP PEN MNT LKR PKR NGN KES MAD TND ISK BHD OMR JOD').split(' '));
// Эти коды строчными буквами — обычные английские слова: узнаём только заглавными.
const WORDS_TOO = new Set(['try', 'gel', 'mad', 'pen', 'cop']);

const NOUNS = [
  [/^(доллар(а|ов|ы|у|ом|ам|ами|ах|е)?|долл|бакс(а|ов|ы|у|ом|ам|ах)?|dollars?|bucks?)$/, 'USD'],
  [/^(евро|euros?)$/, 'EUR'],
  [/^(рубл(ь|я|ей|и|ю|ём|ем|ям|ями|ях|е)|руб|р|rubles?|roubles?)$/, 'RUB'],
  [/^(фунт(а|ов|ы|у|ом|ам|ах|е)?|pounds?|quid)$/, 'GBP'],
  [/^(юан(ь|я|ей|и|ю|ем|ям|ями|ях)|yuan|renminbi)$/, 'CNY'],
  [/^([ий]ен(а|ы|у|ой|ам|ах|е)?|yen)$/, 'JPY'],
  [/^(тенге|тг|tenge)$/, 'KZT'],
  [/^(гривн(а|ы|у|ой|ам|ах|е|я|и|ю)?|гривен|гривень|грн|hryvnias?|hryvnyas?)$/, 'UAH'],
  [/^(франк(а|ов|и|у|ом|ам|ах|е)?|francs?)$/, 'CHF'],
  [/^(лир(а|ы|у|ой|ам|ах|е)?|liras?)$/, 'TRY'],
  [/^(злот(ый|ых|ые|ым|ыми|ому|ого|ом)|zloty|zlotys|złoty|złotych|zł)$/, 'PLN'],
  [/^(крон(а|ы|у|ой|ам|ах|е)?|krona|kronor|krone|kroner)$/, 'SEK'],
  [/^(koruna|korunas|kč)$/, 'CZK'],
  [/^(дирхам(а|ов|ы|у|ом|ам|ах)?|dirhams?)$/, 'AED'],
  [/^(лари|lari)$/, 'GEL'],
  [/^(драм(а|ов|ы|у|ом|ам|ах)?|drams?)$/, 'AMD'],
  [/^(сум|сума|сумы|сумов|сумах|soums?)$/, 'UZS'],
  [/^(сом(а|ов|ы|у|ом|ам|ах)?|soms?)$/, 'KGS'],
  [/^(манат(а|ов|ы|у|ом|ам|ах)?|manats?)$/, 'AZN'],
  [/^(сомони|somoni)$/, 'TJS'],
  [/^(бат(а|ов|ы|у|ом|ам|ах)?|baht)$/, 'THB'],
  [/^(вон(а|ы|у|ой|ам|ах)?|won)$/, 'KRW'],
  [/^(рупи(я|и|й|ю|ей|ям|ях)|rupees?)$/, 'INR'],
  [/^(реал(а|ов|ы|у|ом|ам|ах)?|reais|reals?)$/, 'BRL'],
  [/^(песо|pesos?)$/, 'MXN'],
  [/^(динар(а|ов|ы|у|ом|ам|ах)?|dinars?)$/, 'RSD'],
  [/^(шекел(ь|я|ей|и|ю|ем|ям|ях)|shekels?)$/, 'ILS'],
  [/^(лей|леев|леи|леях|lei)$/, 'MDL'],
  [/^(форинт(а|ов|ы|у|ом|ам|ах)?|forints?)$/, 'HUF'],
  [/^(тугрик(а|ов|и|у|ом|ам|ах)?|tugriks?|togrogs?)$/, 'MNT'],
];

// Прилагательное уточняет название: «канадских долларов», «Swiss francs».
const ADJECTIVES = [
  [/^(американск\p{L}*|us|american)$/u, { USD: 'USD' }],
  [/^(канадск\p{L}*|canadian)$/u, { USD: 'CAD' }],
  [/^(австралийск\p{L}*|australian)$/u, { USD: 'AUD' }],
  [/^(гонконгск\p{L}*|hong kong)$/u, { USD: 'HKD' }],
  [/^(новозеландск\p{L}*|new zealand)$/u, { USD: 'NZD' }],
  [/^(сингапурск\p{L}*|singapore)$/u, { USD: 'SGD' }],
  [/^(российск\p{L}*|russian)$/u, { RUB: 'RUB' }],
  [/^(белорусск\p{L}*|belarusian)$/u, { RUB: 'BYN' }],
  [/^(швейцарск\p{L}*|swiss)$/u, { CHF: 'CHF' }],
  [/^(шведск\p{L}*|swedish)$/u, { SEK: 'SEK' }],
  [/^(норвежск\p{L}*|norwegian)$/u, { SEK: 'NOK' }],
  [/^(датск\p{L}*|danish)$/u, { SEK: 'DKK' }],
  [/^(чешск\p{L}*|czech)$/u, { SEK: 'CZK', CZK: 'CZK' }],
  [/^(британск\p{L}*|английск\p{L}*|british)$/u, { GBP: 'GBP' }],
  [/^(египетск\p{L}*|egyptian)$/u, { GBP: 'EGP' }],
  [/^(турецк\p{L}*|turkish)$/u, { TRY: 'TRY' }],
  [/^(индийск\p{L}*|indian)$/u, { INR: 'INR' }],
  [/^(индонезийск\p{L}*|indonesian)$/u, { INR: 'IDR' }],
  [/^(сербск\p{L}*|serbian)$/u, { RSD: 'RSD' }],
  [/^(кувейтск\p{L}*|kuwaiti)$/u, { RSD: 'KWD' }],
  [/^(мексиканск\p{L}*|mexican)$/u, { MXN: 'MXN' }],
  [/^(аргентинск\p{L}*|argentine)$/u, { MXN: 'ARS' }],
  [/^(филиппинск\p{L}*|philippine)$/u, { MXN: 'PHP' }],
  [/^(китайск\p{L}*|chinese)$/u, { CNY: 'CNY' }],
  [/^(японск\p{L}*|japanese)$/u, { JPY: 'JPY' }],
  [/^(туркменск\p{L}*|turkmen)$/u, { AZN: 'TMT' }],
  [/^(азербайджанск\p{L}*|azerbaijani)$/u, { AZN: 'AZN' }],
  [/^(южнокорейск\p{L}*|корейск\p{L}*|korean)$/u, { KRW: 'KRW' }],
  [/^(тайск\p{L}*|thai)$/u, { THB: 'THB' }],
  [/^(израильск\p{L}*|israeli)$/u, { ILS: 'ILS' }],
];

/** Сокращения, точка после которых — часть слова: «5 руб.». */
export const ABBREVIATION = /^(руб|р|долл|грн|тг|тыс|млн|млрд)$/;

const noun = (token) => {
  if (token?.t !== 'name') return null;
  const code = token.v.toUpperCase();
  if (CODES.has(code) && (token.raw === code || !WORDS_TOO.has(token.v))) return code;
  return NOUNS.find(([re]) => re.test(token.v))?.[1] || null;
};

/** Название валюты, начинающееся с tokens[i]: код и сколько слов оно заняло. */
export function currencyAt(tokens, i) {
  if (tokens[i]?.t !== 'name') return null;
  for (const length of [2, 1]) {
    const words = tokens.slice(i, i + length).map((t) => (t.t === 'name' ? t.v : '?')).join(' ');
    const adjective = ADJECTIVES.find(([re]) => re.test(words));
    const code = adjective && adjective[1][noun(tokens[i + length])];
    if (code) return { code, length: length + 1 };
  }
  const code = noun(tokens[i]);
  if (!code) return null;
  const sterling = code === 'GBP' && /^(стерлинг(а|ов|и)?|sterling)$/.test(tokens[i + 1]?.v || '');
  // Кодом считаем только сам код: перед числом он стоять может, а слово «долларов» — нет.
  return { code, length: sterling ? 2 : 1, iso: tokens[i].raw === code };
}

// ---------- курсы ----------

const FRESH_MS = 12 * 60 * 60 * 1000;
let rates = null;
let loading = null;
let asked = 0;

/** Фоновый пересчёт не стучится в сеть чаще раза в минуту. */
export const loadRatesQuietly = () => (loading || Date.now() - asked > 60_000 ? loadRates() : null);

export function loadRates() {
  asked = Date.now();
  loading ??= api('rates').then((r) => (rates = r)).finally(() => { loading = null; });
  return loading;
}

/** Курсы, которые уже есть. Устаревшие годятся, пока в фоне загружаются свежие. */
export function currentRates() {
  if (rates && Date.now() - rates.fetched > FRESH_MS && Date.now() - asked > 60_000) loadRates().catch(() => {});
  return rates;
}

export const convert = (table, value, from, to) => (from === to ? value : (value / table.rates[from]) * table.rates[to]);

// ---------- запись ----------

const SHOWN = {
  RUB: '₽', USD: '$', EUR: '€', GBP: '£', JPY: '¥', KZT: '₸', UAH: '₴', TRY: '₺', KRW: '₩', INR: '₹', ILS: '₪',
  THB: '฿', GEL: '₾', AMD: '֏', AZN: '₼', PLN: 'zł', CZK: 'Kč',
};
const BEFORE = new Set(['$', '€', '£', '¥', '₽', '₩', '₹']);

/** «8 217,30 ₽» по-русски и «$8,217.30» по-английски. */
export function money(value, code, english) {
  const size = Math.abs(value);
  let [whole, part = ''] = (size > 0 && size < 1 ? String(Number(size.toPrecision(3))) : size.toFixed(2)).split('.');
  if (part === '00') part = '';
  whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, english ? ',' : '\u00a0');
  const number = part ? `${whole}${english ? '.' : ','}${part}` : whole;
  const sign = SHOWN[code];
  const minus = value < 0 && number !== '0' ? '-' : '';
  if (english && BEFORE.has(sign)) return `${minus}${sign}${number}`;
  return `${minus}${number}\u00a0${english ? code : sign || code}`;
}
