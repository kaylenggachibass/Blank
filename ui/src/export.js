// Экспорт заметок: HTML, Markdown, простой текст и Word. Заметки с вложениями и пачки уходят ZIP-архивом.
import { L, lang } from './i18n.js';
import { assetName } from './editor.js';
import { docxParts } from './docx.js';
import { os } from './ui.js';

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function dataUrl(src) {
  const res = await fetch(src);
  if (!res.ok) return null;
  const blob = await res.blob();
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

/** link(src, name, картинка ли) отдаёт адрес, по которому вложение будет доступно из выгрузки, или null. */
async function standaloneHtml(title, html, link) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const card of doc.querySelectorAll('[data-link-card]')) {
    const link = card.querySelector('a');
    const image = card.getAttribute('data-image');
    if (assetName(image)) {
      const img = doc.createElement('img');
      img.setAttribute('src', image);
      img.setAttribute('data-size', 'small');
      img.setAttribute('alt', '');
      card.prepend(img);
    }
    const description = card.getAttribute('data-description');
    if (description && link) {
      const p = doc.createElement('p');
      p.textContent = description;
      link.after(p);
    }
  }
  // Карточка заметки вне программы — просто её название.
  for (const card of doc.querySelectorAll('[data-note-card]')) {
    const p = doc.createElement('p');
    p.textContent = card.textContent;
    card.replaceWith(p);
  }
  for (const img of doc.querySelectorAll('img')) {
    const src = img.getAttribute('src');
    if (assetName(src)) img.setAttribute('src', (await link(src, img.getAttribute('data-name'), true)) || '');
  }
  for (const el of doc.querySelectorAll('[data-attachment], [data-media]')) {
    const src = el.getAttribute('data-src');
    const name = el.getAttribute('data-name') || L('Файл');
    const url = assetName(src) && (await link(src, name, false));
    let node;
    if (url && el.hasAttribute('data-media')) {
      node = doc.createElement(el.getAttribute('data-kind') === 'video' ? 'video' : 'audio');
      node.setAttribute('controls', '');
      node.setAttribute('src', url);
      node.setAttribute('data-name', name);
    } else {
      node = doc.createElement('a');
      node.textContent = `📎 ${name}`;
      if (url) { node.setAttribute('href', url); node.setAttribute('download', name); }
    }
    el.replaceWith(node);
  }
  // Сноски: номер после слова, тексты под заметкой. data-export — чтобы импорт их не задвоил.
  const notes = new Map();
  for (const span of doc.querySelectorAll('span[data-footnote]')) {
    const id = span.getAttribute('data-footnote');
    if (!notes.has(id)) notes.set(id, { n: notes.size + 1, text: span.getAttribute('data-note') || '' });
    const sup = doc.createElement('sup');
    sup.setAttribute('data-export', '');
    sup.textContent = notes.get(id).n;
    span.title = notes.get(id).text;
    span.after(sup);
  }
  if (notes.size) {
    const list = doc.createElement('ol');
    list.setAttribute('data-export', '');
    list.className = 'notes';
    for (const { text } of notes.values()) list.append(Object.assign(doc.createElement('li'), { textContent: text }));
    doc.body.append(list);
  }
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
body{font:16px/1.6 "Segoe UI",system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#222}
img,video{max-width:100%}img[data-size=small]{width:240px}img[data-size=medium]{width:50%}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 10px;vertical-align:top}
pre{background:#f4f4f6;padding:12px;border-radius:8px}blockquote{border-left:3px solid #ccc;margin-left:0;padding-left:14px}
ul[data-type=taskList]{list-style:none;padding-left:0}ul[data-type=taskList] li{display:flex;gap:8px}ul[data-type=taskList] p{margin:0}
ul[data-dashed]{list-style-type:"–  "}[data-indent="1"]{margin-left:2em}[data-indent="2"]{margin-left:4em}[data-indent="3"]{margin-left:6em}
ol.notes{margin-top:32px;padding-top:12px;border-top:1px solid #ccc;font-size:14px;white-space:pre-wrap}
</style></head><body>
${doc.body.innerHTML}
</body></html>`;
}

function inline(node) {
  if (node.type === 'hardBreak') return '  \n';
  if (node.type === 'footnoteRef') return `[^${node.n}]`;
  if (node.type !== 'text') return '';
  let t = node.text;
  const marks = node.marks || [];
  const has = (m) => marks.some((x) => x.type === m);
  if (!has('code')) t = t.replace(/([\\`*_[\]])/g, '\\$1');
  if (has('code')) t = `\`${t}\``;
  if (has('bold')) t = `**${t}**`;
  if (has('italic')) t = `*${t}*`;
  if (has('strike')) t = `~~${t}~~`;
  if (has('underline')) t = `<u>${t}</u>`;
  if (has('highlight')) t = `==${t}==`;
  // Ссылка на другую заметку вне программы никуда не ведёт: остаётся только текст.
  const link = marks.find((x) => x.type === 'link' && !x.attrs.href.startsWith('note://'));
  if (link) t = `[${t}](${link.attrs.href})`;
  return t;
}

