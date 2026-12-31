// Значки папок, тегов и аватарки: свой набор с поиском по названию и эмодзи.
import { L, lang } from './i18n.js';
import {
  createElement, Anchor, Apple, Archive, Baby, Banknote, BedDouble, Bell, Bike, Bird, BookOpen, Bookmark, Box, Brain,
  Briefcase, Brush, Bug, Cake, Calculator, Calendar, Camera, Car, Cat, ChartColumn, Clapperboard, ClipboardList, Clock,
  Cloud, Code, Coffee, Compass, Cpu, CreditCard, Crown, Dog, Dumbbell, Feather, FileText, Fish, Flag, Flame, FlaskConical,
  Flower2, Folder, Footprints, Gamepad2, Gem, Ghost, Gift, Globe, GraduationCap, Hammer, Headphones, Heart, House, Infinity as InfinityIcon,
  Key, Landmark, Leaf, Lightbulb, Lock, Mail, Map, MapPin, Medal, MessageCircle, Mic, Microscope, Monitor, Moon,
  Mountain, Music, Newspaper, Palette, PawPrint, Phone, PiggyBank, Pill, Plane, Puzzle, Rocket, Scissors, Shield,
  Ship, Shirt, ShoppingBag, ShoppingCart, Smartphone, Smile, Snowflake, Sofa, Sparkles, Sprout, Star, Stethoscope,
  Sun, Target, Tent, Terminal, TrainFront, TreePine, TrendingUp, Trophy, Tv, Umbrella, User, Users, Utensils,
  Volleyball, Wallet, Waves, Wifi, Wine, Wrench, Zap,
} from 'lucide';
import { h, icon, popover, closeMenu, fail } from './ui.js';
import { ACCENTS, DEFAULT_ACCENT } from './theme.js';

