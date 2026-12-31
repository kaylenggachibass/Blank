// Импорт заметок: отдельные файлы (TXT, Markdown, HTML) и ZIP-архивы с папками и вложениями.
import { marked } from 'marked';
import { L } from './i18n.js';

const NOTE = /\.(md|markdown|txt|html?)$/i;
const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'];
const AUDIO = ['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'weba'];
const VIDEO = ['mp4', 'm4v', 'mov', 'ogv'];
const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', webm: 'video/webm', mp4: 'video/mp4', pdf: 'application/pdf',
};
const EXT = Object.fromEntries(Object.entries(TYPES).map(([ext, type]) => [type, ext]));
const MAX_ENTRY = 200 * 1024 * 1024;

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const extension = (name) => /\.([a-z0-9]{1,8})$/i.exec(name || '')?.[1].toLowerCase() || '';
const baseName = (path) => path.split('/').pop();

/** Текст файла. Старые русские файлы часто в Windows-1251. */
export function decodeText(bytes) {
  const text = new TextDecoder('utf-8').decode(bytes);
  return text.includes('\ufffd') ? new TextDecoder('windows-1251').decode(bytes) : text;
}

/** Превращает содержимое файла в HTML, понятный редактору. Разбор идёт в отдельном документе без выполнения скриптов. */
export async function fileToHtml(file) {
  const ext = extension(file.name);
  const text = decodeText(await file.arrayBuffer());
  if (ext === 'txt') {
    // [attachments/имя] — место вложения, так их помечает наш экспорт в TXT.
    return text.replace(/\r?\n$/, '').split(/\r?\n/).map((l) => `<p>${escapeHtml(l)
      .replace(/\[(attachments\/[^\]]+)\]/g, (_, path) => `<a data-marker href="${path}">${baseName(path)}</a>`)}</p>`).join('');
  }
  const source = ext === 'md' || ext === 'markdown' ? marked.parse(text) : text;
  const doc = new DOMParser().parseFromString(source, 'text/html');
  doc.querySelectorAll('script, style, title, [data-export]').forEach((e) => e.remove());
  for (const list of doc.querySelectorAll('ul')) {
    const boxes = [...list.children].map((li) => li.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]'));
    if (!boxes.length || boxes.some((b) => !b)) continue;
    list.setAttribute('data-type', 'taskList');
    [...list.children].forEach((li, i) => {
      li.setAttribute('data-type', 'taskItem');
      li.setAttribute('data-checked', String(boxes[i].hasAttribute('checked')));
      boxes[i].remove();
    });
  }
  return doc.body.innerHTML;
}

/** Оглавление ZIP и чтение файлов из него по требованию: весь архив в память не берётся. */
export async function readZip(file) {
  const view = async (from, length) => new DataView(await file.slice(from, from + length).arrayBuffer());
  const big = (v, at) => Number(v.getBigUint64(at, true));
  const bad = () => new Error(L('Не удалось прочитать ZIP-архив'));
  const tailAt = Math.max(0, file.size - 65557 - 20);
  const tail = await view(tailAt, file.size - tailAt);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw bad();
  let count = tail.getUint16(end + 10, true);
  let size = tail.getUint32(end + 12, true);
  let start = tail.getUint32(end + 16, true);
  if (end >= 20 && tail.getUint32(end - 20, true) === 0x07064b50) {
    const z = await view(big(tail, end - 12), 56);
    [count, size, start] = [big(z, 32), big(z, 40), big(z, 48)];
  }
  const dir = await view(start, size);
  const entries = new Map();
  for (let at = 0, i = 0; i < count; i++) {
    if (at + 46 > dir.byteLength || dir.getUint32(at, true) !== 0x02014b50) throw bad();
    const flags = dir.getUint16(at + 8, true);
    const method = dir.getUint16(at + 10, true);
    let packed = dir.getUint32(at + 20, true);
    let plain = dir.getUint32(at + 24, true);
    const nameLength = dir.getUint16(at + 28, true);
    const extraLength = dir.getUint16(at + 30, true);
    let offset = dir.getUint32(at + 42, true);
    const name = new Uint8Array(dir.buffer, at + 46, nameLength);
    // Без пометки UTF-8 русские имена в архивах Windows записаны в CP866.
    const path = new TextDecoder(flags & 0x800 ? 'utf-8' : 'ibm866').decode(name).replace(/\\/g, '/');
    for (let e = at + 46 + nameLength, stop = e + extraLength; e + 4 <= stop; e += 4 + dir.getUint16(e + 2, true)) {
      if (dir.getUint16(e, true) !== 1) continue;
      let p = e + 4;
      if (plain === 0xffffffff) { plain = big(dir, p); p += 8; }
      if (packed === 0xffffffff) { packed = big(dir, p); p += 8; }
      if (offset === 0xffffffff) offset = big(dir, p);
    }
    at += 46 + nameLength + extraLength + dir.getUint16(at + 32, true);
    if (path.endsWith('/') || plain > MAX_ENTRY || flags & 1) continue;
    entries.set(path, {
      async blob(type = '') {
        const head = await view(offset, 30);
        const from = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const data = file.slice(from, from + packed);
        if (method === 0) return data.slice(0, data.size, type);
        if (method !== 8) throw bad();
        const raw = await new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
        return raw.slice(0, raw.size, type);
      },
    });
  }
  return entries;
}

