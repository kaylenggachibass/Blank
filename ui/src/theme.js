import { L } from './i18n.js';
// Тема и акцент: общие для главного окна и окна быстрой заметки.
export const isDarkTheme = ({ theme = 'system' }, systemDark) => theme === 'dark' || (theme === 'system' && systemDark);

export const DEFAULT_ACCENT = '#66b3d1';

// До версии 2.7 по умолчанию был жёлтый, и он записывался в настройки вместе с остальными.
// Без метки palette такой жёлтый никто не выбирал — вместо него берём нынешний цвет по умолчанию.
export const accentOf = ({ accent = DEFAULT_ACCENT, palette }) => (accent === '#e5a50a' && !palette ? DEFAULT_ACCENT : accent);

export function paintTheme(settings, systemDark) {
  const { fontSize = 16 } = settings;
  const accent = accentOf(settings);
  const root = document.documentElement;
  const dark = isDarkTheme(settings, systemDark);
  root.dataset.theme = dark ? 'dark' : 'light';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  root.style.setProperty('--accent', accent);
  // Чёрный или белый текст на акценте — что контрастнее.
  root.style.setProperty('--on-accent', luminance > 0.3 ? '#1c1f27' : '#ffffff');
  root.style.setProperty('--font-size', `${fontSize}px`);
  return dark;
}

export const ACCENTS = [
  [L('Голубой'), DEFAULT_ACCENT], [L('Жёлтый'), '#e5a50a'], [L('Оранжевый'), '#f2721a'], [L('Красный'), '#e5484d'], [L('Розовый'), '#e54697'],
  [L('Фиолетовый'), '#8b5cf6'], [L('Синий'), '#2f7cf6'], [L('Бирюзовый'), '#0f9d9d'], [L('Зелёный'), '#2f9e5b'], [L('Графит'), '#64748b'],
];
