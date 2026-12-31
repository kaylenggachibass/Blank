// Экспорт в Word: из дерева заметки собираются части документа .docx — это ZIP с XML внутри,
// его складывает ядро. Картинки лежат в документе, прочие вложения — рядом, в attachments.
import { L, lang } from './i18n.js';
import { assetName } from './editor.js';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
  + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
  + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
  + 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
  + 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const DOC_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// Лист A4 с полями 2 см: ширина текста в двадцатых долях пункта и в единицах рисунка (EMU).
const PAGE = { w: 11906, h: 16838, margin: 1134 };
const TEXT_TWIPS = PAGE.w - 2 * PAGE.margin;
const EMU_PER_TWIP = 635;
const EMU_PER_PX = 9525;
const MAX_HEIGHT = 8_200_000;

/** Только то, что может лежать в XML: без управляющих символов и половинок суррогатных пар. */
const esc = (value) => String(value)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Цвет в виде RRGGBB; браузер сам разбирает и названия, и rgb(). */
function hex(color) {
  if (!color) return null;
  const ctx = (hex.ctx ||= document.createElement('canvas').getContext('2d'));
  ctx.fillStyle = '#000000';
  ctx.fillStyle = color;
  const v = ctx.fillStyle;
  return /^#[0-9a-f]{6}$/i.test(v) ? v.slice(1).toUpperCase() : null;
}

const toBase64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** Поворот снимка из EXIF: Word не повернёт его сам, и такую картинку надо перерисовать. */
async function rotated(blob) {
  const v = new DataView(await blob.slice(0, 256 * 1024).arrayBuffer());
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return false;
  for (let at = 2; at + 4 <= v.byteLength;) {
    const marker = v.getUint16(at);
    const size = v.getUint16(at + 2);
    if (marker === 0xffe1 && at + 18 <= v.byteLength && v.getUint32(at + 4) === 0x45786966) {
      const tiff = at + 10;
      const little = v.getUint16(tiff) === 0x4949;
      let entry = tiff + v.getUint32(tiff + 4, little);
      const count = entry + 2 <= v.byteLength ? v.getUint16(entry, little) : 0;
      for (let i = 0; i < count && entry + 14 <= v.byteLength; i++, entry += 12) {
        if (v.getUint16(entry + 2, little) === 0x0112) return v.getUint16(entry + 10, little) > 1;
      }
      return false;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return false;
    at += 2 + size;
  }
  return false;
}

/** Картинка для документа: размеры и то, что в него положить. Word понимает PNG, JPEG и GIF — прочее переводим в PNG. */
async function readImage(src) {
  try {
    const res = await fetch(src);
    if (!res.ok) return null;
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;
    const type = blob.type === 'image/jpeg' && (await rotated(blob)) ? '' : blob.type;
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif' }[type];
    if (ext && assetName(src)) return { width, height, ext, asset: assetName(src) };
    let data = blob;
    if (!ext) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      data = await new Promise((done) => canvas.toBlob(done, 'image/png'));
    }
    return { width, height, ext: ext || 'png', base64: await toBase64(data) };
  } catch {
    return null; // не картинка или не открылась
  }
}

const run = (text, props = '') => {
  const body = String(text).split(/(\n|\t)/).map((part) => {
    if (part === '\n') return '<w:br/>';
    if (part === '\t') return '<w:tab/>';
    return part ? `<w:t xml:space="preserve">${esc(part)}</w:t>` : '';
  }).join('');
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${body}</w:r>`;
};

/** Порядок свойств задан форматом: Word не открывает документ, где он нарушен. */
function paragraph(content, { style, num, border, ind, jc } = {}) {
  const props = [
    style && `<w:pStyle w:val="${style}"/>`,
    num && `<w:numPr><w:ilvl w:val="${num.level}"/><w:numId w:val="${num.id}"/></w:numPr>`,
    border,
    ind ? `<w:ind w:left="${ind}"/>` : '',
    jc && `<w:jc w:val="${jc}"/>`,
  ].filter(Boolean).join('');
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content}</w:p>`;
}

