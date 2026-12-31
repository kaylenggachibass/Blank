// Маленький калькулятор для «математических заметок»: 2*(3+4)= , цена = 120, цена*3= ,
// и пересчёт валют: 100$ в рублях= , $20 + 15 евро= .
import { ABBREVIATION, SIGNS, convert, currencyAt, money } from './currency.js';

const TOKEN =
  /\s*(?:(\d{1,3}(?:[ \u00a0]\d{3})+(?![\d])(?:[.,]\d+)?|\d+(?:[.,]\d+)*)|(US\$|HK\$|[CA]\$|[$€£¥₽₴₸₺₩₹₪฿₾֏₼])|([\p{L}_][\p{L}\p{N}_]*)|(->|→)|([-+−–*×·/÷^%()])|(\S))/gu;

const FUNCS = {
  sqrt: Math.sqrt, корень: Math.sqrt, abs: Math.abs,
  round: Math.round, окр: Math.round, floor: Math.floor, ceil: Math.ceil,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, ln: Math.log, log: Math.log10,
};
/** Функции, после которых сумма в валюте остаётся суммой в валюте. */
const KEEPS_MONEY = new Set(['abs', 'round', 'окр', 'floor', 'ceil']);
const CONNECTORS = new Set(['в', 'во', 'to', 'in', 'into']);
const MULTIPLIERS = [
  [/^(тыс|тысяч[аиу]?|thousand)$/, 1e3],
  [/^(млн|миллион(а|ов)?|million)$/, 1e6],
  [/^(млрд|миллиард(а|ов)?|billion)$/, 1e9],
];

/** Курсы ещё не загружены: пример решится, когда они придут. */
const NO_RATES = Symbol('no rates');

/** «1 000,5» и «1000.5» — дробные, а «1,000» с английской записью — тысяча. */
function number(raw, english) {
  let s = raw.replace(/[ \u00a0]/g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) && (english || /,.*,|,\d{3}\./.test(s))) s = s.replace(/,/g, '');
  else if (!/^\d+([.,]\d+)?$/.test(s)) return null;
  return { t: 'num', v: Number(s.replace(',', '.')), comma: s.includes(',') };
}

function scan(s, english) {
  const out = [];
  for (const m of s.matchAll(TOKEN)) {
    const text = m[0].trimStart();
    const at = m.index + m[0].length - text.length;
    let token;
    // «$1,000» — всегда английская запись.
    if (m[1]) token = number(m[1], english || out.at(-1)?.t === 'cur' || /^[A-Z]{3}$/.test(out.at(-1)?.raw)) || { t: 'junk', v: m[1] };
    else if (m[2]) token = { t: 'cur', v: SIGNS[m[2]], sign: true };
    else if (m[3]) token = { t: 'name', v: m[3].toLowerCase(), raw: m[3] };
    else if (m[4]) token = { t: 'to' };
    else if (m[5]) token = { t: 'op', v: { '−': '-', '–': '-', '×': '*', '·': '*', '÷': '/' }[m[5]] || m[5] };
    else token = { t: 'junk', v: m[6] };
    out.push(Object.assign(token, { at, end: at + text.length }));
  }
  return out;
}

/** Склеивает «5 тыс.» в число, а «канадских долларов» — в одну валюту. */
function tokenize(s, vars, english) {
  const words = scan(s, english);
  const out = [];
  const dot = (i) => (words[i + 1]?.v === '.' && words[i + 1].at === words[i].end && ABBREVIATION.test(words[i].v) ? 1 : 0);
  for (let i = 0; i < words.length; i++) {
    const t = words[i];
    const prev = out.at(-1);
    const afterAmount = prev?.t === 'num' || (prev?.t === 'op' && (prev.v === ')' || prev.v === '%'));
    if (t.t === 'name') {
      const times = prev?.t === 'num' && (MULTIPLIERS.find(([re]) => re.test(t.v))?.[1] || (/^[kк]$/.test(t.v) && t.at === prev.end && 1e3));
      if (times) {
        prev.v *= times;
        i += dot(i);
        continue;
      }
      const found = currencyAt(words, i);
      if (found) {
        const next = words[i + found.length]?.t;
        // Слово становится валютой после суммы или после «в». Имя переменной остаётся именем.
        const target = prev?.t === 'name' && CONNECTORS.has(prev.v);
        if (afterAmount || target || prev?.t === 'to' || (found.iso && next === 'num' && !vars.has(t.v))) {
          out.push({ t: 'cur', v: found.code, sign: found.iso });
          i += found.length - 1;
          i += dot(i);
          continue;
        }
      }
    }
    out.push(t);
  }
  return out;
}