/** Путь из ссылки внутри заметки относительно её папки в архиве. */
function resolve(dir, url) {
  let path = url;
  try { path = decodeURIComponent(url); } catch { /* в имени есть настоящий знак % */ }
  const parts = [...dir];
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/**
 * Заметки из выбранного файла: { dir, name, html(), find(url) }.
 * find отдаёт файл, на который заметка ссылается по относительному пути (только из архива).
 */
export async function notesIn(file) {
  if (extension(file.name) !== 'zip') return [{ dir: [], name: file.name, html: () => fileToHtml(file), find: async () => null }];
  const entries = await readZip(file);
  const notes = [];
  for (const [path, entry] of entries) {
    const dir = path.split('/');
    const name = dir.pop();
    if (!NOTE.test(name) || dir.includes('attachments') || dir[0] === '__MACOSX') continue;
    notes.push({
      dir,
      name,
      html: async () => fileToHtml(new File([await entry.blob()], name)),
      find: async (url) => {
        const found = entries.get(resolve(dir, url));
        return found ? found.blob(TYPES[extension(url)] || '') : null;
      },
    });
  }
  return notes;
}

/** webm бывает и звуком, и видео: различаем по наличию картинки. */
export function mediaKind(blob) {
  return new Promise((done) => {
    const probe = document.createElement('video');
    const url = URL.createObjectURL(blob);
    const finish = (kind) => { URL.revokeObjectURL(url); done(kind); };
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => finish(probe.videoWidth ? 'video' : 'audio');
    probe.onerror = () => finish(null);
    probe.src = url;
  });
}

/**
 * Переносит в программу всё, на что ссылается документ: data:-адреса и файлы из архива.
 * put(blob, ext) сохраняет файл и отдаёт его адрес. Возвращает число ненайденных вложений.
 */
export async function embed(doc, find, put) {
  let missing = 0;
  const local = (url) => /^(\.\/)?attachments\//.test(url || '');
  const get = async (url) => {
    if (url?.startsWith('data:')) return (await fetch(url)).blob();
    if (!local(url)) return null;
    const blob = await find(url);
    if (!blob) missing++;
    return blob;
  };
  const save = (blob, name) => put(blob, extension(name) || EXT[blob.type.split(';')[0]] || 'bin');
  // Картинка предпросмотра ссылки лежит внутри карточки.
  for (const card of doc.querySelectorAll('[data-link-card]')) {
    const img = card.querySelector('img');
    if (!img) continue;
    const blob = await get(img.getAttribute('src'));
    if (blob) card.setAttribute('data-image', await save(blob, img.getAttribute('src').startsWith('data:') ? '' : img.getAttribute('src')));
    else card.removeAttribute('data-image');
    card.querySelectorAll('img').forEach((e) => e.remove());
  }
  for (const img of doc.querySelectorAll('img[src]')) {
    const url = img.getAttribute('src');
    const blob = await get(url);
    if (blob) img.setAttribute('src', await save(blob, url.startsWith('data:') ? '' : url));
    else if (local(url)) img.replaceWith(`📎 ${img.getAttribute('alt') || baseName(url)}`);
  }
  for (const el of doc.querySelectorAll('audio[src], video[src], a[href]')) {
    const tag = el.tagName;
    const url = el.getAttribute(tag === 'A' ? 'href' : 'src');
    const blob = await get(url);
    if (!blob) continue;
    const linked = url.startsWith('data:') ? '' : url;
    const name = el.getAttribute('download') || el.getAttribute('data-name') || el.textContent.replace(/^📎\s*/, '').trim() || baseName(linked) || L('Файл');
    const ext = extension(linked) || extension(name) || EXT[blob.type.split(';')[0]] || 'bin';
    let kind = tag === 'AUDIO' ? 'audio' : tag === 'VIDEO' ? 'video' : el.getAttribute('title');
    if (kind !== 'audio' && kind !== 'video') kind = AUDIO.includes(ext) ? 'audio' : VIDEO.includes(ext) ? 'video' : ext === 'webm' ? await mediaKind(blob) : null;
    const src = await put(blob, ext);
    const node = doc.createElement(IMAGE.includes(ext) && el.hasAttribute('data-marker') ? 'img' : 'div');
    node.setAttribute(node.tagName === 'IMG' ? 'src' : 'data-src', src);
    node.setAttribute('data-name', name);
    if (node.tagName === 'DIV') {
      if (kind) { node.setAttribute('data-media', ''); node.setAttribute('data-kind', kind); }
      else { node.setAttribute('data-attachment', ''); node.setAttribute('data-size', blob.size); }
    }
    // Вложение — отдельный блок: если в абзаце есть и другой текст, ставим его следом.
    const paragraph = el.closest('p');
    if (!paragraph) el.replaceWith(node);
    else if (paragraph.textContent.trim() === el.textContent.trim() && paragraph.children.length === 1) paragraph.replaceWith(node);
    else { el.replaceWith(name); paragraph.after(node); }
  }
  return missing;
}