export const ICON_SET = [
  ['folder', Folder, 'папка', 'folder directory'], ['briefcase', Briefcase, 'портфель работа офис бизнес', 'briefcase work office business'], ['house', House, 'дом домой семья квартира', 'house home family flat'],
  ['heart', Heart, 'сердце любовь здоровье избранное', 'heart love health favorite'], ['star', Star, 'звезда избранное важное', 'star favorite important'], ['book', BookOpen, 'книга чтение учеба', 'book reading study'],
  ['study', GraduationCap, 'учеба университет школа диплом', 'study university school graduation'], ['music', Music, 'музыка ноты песни', 'music notes songs'], ['film', Clapperboard, 'кино фильмы видео хлопушка', 'movie films video clapperboard'],
  ['camera', Camera, 'камера фото снимки', 'camera photo pictures'], ['plane', Plane, 'самолет путешествия отпуск', 'plane travel vacation flight'], ['car', Car, 'машина авто автомобиль', 'car auto vehicle'],
  ['bike', Bike, 'велосипед спорт', 'bike bicycle sport'], ['train', TrainFront, 'поезд транспорт метро', 'train transport metro'], ['ship', Ship, 'корабль море круиз', 'ship sea cruise boat'],
  ['tent', Tent, 'палатка поход кемпинг', 'tent hiking camping'], ['mountain', Mountain, 'гора горы природа', 'mountain nature'], ['waves', Waves, 'волны море вода бассейн', 'waves sea water pool'],
  ['compass', Compass, 'компас направление', 'compass direction'], ['map', Map, 'карта маршрут', 'map route'], ['pin', MapPin, 'метка место адрес', 'pin place address location'], ['globe', Globe, 'глобус мир интернет языки', 'globe world internet languages'],
  ['dumbbell', Dumbbell, 'гантель спорт тренировки зал', 'dumbbell sport gym workout'], ['ball', Volleyball, 'мяч спорт игра', 'ball sport game'], ['steps', Footprints, 'шаги прогулка бег', 'steps walk running'],
  ['food', Utensils, 'еда кухня рецепты ресторан вилка', 'food kitchen recipes restaurant fork'], ['coffee', Coffee, 'кофе чай чашка перерыв', 'coffee tea cup break'], ['cake', Cake, 'торт праздник день рождения', 'cake party birthday'],
  ['wine', Wine, 'вино бокал напитки', 'wine glass drinks'], ['apple', Apple, 'яблоко диета фрукты', 'apple diet fruit'], ['cart', ShoppingCart, 'корзинка покупки магазин продукты', 'cart shopping store groceries'],
  ['bag', ShoppingBag, 'сумка покупки шопинг', 'bag shopping'], ['shirt', Shirt, 'футболка одежда гардероб', 'shirt clothes wardrobe'], ['gift', Gift, 'подарок праздник', 'gift present holiday'],
  ['wallet', Wallet, 'кошелек деньги расходы', 'wallet money expenses'], ['piggy', PiggyBank, 'копилка накопления сбережения', 'piggy bank savings'], ['cash', Banknote, 'деньги купюра зарплата', 'money banknote salary'],
  ['card', CreditCard, 'карта банк оплата', 'card bank payment'], ['bank', Landmark, 'банк здание налоги документы', 'bank building taxes documents'], ['chart', ChartColumn, 'график диаграмма отчет статистика', 'chart diagram report statistics'],
  ['trend', TrendingUp, 'рост тренд инвестиции', 'growth trend investment'], ['calc', Calculator, 'калькулятор расчеты бухгалтерия', 'calculator accounting math'], ['code', Code, 'код программирование разработка', 'code programming development'],
  ['terminal', Terminal, 'терминал консоль сервер', 'terminal console server'], ['cpu', Cpu, 'процессор компьютер техника', 'processor computer hardware'], ['monitor', Monitor, 'монитор компьютер экран', 'monitor computer screen'],
  ['phone', Smartphone, 'телефон смартфон мобильный', 'phone smartphone mobile'], ['call', Phone, 'звонок телефон контакты', 'call telephone contacts'], ['wifi', Wifi, 'вайфай сеть интернет роутер', 'wifi network internet router'],
  ['tv', Tv, 'телевизор сериалы', 'tv television series'], ['game', Gamepad2, 'игры геймпад приставка', 'games gamepad console'], ['headphones', Headphones, 'наушники подкасты музыка', 'headphones podcasts music'],
  ['mic', Mic, 'микрофон запись голос', 'microphone recording voice'], ['palette', Palette, 'палитра дизайн искусство рисование', 'palette design art painting'], ['brush', Brush, 'кисть ремонт покраска творчество', 'brush repair paint creative'],
  ['feather', Feather, 'перо писательство стихи тексты', 'feather writing poetry texts'], ['doc', FileText, 'документ файл текст', 'document file text'], ['news', Newspaper, 'газета новости статьи', 'newspaper news articles'],
  ['list', ClipboardList, 'список задачи планы дела', 'list tasks plans todo'], ['idea', Lightbulb, 'лампочка идея', 'light bulb idea'], ['brain', Brain, 'мозг мысли знания умное', 'brain thoughts knowledge smart'],
  ['spark', Sparkles, 'искры новое вдохновение мечты', 'sparkles new inspiration dreams'], ['rocket', Rocket, 'ракета проект запуск стартап', 'rocket project launch startup'], ['target', Target, 'мишень цель', 'target goal aim'],
  ['flag', Flag, 'флаг веха цель', 'flag milestone goal'], ['bookmark', Bookmark, 'закладка сохраненное', 'bookmark saved'], ['calendar', Calendar, 'календарь даты расписание', 'calendar dates schedule'],
  ['clock', Clock, 'часы время сроки', 'clock time deadlines'], ['bell', Bell, 'колокольчик напоминания', 'bell reminders notifications'], ['mail', Mail, 'письмо почта', 'mail email letter'],
  ['chat', MessageCircle, 'сообщение чат переписка', 'message chat conversation'], ['users', Users, 'люди команда друзья', 'people team friends'], ['user', User, 'человек личное профиль', 'person personal profile'],
  ['smile', Smile, 'улыбка настроение дневник', 'smile mood diary'], ['baby', Baby, 'ребенок дети малыш', 'baby child kids'], ['paw', PawPrint, 'лапа питомцы животные', 'paw pets animals'],
  ['cat', Cat, 'кот кошка', 'cat kitten'], ['dog', Dog, 'собака пес', 'dog puppy'], ['bird', Bird, 'птица', 'bird'], ['fish', Fish, 'рыба рыбалка аквариум', 'fish fishing aquarium'],
  ['bug', Bug, 'жук баг ошибки', 'bug beetle errors'], ['leaf', Leaf, 'лист природа эко', 'leaf nature eco'], ['sprout', Sprout, 'росток растения дача огород', 'sprout plants garden'],
  ['flower', Flower2, 'цветок сад', 'flower garden'], ['tree', TreePine, 'елка дерево лес новый год', 'tree forest christmas new year'], ['sun', Sun, 'солнце лето день', 'sun summer day'],
  ['moon', Moon, 'луна ночь сон', 'moon night sleep'], ['cloud', Cloud, 'облако погода', 'cloud weather'], ['snow', Snowflake, 'снежинка зима холод', 'snowflake winter cold'],
  ['umbrella', Umbrella, 'зонт дождь страховка', 'umbrella rain insurance'], ['flame', Flame, 'огонь пламя срочно горячее', 'fire flame urgent hot'], ['zap', Zap, 'молния энергия быстро', 'lightning energy fast'],
  ['lab', FlaskConical, 'колба наука химия эксперименты', 'flask science chemistry experiments'], ['micro', Microscope, 'микроскоп исследования биология', 'microscope research biology'],
  ['doctor', Stethoscope, 'стетоскоп врач медицина', 'stethoscope doctor medicine'], ['pill', Pill, 'таблетка лекарства аптека', 'pill medicine pharmacy'], ['bed', BedDouble, 'кровать сон отель спальня', 'bed sleep hotel bedroom'],
  ['sofa', Sofa, 'диван мебель интерьер отдых', 'sofa furniture interior rest'], ['wrench', Wrench, 'гаечный ключ ремонт настройки', 'wrench repair settings tools'], ['hammer', Hammer, 'молоток стройка инструменты', 'hammer construction tools'],
  ['scissors', Scissors, 'ножницы рукоделие шитье', 'scissors crafts sewing'], ['puzzle', Puzzle, 'пазл головоломка разное', 'puzzle misc'], ['trophy', Trophy, 'кубок победа достижения', 'trophy cup victory achievement'],
  ['medal', Medal, 'медаль награды', 'medal awards'], ['crown', Crown, 'корона главное', 'crown main king'], ['gem', Gem, 'алмаз ценное драгоценности', 'diamond gem precious jewelry'],
  ['lock', Lock, 'замок секрет пароли', 'lock secret passwords'], ['key', Key, 'ключ доступ пароли', 'key access passwords'], ['shield', Shield, 'щит защита безопасность', 'shield protection security'],
  ['box', Box, 'коробка склад посылки', 'box storage parcels'], ['archive', Archive, 'архив старое', 'archive old'], ['anchor', Anchor, 'якорь море основное', 'anchor sea base'],
  ['ghost', Ghost, 'привидение странное хэллоуин', 'ghost weird halloween'], ['infinity', InfinityIcon, 'бесконечность всегда', 'infinity forever'],
];
const BY_KEY = Object.fromEntries(ICON_SET.map(([k, node]) => [k, node]));