function parse(tokens, vars, rates) {
  let i = 0;
  let ops = 0;
  const peek = (v) => tokens[i]?.t === 'op' && tokens[i].v === v;
  const fail = () => { throw new Error('parse'); };
  const exchange = (value, from, to) => {
    if (from === to) return value;
    if (!rates) throw NO_RATES;
    if (!rates.rates[from] || !rates.rates[to]) fail();
    return convert(rates, value, from, to);
  };

  function primary() {
    const tk = tokens[i++] || fail();
    if (tk.t === 'num') return { v: tk.v };
    if (tk.t === 'cur') { // «$100»
      if (!tk.sign) fail(); // слово «долларов» перед числом суммой не делает
      const r = primary();
      if (r.c) fail();
      return { v: r.v, c: tk.v };
    }
    if (tk.t === 'name') {
      if (FUNCS[tk.v] && peek('(')) {
        ops++;
        const r = primary();
        return { v: FUNCS[tk.v](r.v), c: KEEPS_MONEY.has(tk.v) ? r.c : undefined };
      }
      if (tk.v === 'pi' || tk.v === 'пи') return { v: Math.PI };
      if (!vars.has(tk.v)) fail();
      const x = vars.get(tk.v);
      if (x === NO_RATES) throw NO_RATES;
      return { ...x };
    }
    if (tk.v === '(') {
      const r = sum();
      if (!peek(')')) fail();
      i++;
      return { v: r.v, c: r.c };
    }
    return fail();
  }
  function postfix() {
    const r = primary();
    if (tokens[i]?.t === 'cur') { // «100 $»
      if (r.c && r.c !== tokens[i].v) fail();
      r.c = tokens[i++].v;
    }
    if (peek('%')) {
      if (r.c) fail();
      i++;
      ops++;
      return { v: r.v / 100, pct: true };
    }
    return r;
  }
  function power() {
    const base = postfix();
    if (peek('^')) {
      i++;
      ops++;
      const exp = unary();
      if (base.c || exp.c) fail();
      return { v: base.v ** exp.v };
    }
    return base;
  }
  function unary() {
    if (peek('-')) { i++; const r = unary(); return { v: -r.v, c: r.c }; }
    if (peek('+')) { i++; return unary(); }
    return power();
  }
  function product() {
    let r = unary();
    while (peek('*') || peek('/')) {
      const op = tokens[i++].v;
      const b = unary();
      ops++;
      if (op === '*') {
        if (r.c && b.c) fail();
        r = { v: r.v * b.v, c: r.c || b.c };
      } else if (b.c) { // сколько раз одна сумма помещается в другой
        if (!r.c) fail();
        r = { v: r.v / exchange(b.v, b.c, r.c) };
      } else r = { v: r.v / b.v, c: r.c };
    }
    return r;
  }
  function sum() {
    let r = product();
    while (peek('+') || peek('-')) {
      const sign = tokens[i++].v === '+' ? 1 : -1;
      const b = product();
      ops++;
      if (b.pct) r = { v: r.v * (1 + sign * b.v), c: r.c };
      else r = { v: r.v + sign * (r.c && b.c ? exchange(b.v, b.c, r.c) : b.v), c: r.c || b.c };
    }
    return r;
  }
  const r = sum();
  let target;
  const link = tokens[i];
  // «… в рублях»
  if (link && (link.t === 'to' || (link.t === 'name' && CONNECTORS.has(link.v))) && tokens[i + 1]?.t === 'cur' && i + 2 === tokens.length) {
    if (!r.c) fail();
    target = tokens[i + 1].v;
    i += 2;
  }
  if (i !== tokens.length) fail();
  return { value: r.v, currency: r.c, target, ops, exchange };
}

