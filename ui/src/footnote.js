// Сноски: окно с текстом, всплывающая карточка у слова и список для печати.
import { L } from './i18n.js';
import { footnoteRange } from './editor.js';
import { h, leave, modal, toast } from './ui.js';

const WORD = /[\p{L}\p{N}_’'-]/u;

/** Границы слова у позиции pos или null, если рядом нет букв. */
export function wordAt(doc, pos) {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  // Картинки и переносы строк занимают одну позицию — как и один знак здесь.
  const text = $pos.parent.textBetween(0, $pos.parent.content.size, '', '\uFFFC');
  let from = $pos.parentOffset;
  let to = from;
  while (from > 0 && WORD.test(text[from - 1])) from--;
  while (to < text.length && WORD.test(text[to])) to++;
  return to > from ? { from: $pos.start() + from, to: $pos.start() + to } : null;
}

/** Текст сноски. Отдаёт { text }, { remove: true } или null. */
function footnoteDialog(initial) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('textarea', { class: 'field fn-input', rows: '5', placeholder: L('Текст сноски') });
    input.value = initial || '';
    let close;
    const done = () => {
      const text = input.value.trim();
      if (text) result = { text };
      else if (initial) result = { remove: true };
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); done(); close(); }
    });
    ({ close } = modal({
      title: initial ? L('Изменить сноску') : L('Новая сноска'),
      body: [input, h('p', { class: 'muted fn-hint' }, L('Ctrl+Enter — готово'))],
      actions: [
        initial ? { label: L('Удалить сноску'), danger: true, action: () => { result = { remove: true }; } } : { label: L('Отмена') },
        { label: L('Готово'), primary: true, action: done },
      ],
      onClose: () => resolve(result),
    }));
    input.focus();
  });
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function footnoteMarks(doc, from, to) {
  let found = null;
  doc.nodesBetween(from, to, (node, pos) => {
    const mark = !found && node.isText && node.marks.find((m) => m.type.name === 'footnote');
    if (mark) found = { pos, mark };
  });
  return found;
}

/** Добавляет сноску к выделенному или к слову под курсором; на слове со сноской открывает её. */
export async function addFootnote(ed) {
  if (!ed?.isEditable) return;
  const { doc, selection } = ed.state;
  let { from, to } = selection;
  if (selection.empty) {
    const word = wordAt(doc, from);
    if (!word) { toast(L('Выделите слово, к которому нужна сноска')); return; }
    ({ from, to } = word);
  }
  const existing = footnoteMarks(doc, from, to);
  if (existing) { await editFootnote(ed, existing.pos, existing.mark.attrs); return; }
  const $from = doc.resolve(from);
  if (!$from.sameParent(doc.resolve(to)) || !$from.parent.isTextblock || !$from.parent.type.allowsMarkType(ed.schema.marks.footnote)
    || !doc.textBetween(from, to).trim()) {
    toast(L('Сноску можно добавить к словам внутри одного абзаца'));
    return;
  }
  const result = await footnoteDialog('');
  if (!result?.text || ed.isDestroyed) return;
  ed.chain().focus().setTextSelection({ from, to }).setMark('footnote', { id: newId(), note: result.text }).setTextSelection(to).run();
}

export async function editFootnote(ed, pos, attrs) {
  const result = await footnoteDialog(attrs.note);
  if (!result || ed.isDestroyed) return;
  if (result.remove) removeFootnote(ed, pos, attrs.id);
  else {
    const range = footnoteRange(ed.state.doc, pos, attrs.id);
    if (!range) return;
    ed.view.dispatch(ed.state.tr.addMark(range.from, range.to, ed.schema.marks.footnote.create({ id: attrs.id, note: result.text })));
  }
}

function removeFootnote(ed, pos, id) {
  const range = footnoteRange(ed.state.doc, pos, id);
  if (range) ed.view.dispatch(ed.state.tr.removeMark(range.from, range.to, ed.schema.marks.footnote));
}