async function block(node, link, indent = '') {
  const text = () => (node.content || []).map(inline).join('');
  const children = async (pad = indent) => {
    const out = [];
    for (const c of node.content || []) out.push(await block(c, link, pad));
    return out;
  };
  switch (node.type) {
    case 'doc': return (await children()).join('\n\n');
    case 'heading': return `${'#'.repeat(node.attrs.level)} ${text()}`;
    case 'paragraph': return indent + text();
    case 'codeBlock': return `\`\`\`\n${(node.content || []).map((c) => c.text).join('')}\n\`\`\``;
    case 'blockquote': return (await children()).join('\n\n').replace(/^/gm, '> ');
    case 'horizontalRule': return '---';
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      const out = [];
      let n = node.attrs?.start || 1;
      for (const item of node.content || []) {
        const mark = node.type === 'orderedList' ? `${n++}. ` : node.type === 'taskList' ? `- [${item.attrs.checked ? 'x' : ' '}] ` : '- ';
        const parts = [];
        for (const c of item.content || []) parts.push(await block(c, link));
        const pad = ' '.repeat(mark.startsWith('- [') ? 2 : mark.length);
        out.push(indent + mark + parts.join('\n').replace(/\n/g, `\n${indent}${pad}`));
      }
      return out.join('\n');
    }
    case 'table': {
      const rows = [];
      for (const row of node.content || []) {
        const cells = [];
        for (const cell of row.content || []) {
          const parts = [];
          for (const c of cell.content || []) parts.push(await block(c, link));
          cells.push(parts.join(' ').replace(/\|/g, '\\|').replace(/\n/g, ' '));
        }
        rows.push(`| ${cells.join(' | ')} |`);
        if (rows.length === 1) rows.push(`|${cells.map(() => ' --- |').join('')}`);
      }
      return rows.join('\n');
    }
    case 'image': {
      const url = assetName(node.attrs.src) ? await link(node.attrs.src, node.attrs.name, true) : node.attrs.src;
      return `![${node.attrs.name || ''}](${url || ''})`;
    }
    case 'linkCard': return `[${(node.attrs.title || node.attrs.href).replace(/([[\]])/g, '\\$1')}](${node.attrs.href})`;
    case 'noteCard': return node.attrs.title || L('Заметка');
    case 'attachment':
    case 'media': {
      const name = node.attrs.name || L('Файл');
      const url = assetName(node.attrs.src) && (await link(node.attrs.src, name, false));
      const kind = node.type === 'media' ? ` "${node.attrs.kind === 'video' ? 'video' : 'audio'}"` : '';
      return url ? `[📎 ${name.replace(/([[\]])/g, '\\$1')}](${url}${kind})` : `📎 ${name}`;
    }
    default: return (await children()).join('\n');
  }
}

/** Простой текст с пометками списков: то, что видно в заметке, без оформления. */
function plain(node) {
  const text = () => (node.content || []).map((c) => (c.type === 'hardBreak' ? '\n' : c.type === 'footnoteRef' ? ` [${c.n}]` : c.text || '')).join('');
  const join = (sep = '\n') => (node.content || []).map(plain).join(sep);
  switch (node.type) {
    case 'doc': return join();
    case 'heading':
    case 'paragraph':
    case 'codeBlock': return text();
    case 'horizontalRule': return '----------';
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      let n = node.attrs?.start || 1;
      return (node.content || []).map((item) => {
        const mark = node.type === 'orderedList' ? `${n++}. `
          : node.type === 'taskList' ? (item.attrs.checked ? '☑ ' : '☐ ') : node.attrs?.dashed ? '– ' : '• ';
        return mark + (item.content || []).map(plain).join('\n').replace(/\n/g, `\n${' '.repeat(mark.length)}`);
      }).join('\n');
    }
    case 'table': return (node.content || []).map((row) => (row.content || []).map((cell) => (cell.content || []).map(plain).join(' ')).join('\t')).join('\n');
    case 'image': return `[${node.file || node.attrs.name || L('Изображение')}]`;
    case 'linkCard': return node.attrs.title ? `${node.attrs.title} (${node.attrs.href})` : node.attrs.href;
    case 'noteCard': return node.attrs.title || L('Заметка');
    case 'attachment':
    case 'media': return node.file ? `[${node.file}]` : `📎 ${node.attrs.name || L('Файл')}`;
    default: return join();
  }
}

/** Ставит после слов со сноской номера и собирает тексты сносок. */
function withFootnotes(doc) {
  const notes = [];
  const numbers = new Map();
  const of = (node) => node?.marks?.find((m) => m.type === 'footnote')?.attrs;
  const walk = (node) => {
    if (!node.content) return node;
    const content = [];
    node.content.forEach((child, i) => {
      content.push(walk(child));
      const note = of(child);
      if (!note || of(node.content[i + 1])?.id === note.id) return;
      if (!numbers.has(note.id)) numbers.set(note.id, notes.push(note.note || ''));
      content.push({ type: 'footnoteRef', n: numbers.get(note.id) });
    });
    return { ...node, content };
  };
  return { tree: walk(doc), notes };
}