function format(value, comma) {
  const s = String(Number(value.toPrecision(12)));
  return comma ? s.replace('.', ',') : s;
}

/** Своя валюта — по языку программы; если сумма уже в ней, переводим в другую ходовую. */
const home = (from, english) => {
  const own = english ? 'USD' : 'RUB';
  return from !== own ? own : english ? 'EUR' : 'USD';
};

/** Из чего получен результат: пока это не меняется, курс прошлого пересчёта сохраняется. */
const describe = (tokens, vars) => tokens.map((t) => {
  const x = t.t === 'name' && vars.get(t.v);
  if (x && x !== NO_RATES) return `${t.v}:${Number(x.v.toPrecision(12))}${x.c || ''}`;
  return t.t === 'to' ? '>' : t.v;
}).join(' ');

/**
 * Ищет самое длинное выражение в конце строки.
 * Возвращает null, { needRates } или { text }, а для пересчёта валют ещё expr и rate (дата курса).
 */
export function solve(line, vars, { rates = null, english = false } = {}) {
  const tokens = tokenize(line, vars, english);
  for (let start = 0; start < tokens.length; start++) {
    const part = tokens.slice(start);
    const before = tokens[start - 1];
    // «Билет - 100$»: чёрточка после слова и с пробелом — это тире, а не минус.
    const dash = (i) => tokens[i]?.t === 'op' && tokens[i].v === '-' && tokens[i - 1]?.t === 'name' && tokens[i + 1]?.at > tokens[i].end;
    if (dash(start)) continue;
    try {
      const { value, currency, target, ops, exchange } = parse(part, vars, rates);
      const loneVar = part[0].t === 'name' && (part.length === 1 || (target && part.length === 3));
      if (!Number.isFinite(value)) return null;
      if (!currency) {
        const alone = part.length === 1 && part[0].t === 'name' && start === tokens.length - 1;
        return ops || alone ? { text: format(value, part.some((t) => t.comma)) } : null;
      }
      // Кусок чужого выражения («100$ * 5€») не считаем: ответ был бы не на тот вопрос.
      if (before && !dash(start - 1) && (before.t === 'cur' || before.t === 'num' || (before.t === 'op' && before.v !== '('))) return null;
      // Одна лишь сумма — переводим в свою валюту; выражение остаётся в своей.
      const into = target || (!ops && !loneVar ? home(currency, english) : currency);
      const result = exchange(value, currency, into);
      // Курс понадобился, если в примере встретились разные валюты.
      const mixed = into !== currency || part.some((t) => t.t === 'cur' && t.v !== currency);
      return {
        text: money(result, into, english),
        expr: describe(part, vars),
        rate: mixed && rates ? String(rates.updated) : null,
      };
    } catch (e) {
      if (e === NO_RATES) return { needRates: true };
      /* пробуем с более поздней позиции */
    }
  }
  return null;
}

/** Запоминает определения вида «имя = выражение». */
export function define(line, vars, { rates = null, english = false } = {}) {
  const m = line.match(/^\s*([\p{L}_][\p{L}\p{N}_]*)\s*=\s*([^=]+?)\s*(?:=.*)?$/u);
  if (!m) return;
  const name = m[1].toLowerCase();
  try {
    const { value, currency, target, exchange } = parse(tokenize(m[2], vars, english), vars, rates);
    if (Number.isFinite(value)) vars.set(name, { v: target ? exchange(value, currency, target) : value, c: target || currency });
  } catch (e) {
    if (e === NO_RATES) vars.set(name, NO_RATES);
    /* это не формула */
  }
}