/**
 * Карточка с текстом сноски: появляется при наведении и по щелчку.
 * editorOf(element) — редактор, в котором лежит это слово.
 */
export function createFootnotes(root, editorOf) {
  let card = null;
  let word = null;
  let opening = 0;
  let closing = 0;

  const hide = () => {
    clearTimeout(opening);
    clearTimeout(closing);
    if (card) leave(card);
    card = null;
    word = null;
  };
  const soon = () => { clearTimeout(closing); closing = setTimeout(hide, 280); };

  const show = (el) => {
    clearTimeout(closing);
    if (card && word === el) return;
    hide();
    const ed = editorOf(el);
    if (!ed || !el.isConnected) return;
    const note = el.getAttribute('data-note') || '';
    const id = el.getAttribute('data-footnote');
    const act = (fn) => () => {
      const pos = ed.view.posAtDOM(el, 0);
      hide();
      fn(pos);
    };
    word = el;
    card = h('div', { class: 'fn-card', role: 'tooltip' },
      h('div', { class: 'fn-text' }, note),
      ed.isEditable ? h('div', { class: 'fn-actions' },
        h('button', { type: 'button', class: 'btn small', onclick: act((pos) => editFootnote(ed, pos, { id, note })) }, L('Изменить')),
        h('button', { type: 'button', class: 'btn small danger', onclick: act((pos) => removeFootnote(ed, pos, id)) }, L('Удалить'))) : '');
    card.addEventListener('pointerenter', () => clearTimeout(closing));
    card.addEventListener('pointerleave', soon);
    card.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.append(card);
    const rects = el.getClientRects();
    const r = rects[0] || el.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: ht } = card;
    const under = r.bottom + 6 + ht <= innerHeight;
    const left = Math.max(8, Math.min(r.left - 12, innerWidth - w - 8));
    card.style.left = `${left}px`;
    card.style.top = `${under ? r.bottom + 6 : Math.max(8, r.top - ht - 6)}px`;
    card.style.transformOrigin = `${Math.round(Math.max(0, r.left - left + 12))}px ${under ? 0 : ht}px`;
  };

  const at = (e) => e.target.closest?.('.tiptap .fn');
  root.addEventListener('pointerover', (e) => {
    const el = at(e);
    if (!el || e.buttons) return;
    clearTimeout(closing);
    clearTimeout(opening);
    opening = setTimeout(() => show(el), 220);
  });
  root.addEventListener('pointerout', (e) => {
    const el = at(e);
    if (!el || el.contains(e.relatedTarget)) return;
    clearTimeout(opening);
    if (card) soon();
  });
  root.addEventListener('click', (e) => { const el = at(e); if (el) { clearTimeout(opening); show(el); } });
  addEventListener('pointerdown', (e) => { if (card && !card.contains(e.target) && !at(e)) hide(); }, true);
  addEventListener('keydown', (e) => { if (card && e.key !== 'Control') hide(); }, true);
  addEventListener('wheel', (e) => { if (card && !card.contains(e.target)) hide(); }, { capture: true, passive: true });
  addEventListener('contextmenu', () => hide(), true);
  addEventListener('blur', hide);

  // На бумаге всплывающих окон нет: тексты сносок печатаются списком под заметкой.
  addEventListener('beforeprint', () => {
    hide();
    for (const sheet of root.querySelectorAll('.sheet')) {
      const notes = new Map();
      for (const el of sheet.querySelectorAll('.tiptap .fn')) notes.set(el.getAttribute('data-footnote'), el.getAttribute('data-note'));
      if (notes.size) sheet.append(h('ol', { class: 'print-notes' }, [...notes.values()].map((t) => h('li', {}, t))));
    }
  });
  addEventListener('afterprint', () => root.querySelectorAll('.print-notes').forEach((el) => el.remove()));

  return { hide };
}