const FILES = ['image', 'attachment', 'media'];
const hasFiles = (node, kinds = FILES) => (kinds.includes(node.type) && Boolean(assetName(node.attrs.src))) || (node.content || []).some((c) => hasFiles(c, kinds));

/** Части документа Word для заметки: картинки внутри него, прочие вложения — по ссылкам link. */
function toDocx(title, doc, link) {
  const { tree, notes } = withFootnotes(doc);
  return docxParts(title, tree, notes, link);
}

/** В простом тексте вложение помечается местом, куда оно легло: [attachments/имя]. */
async function markFiles(node, link) {
  if (FILES.includes(node.type) && assetName(node.attrs.src)) {
    const url = await link(node.attrs.src, node.attrs.name, node.type === 'image');
    return { ...node, file: url && decodeURIComponent(url) };
  }
  if (!node.content) return node;
  const content = [];
  for (const child of node.content) content.push(await markFiles(child, link));
  return { ...node, content };
}

async function convert(format, doc, link) {
  const { tree, notes } = withFootnotes(format === 'txt' ? await markFiles(doc, link) : doc);
  const tail = (line) => (notes.length ? `\n\n${notes.map(line).join('\n')}` : '');
  if (format === 'md') return `${await block(tree, link)}${tail((t, i) => `[^${i + 1}]: ${t.replace(/\n/g, '\n    ')}`)}\n`;
  // Блокноту Windows привычнее переводы строк CR LF.
  return `${plain(tree)}${tail((t, i) => `[${i + 1}] ${t}`)}\n`.replace(/\r?\n/g, '\r\n');
}

/** Имя файла или папки, допустимое в Windows. */
function cleanName(name, fallback) {
  const clean = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  if (!clean || /^\.+$/.test(clean)) return fallback;
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean;
}

/** Свободное имя в папке: регистр букв для Windows не различается. */
function freeName(used, dir, stem, ext) {
  for (let n = 1; ; n++) {
    const name = `${stem}${n > 1 ? ` (${n})` : ''}${ext}`;
    const key = `${dir}/${name}`.toLowerCase();
    if (!used.has(key)) { used.add(key); return name; }
  }
}

/**
 * Одна заметка через окно «Сохранить как». HTML — одним файлом со всем внутри, остальное с вложениями — ZIP.
 * Картинки в документе Word лежат внутри, поэтому ZIP нужен ему только ради других вложений.
 */
export async function exportNote(format, editor, title) {
  const safe = cleanName(title, L('Заметка'));
  const single = (body) => os('export', { filename: `${safe}.${format}`, ext: format }, body);
  if (format === 'html') return single(await standaloneHtml(safe, editor.getHTML(), (src) => dataUrl(src)));
  const doc = editor.getJSON();
  if (hasFiles(doc, format === 'docx' ? ['attachment', 'media'] : FILES)) return exportMany(format, safe, [{ note: { title: safe }, dir: [] }], async () => doc);
  if (format !== 'docx') return single(await convert(format, doc, async () => null));
  const parts = await toDocx(safe, doc, async () => null);
  return os('export-many', {}, JSON.stringify({ root: safe, ext: 'docx', ...parts }));
}

/**
 * Заметки с вложениями в ZIP-архив root. entries: [{ note, dir }], где dir — список вложенных папок;
 * load(note) отдаёт содержимое заметки: для HTML — разметку, для остальных — дерево редактора.
 */
export async function exportMany(format, root, entries, load) {
  const used = new Set();
  const copies = new Map();
  const files = [];
  const assets = [];
  const docs = [];
  for (const { note, dir } of entries) {
    const folder = dir.map((d) => cleanName(d, L('Без названия'))).join('/');
    const at = (path) => (folder ? `${folder}/${path}` : path);
    const link = async (src, name, image) => {
      const asset = assetName(src);
      const key = `${folder}/${asset}`;
      if (!copies.has(key)) {
        const ext = asset.slice(asset.lastIndexOf('.'));
        const stem = cleanName(String(name || '').replace(/\.\w+$/, ''), image ? L('Изображение') : L('Файл')).replace(/[[\]]/g, ' ');
        const file = freeName(used, at('attachments'), stem, ext);
        assets.push({ asset, path: at(`attachments/${file}`) });
        copies.set(key, `attachments/${encodeURIComponent(file).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))}`);
      }
      return copies.get(key);
    };
    const title = cleanName(note.title, L('Заметка'));
    const content = await load(note);
    const body = format === 'docx' ? await toDocx(title, content, link)
      : format === 'html' ? await standaloneHtml(title, content, link) : await convert(format, content, link);
    const path = at(freeName(used, folder, title, `.${format}`));
    if (format === 'docx') docs.push({ path, ...body });
    else files.push({ path, text: body });
  }
  const result = await os('export-many', {}, JSON.stringify({ root: cleanName(root, 'Blank'), files, assets, docs }));
  return { ...result, count: files.length + docs.length };
}