// Номера списков: маркеры, тире, пустой и отмеченный флажок; нумерованные списки заводят свои.
const BULLETS = 1, DASHES = 2, UNCHECKED = 3, CHECKED = 4, ORDERED = 2;

function numbering(ordered) {
  const level = (i, format, text, font) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>`
    + `<w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr>`
    + `${font ? `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/></w:rPr>` : ''}</w:lvl>`;
  const nine = (make) => [0, 1, 2, 3, 4, 5, 6, 7, 8].map(make).join('');
  const lists = [
    nine((i) => level(i, 'bullet', ['•', '◦', '▪'][i % 3])),
    nine((i) => level(i, 'bullet', '–')),
    nine((i) => level(i, ['decimal', 'lowerLetter', 'lowerRoman'][i % 3], `%${i + 1}.`)),
    nine((i) => level(i, 'bullet', '☐', 'Segoe UI Symbol')),
    nine((i) => level(i, 'bullet', '☑', 'Segoe UI Symbol')),
  ];
  const num = (id, list, extra = '') => `<w:num w:numId="${id}"><w:abstractNumId w:val="${list}"/>${extra}</w:num>`;
  return `${HEAD}<w:numbering ${NS}>${lists.map((l, i) => `<w:abstractNum w:abstractNumId="${i}">${l}</w:abstractNum>`).join('')}`
    + num(BULLETS, 0) + num(DASHES, 1) + num(UNCHECKED, 3) + num(CHECKED, 4)
    + ordered.map((o) => num(o.id, ORDERED, `<w:lvlOverride w:ilvl="${o.level}"><w:startOverride w:val="${o.start}"/></w:lvlOverride>`)).join('')
    + '</w:numbering>';
}

function styles() {
  const style = (type, id, name, p, r) => `<w:style w:type="${type}" w:styleId="${id}"${id === 'Normal' ? ' w:default="1"' : ''}><w:name w:val="${name}"/>`
    + `${type === 'paragraph' && id !== 'Normal' ? '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>' : ''}<w:qFormat/>`
    + `${p ? `<w:pPr>${p}</w:pPr>` : ''}${r ? `<w:rPr>${r}</w:rPr>` : ''}</w:style>`;
  const heading = (n, size, before) => style('paragraph', `Heading${n}`, `heading ${n}`,
    `<w:keepNext/><w:spacing w:before="${before}" w:after="120"/><w:outlineLvl w:val="${n - 1}"/>`, `<w:b/><w:sz w:val="${size}"/>`);
  return `${HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr>`
    + '<w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI" w:eastAsia="Segoe UI" w:cs="Segoe UI"/>'
    + `<w:sz w:val="22"/><w:lang w:val="${lang === 'en' ? 'en-GB' : 'ru-RU'}"/></w:rPr></w:rPrDefault>`
    + '<w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + style('paragraph', 'Normal', 'Normal', '', '')
    + heading(1, 40, 120) + heading(2, 30, 240) + heading(3, 24, 200)
    + style('paragraph', 'ListParagraph', 'List Paragraph', '<w:spacing w:after="40"/>', '')
    + style('paragraph', 'Quote', 'Quote', '<w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="BFBFBF"/></w:pBdr><w:ind w:left="360"/>', '<w:color w:val="595959"/>')
    + style('paragraph', 'Code', 'Code', '<w:shd w:val="clear" w:color="auto" w:fill="F4F4F6"/><w:spacing w:line="240" w:lineRule="auto"/>', '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/>')
    + style('paragraph', 'TableText', 'Table Text', '<w:spacing w:after="0"/>', '')
    + style('paragraph', 'TableHead', 'Table Heading', '<w:spacing w:after="0"/>', '<w:b/>')
    + style('paragraph', 'FootnoteText', 'footnote text', '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/>', '<w:sz w:val="18"/>')
    + style('character', 'FootnoteReference', 'footnote reference', '', '<w:vertAlign w:val="superscript"/>')
    + style('character', 'Hyperlink', 'Hyperlink', '', '<w:color w:val="0563C1"/><w:u w:val="single"/>')
    + '</w:styles>';
}

function footnotes(notes) {
  const special = (type, id, tag) => `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:r><w:${tag}/></w:r></w:p></w:footnote>`;
  const note = (text, i) => `<w:footnote w:id="${i + 1}">${paragraph(
    `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>${run(` ${text}`)}`, { style: 'FootnoteText' },
  )}</w:footnote>`;
  return `${HEAD}<w:footnotes ${NS}>${special('separator', -1, 'separator')}${special('continuationSeparator', 0, 'continuationSeparator')}${notes.map(note).join('')}</w:footnotes>`;
}

/**
 * Части документа. tree — дерево заметки с номерами сносок (см. export.js), notes — их тексты,
 * link(src, name) — относительный адрес вложения, лежащего рядом с документом, или null.
 */
export async function docxParts(title, tree, notes, link) {
  const rels = [];
  const files = [];
  const assets = [];
  const ordered = [];
  const images = new Map();
  const extensions = new Set();
  let drawings = 0; // файлы картинок
  let shapes = 0; // рисунки на странице: у каждого свой номер

  const rel = (type, target, external) => {
    const id = `rId${rels.length + 1}`;
    rels.push(`<Relationship Id="${id}" Type="${DOC_REL}/${type}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ''}/>`);
    return id;
  };
  for (const part of ['styles', 'numbering', 'footnotes', 'settings']) rel(part, `${part}.xml`);

  const linked = new Map();
  const hyperlink = (href, content) => {
    if (!linked.has(href)) linked.set(href, rel('hyperlink', href, true));
    return `<w:hyperlink r:id="${linked.get(href)}">${content}</w:hyperlink>`;
  };
  /** Адрес, который Word примет: кириллица и пробелы кодируются. Ссылки на заметки вне программы не ведут никуда. */
  const address = (href) => {
    if (!/^(https?|mailto):/i.test(href || '')) return null;
    try { return new URL(href).href; } catch { return null; }
  };
  const linkRun = (href, text, props = '') => (href ? hyperlink(href, run(text, `<w:rStyle w:val="Hyperlink"/>${props}`)) : run(text, props));

  /** Картинка строкой: width — сколько ей отведено, в двадцатых долях пункта. */
  async function picture(src, name, size, width) {
    if (!images.has(src)) images.set(src, readImage(src).then((image) => {
      if (!image) return null;
      const path = `media/image${++drawings}.${image.ext}`;
      extensions.add(image.ext);
      if (image.asset) assets.push({ asset: image.asset, path: `word/${path}` });
      else files.push({ path: `word/${path}`, base64: image.base64 });
      return { ...image, id: rel('image', path) };
    }));
    const image = await images.get(src);
    if (!image) return null;
    const room = width * EMU_PER_TWIP;
    const wanted = size === 'small' ? 240 * EMU_PER_PX : size === 'medium' ? room / 2 : image.width * EMU_PER_PX;
    let cx = Math.min(wanted, room);
    let cy = (cx * image.height) / image.width;
    if (cy > MAX_HEIGHT) { cx *= MAX_HEIGHT / cy; cy = MAX_HEIGHT; }
    cx = Math.max(1, Math.round(cx));
    cy = Math.max(1, Math.round(cy));
    const n = ++shapes;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>`
      + `<wp:docPr id="${n}" name="Picture ${n}" descr="${esc(name || '')}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">`
      + `<pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="Picture ${n}"/><pic:cNvPicPr/></pic:nvPicPr>`
      + `<pic:blipFill><a:blip r:embed="${image.id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
      + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
      + '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  }

  function inline(node) {
    if (node.type === 'hardBreak') return '<w:r><w:br/></w:r>';
    if (node.type === 'footnoteRef') return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${node.n}"/></w:r>`;
    if (node.type !== 'text') return '';
    const marks = new Map((node.marks || []).map((m) => [m.type, m.attrs || {}]));
    const href = address(marks.get('link')?.href);
    const color = hex(marks.get('textStyle')?.color);
    const fill = marks.has('highlight') ? hex(marks.get('highlight').color) || 'FFE066' : marks.has('code') ? 'F4F4F6' : null;
    const props = [
      href && '<w:rStyle w:val="Hyperlink"/>',
      marks.has('code') && '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>',
      marks.has('bold') && '<w:b/>',
      marks.has('italic') && '<w:i/>',
      marks.has('strike') && '<w:strike/>',
      color && `<w:color w:val="${color}"/>`,
      marks.has('underline') && '<w:u w:val="single"/>',
      fill && `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>`,
    ].filter(Boolean).join('');
    return href ? hyperlink(href, run(node.text, props)) : run(node.text, props);
  }

  const inlines = (node) => (node.content || []).map(inline).join('');
  const jc = (node) => ({ center: 'center', right: 'right', justify: 'both' }[node.attrs?.textAlign]);

  /** ctx: style — стиль абзацев вокруг, ind — отступ, width — ширина, depth — вложенность списков. */
  async function block(node, ctx, num) {
    const ind = ctx.ind + 720 * (node.attrs?.indent || 0);
    switch (node.type) {
      case 'paragraph': return paragraph(inlines(node), { style: num ? 'ListParagraph' : ctx.style, num, ind: num ? 0 : ind, jc: jc(node) });
      case 'heading': return paragraph(inlines(node), { style: `Heading${node.attrs.level}`, num, ind: num ? 0 : ind, jc: jc(node) });
      case 'codeBlock': return paragraph(run((node.content || []).map((c) => c.text).join('')), { style: 'Code', num, ind: num ? 0 : ind });
      case 'blockquote': return blocks(node.content, { ...ctx, style: 'Quote' });
      case 'horizontalRule': return paragraph('', { border: '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>', ind });
      case 'bulletList':
      case 'orderedList':
      case 'taskList': return list(node, ctx);
      case 'table': return table(node, ctx);
      case 'image': {
        const image = await picture(node.attrs.src, node.attrs.name, node.attrs.size, ctx.width - ind);
        return paragraph(image || linkRun(address(node.attrs.src), `[${node.attrs.name || L('Изображение')}]`), { style: ctx.style, num, ind: num ? 0 : ind });
      }
      case 'linkCard': {
        const { href, title, description, image } = node.attrs;
        const to = address(href);
        const cover = assetName(image) ? await picture(image, title, 'small', ctx.width - ind) : null;
        const text = linkRun(to, title || href);
        const about = description ? `<w:r><w:br/></w:r>${run(description, '<w:color w:val="595959"/>')}` : '';
        return paragraph(`${text}${about}${cover ? `<w:r><w:br/></w:r>${cover}` : ''}`, { style: ctx.style, num, ind: num ? 0 : ind });
      }
      case 'noteCard': return paragraph(run(node.attrs.title || L('Заметка')), { style: ctx.style, num, ind: num ? 0 : ind });
      case 'attachment':
      case 'media': {
        const name = node.attrs.name || L('Файл');
        const url = assetName(node.attrs.src) ? await link(node.attrs.src, name) : null;
        const content = url ? hyperlink(url, run(`📎 ${name}`, '<w:rStyle w:val="Hyperlink"/>')) : run(`📎 ${name}`);
        return paragraph(content, { style: ctx.style, num, ind: num ? 0 : ind });
      }
      default: return blocks(node.content, ctx);
    }
  }

  async function blocks(nodes = [], ctx) {
    let out = '';
    for (const node of nodes) out += await block(node, ctx);
    return out;
  }

  async function list(node, ctx) {
    const level = Math.min(ctx.depth, 8);
    let id = node.attrs?.dashed ? DASHES : BULLETS;
    if (node.type === 'orderedList') {
      id = CHECKED + 1 + ordered.length;
      ordered.push({ id, level, start: node.attrs?.start || 1 });
    }
    let out = '';
    for (const item of node.content || []) {
      const own = node.type === 'taskList' ? (item.attrs?.checked ? CHECKED : UNCHECKED) : id;
      // Первый абзац пункта несёт маркер, остальное стоит под ним с тем же отступом.
      const inner = { ...ctx, depth: level + 1, ind: 720 * (level + 1) };
      let first = true;
      for (const child of item.content || []) {
        const nested = /List$/.test(child.type);
        out += await block(child, nested ? { ...ctx, depth: level + 1 } : inner, first && !nested ? { id: own, level } : undefined);
        first = false;
      }
    }
    return out;
  }

  async function table(node, ctx) {
    const rows = node.content || [];
    const span = (cell, key) => Math.max(1, Number(cell.attrs?.[key]) || 1);
    const columns = Math.max(1, (rows[0]?.content || []).reduce((n, c) => n + span(c, 'colspan'), 0));
    const full = Math.max(1440, ctx.width - ctx.ind);
    const each = Math.floor(full / columns);
    const taken = new Map(); // столбец → сколько ещё строк занимает ячейка сверху и какой она ширины
    const cellXml = (width, merge, content, fill) => `<w:tc><w:tcPr><w:tcW w:w="${each * width}" w:type="dxa"/>`
      + `${width > 1 ? `<w:gridSpan w:val="${width}"/>` : ''}${merge}${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}</w:tcPr>${content}</w:tc>`;
    let out = '';
    for (const row of rows) {
      let cells = '';
      let column = 0;
      const skip = () => {
        for (let held = taken.get(column); held; held = taken.get(column)) {
          cells += cellXml(held.width, '<w:vMerge/>', '<w:p/>');
          if (--held.rows === 0) taken.delete(column);
          column += held.width;
        }
      };
      for (const cell of row.content || []) {
        skip();
        const width = span(cell, 'colspan');
        const height = span(cell, 'rowspan');
        if (height > 1) taken.set(column, { rows: height - 1, width });
        const head = cell.type === 'tableHeader';
        let content = await blocks(cell.content, { style: head ? 'TableHead' : 'TableText', ind: 0, depth: 0, width: each * width - 220 });
        // Ячейка обязана заканчиваться абзацем.
        if (!content.endsWith('</w:p>') && !content.endsWith('<w:p/>')) content += '<w:p/>';
        cells += cellXml(width, height > 1 ? '<w:vMerge w:val="restart"/>' : '', content, head ? 'F2F2F2' : null);
        column += width;
      }
      skip();
      out += `<w:tr>${cells}</w:tr>`;
    }
    const line = (side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
    return `<w:tbl><w:tblPr><w:tblW w:w="${each * columns}" w:type="dxa"/>${ctx.ind ? `<w:tblInd w:w="${ctx.ind}" w:type="dxa"/>` : ''}`
      + `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(line).join('')}</w:tblBorders>`
      + '<w:tblCellMar><w:left w:w="110" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tblCellMar></w:tblPr>'
      + `<w:tblGrid>${`<w:gridCol w:w="${each}"/>`.repeat(columns)}</w:tblGrid>${out}</w:tbl><w:p/>`;
  }

  const body = await blocks(tree.content, { style: '', ind: 0, depth: 0, width: TEXT_TWIPS });
  const section = `<w:sectPr><w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}"/><w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.margin}" `
    + `w:bottom="${PAGE.margin}" w:left="${PAGE.margin}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;

  const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const override = (part, type) => `<Override PartName="/word/${part}.xml" ContentType="${main}.${type}+xml"/>`;
  const text = (path, content) => files.push({ path, text: content });
  text('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + [...extensions].map((e) => `<Default Extension="${e}" ContentType="image/${e}"/>`).join('')
    + override('document', 'document.main') + override('styles', 'styles') + override('numbering', 'numbering')
    + override('footnotes', 'footnotes') + override('settings', 'settings')
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>');
  text('_rels/.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="word/document.xml"/>`
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>');
  text('docProps/core.xml', `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" `
    + `xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title></cp:coreProperties>`);
  text('word/document.xml', `${HEAD}<w:document ${NS}><w:body>${body || '<w:p/>'}${section}</w:body></w:document>`);
  text('word/styles.xml', styles());
  text('word/numbering.xml', numbering(ordered));
  text('word/footnotes.xml', footnotes(notes));
  text('word/settings.xml', `${HEAD}<w:settings ${NS}><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr></w:settings>`);
  text('word/_rels/document.xml.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
  return { files, assets };
}