const lucide = (node, size) => createElement(node, { width: size, height: size, 'stroke-width': Math.round((36 / size) * 100) / 100, 'aria-hidden': 'true' });

/** «i:star#e5484d» — значок своего цвета; «i:#e5484d» — обычный значок папки этого цвета. */
export const iconColor = (value) => value?.match(/#[0-9a-f]{6}$/i)?.[0] || '';
const iconBase = (value) => (iconColor(value) ? value.slice(0, -7) : value || '');

function tint(svg, color) {
  if (!color) return svg;
  svg.classList.add('duo');
  svg.style.color = color;
  svg.style.fill = `color-mix(in srgb, ${color} 24%, transparent)`;
  return svg;
}

/** Рисует значение "e:…", "i:…" или "a:файл"; null — значения нет или оно незнакомо. */
export function glyph(value, size) {
  if (!value) return null;
  const color = iconColor(value);
  const base = iconBase(value);
  const kind = base.slice(0, 2);
  const rest = base.slice(2);
  if (base === 'i:') return color ? tint(icon('folder', size), color) : null;
  if (kind === 'e:') return h('span', { class: 'emo', style: `font-size:${Math.round(size * 0.92)}px` }, rest);
  if (kind === 'i:' && BY_KEY[rest]) {
    const svg = lucide(BY_KEY[rest], size);
    svg.classList.add('duo');
    svg.dataset.icon = rest;
    return tint(svg, color);
  }
  if (kind === 'a:' && /^\w+\.\w+$/.test(rest)) return h('img', { src: `assets/${rest}`, alt: '', draggable: 'false' });
  return null;
}

/** Круглая аватарка заметки. */
export function avatarNode(value, size, cls = '') {
  const inner = glyph(value, value?.startsWith('a:') ? size : Math.round(size * 0.58));
  return inner && h('span', { class: `av ${cls}`, style: `--s:${size}px`, 'data-av': value }, inner);
}

const norm = (s) => s.toLowerCase().replaceAll('ё', 'е');
let emojiList = null;
const loadEmoji = async () => (emojiList ||= await (await fetch('/emoji.json')).json());

// Сетка выбора: столбцы, высота строки с промежутком и сколько строк держать в окне (видимые и запас).
const COLS = 7;
const CELL = 44;
const VISIBLE = 9;

/**
 * Окно выбора значка. icons — свой набор, emoji — эмодзи, extra — дополнительные кнопки снизу.
 */
export function iconPicker(anchor, { icons = true, emoji = true, value = '', onPick, extra = [], plain = false }) {
  let color = iconColor(value);
  let tab = value.startsWith('e:') || !icons ? 'e' : 'i';
  const grid = h('div', { class: 'pick-grid', role: 'listbox' });
  const search = h('input', { class: 'field', placeholder: L('Поиск по названию'), spellcheck: 'false', 'aria-label': L('Поиск по названию') });
  let found = [];
  let tiles = new globalThis.Map();
  let painted = '';

  const choose = (v) => { closeMenu(); Promise.resolve(onPick(v.startsWith('i:') ? v + color : v)).catch(fail); };
  const tile = (v, title) => h('button', {
    type: 'button', class: `tile${v === iconBase(value) ? ' on' : ''}${v.startsWith('e:') ? ' plain' : ''}`, title, 'aria-label': title,
    onclick: () => choose(v),
  }, glyph(v, v.startsWith('e:') ? 24 : 19));

  // Эмодзи полторы тысячи: в окне живут только видимые строки, поэтому прокрутка не тяжелеет.
  const sizer = h('div', { class: 'pick-sizer' });
  const rows = h('div', { class: 'pick-rows' });
  sizer.append(rows);
  const paint = () => {
    const first = Math.max(0, Math.floor(grid.scrollTop / CELL) - 1);
    const last = first + VISIBLE;
    const range = `${first}:${last}`;
    if (range === painted) return;
    painted = range;
    rows.style.transform = `translateY(${first * CELL}px)`;
    rows.replaceChildren(...found.slice(first * COLS, last * COLS).map(([v, title]) => {
      if (!tiles.has(v)) tiles.set(v, tile(v, title));
      return tiles.get(v);
    }));
  };
  // Цвет значка: «как акцент», готовые цвета или свой. Уже выбранный значок перекрашивается сразу.
  const setColor = (next) => {
    color = next;
    showColor();
    const base = iconBase(value);
    if (!base.startsWith('i:') && !(plain && !base)) return;
    value = (base || 'i:') + color;
    if (value === 'i:') value = '';
    Promise.resolve(onPick(value)).catch(fail);
  };
  const dot = (c, title) => h('button', { type: 'button', class: `swatch${c ? '' : ' auto'}`, style: c ? `--c:${c}` : '', 'data-c': c, title, 'aria-label': title, onclick: () => setColor(c) });
  const own = h('input', { type: 'color', class: 'color', value: color || DEFAULT_ACCENT, title: L('Свой цвет'), 'aria-label': L('Свой цвет'), onchange: (e) => setColor(e.target.value) });
  const colors = h('div', { class: 'pick-colors' }, dot('', L('Как цветовой акцент')), ACCENTS.map(([name, c]) => dot(c, name)), own);
  const showColor = () => {
    for (const b of colors.querySelectorAll('.swatch')) b.classList.toggle('on', b.dataset.c === color);
    grid.classList.toggle('tinted', Boolean(color));
    grid.style.setProperty('--tint', color);
    colors.hidden = tab !== 'i';
  };
  const draw = async () => {
    const words = norm(search.value).split(/\s+/).filter(Boolean);
    const fits = (text) => words.every((w) => text.includes(w));
    // Ищем по словам обоих языков, подпись берём на языке интерфейса.
    const list = tab === 'i' ? ICON_SET.map(([k, , ru, en]) => [`i:${k}`, ru, en])
      : (await loadEmoji()).map(([e, ru, en]) => [`e:${e}`, ru, en]);
    found = list.filter(([, ru, en]) => fits(`${ru} ${en}`))
      .map(([v, ru, en]) => [v, (lang === 'en' ? en : ru).split(' ').slice(0, 3).join(' ')]);
    tiles = new globalThis.Map();
    painted = '';
    sizer.style.height = `${Math.max(0, Math.ceil(found.length / COLS) * CELL - (CELL - 36))}px`;
    grid.replaceChildren(found.length ? sizer : h('p', { class: 'hint center' }, L('Ничего не найдено')));
    grid.scrollTop = 0;
    paint();
  };
  grid.addEventListener('scroll', paint, { passive: true });
  search.addEventListener('input', () => draw().catch(fail));
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter' && found[0]) { e.preventDefault(); choose(found[0][0]); } });

  const tabs = icons && emoji ? h('div', { class: 'segmented' }, [['i', L('Значки')], ['e', L('Эмодзи')]].map(([key, label]) => h('button', {
    type: 'button', class: key === tab ? 'on' : '',
    onclick: (e) => {
      tab = key;
      [...e.currentTarget.parentElement.children].forEach((c) => c.classList.toggle('on', c === e.currentTarget));
      showColor();
      draw().catch(fail);
    },
  }, label))) : null;

  const buttons = [...extra, value ? { label: L('Убрать'), action: () => choose('') } : null].filter(Boolean)
    .map((b) => h('button', { type: 'button', class: 'btn small', onclick: () => { closeMenu(); Promise.resolve(b.action()).catch(fail); } }, b.label));
  showColor();
  popover(h('div', { class: 'picker-pop' }, tabs, search, icons ? colors : null, grid, buttons.length ? h('div', { class: 'buttons' }, buttons) : null), anchor);
  draw().catch(fail);
  search.focus();
}

/** Картинка для аватарки: квадрат из середины, 320 пикселей — хватает и для крупного просмотра. */
export async function squareImage(file) {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const canvas = h('canvas', { width: 320, height: 320 });
  canvas.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 320, 320);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.9));
}
