// Перетаскивание выделенного фрагмента в другую заметку.
// Своё, а не системное: во время системного не работает колесо мыши.
import { L } from './i18n.js';
import { Slice } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { dropPoint } from '@tiptap/pm/transform';
import { fail, h, icon, toast } from './ui.js';

const HOVER_MS = 600;
const EDGE = 44;

// Пробелы вокруг перенесённых слов: не слипаются на новом месте и не двоятся на старом.
const LETTER = /[\p{L}\p{N}]/u;
const OPENS = /^[\p{L}\p{N}([{«“#]/u;
const CLOSES = /[\p{L}\p{N}.,;:!?)\]}»”]$/u;

const around = (doc, pos) => {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  return [pos > $pos.start() ? doc.textBetween(pos - 1, pos) : '', pos < $pos.end() ? doc.textBetween(pos, pos + 1) : ''];
};

/** Убирает лишний пробел там, откуда забрали слова. */
function tidy(tr, pos) {
  const [before, after] = around(tr.doc, pos) || [];
  if (after === ' ' && (before === ' ' || before === '')) tr.delete(pos, pos + 1);
  else if (before === ' ' && (after === '' || /[.,;:!?]/.test(after))) tr.delete(pos - 1, pos);
}

/**
 * deps.panes — контейнер половин; paneOf(el) и paneWith(id) → { editor, id, sheet };
 * open(id, source) открывает заметку в соседней половине; show(view) показывает список папки;
 * snapshot(source) → вернуть экран как был; done(target, how); follow(href); hide().
 */
export function createTextDrag(deps) {
  let press = null; // нажали на выделенном, но ещё не тащат
  let drag = null;

  const onText = (view, x, y) => {
    const { from, to } = view.state.selection;
    const range = document.createRange();
    const a = view.domAtPos(from);
    const b = view.domAtPos(to);
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    return [...range.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  };

  deps.panes.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.detail !== 1 || e.shiftKey || drag) return;
    if (!e.target.closest?.('.tiptap') || e.target.closest('input, button, select, textarea')) return;
    const at = deps.paneOf(e.target);
    const view = at?.editor?.view;
    if (!view) return;
    const { selection } = view.state;
    if (!(selection instanceof TextSelection) || selection.empty || !onText(view, e.clientX, e.clientY)) return;
    e.preventDefault();
    e.stopPropagation();
    press = { ...at, x: e.clientX, y: e.clientY };
    addEventListener('mousemove', move, true);
    addEventListener('mouseup', up, true);
  }, true);

  /** Щелчок по выделенному без перетаскивания: курсор встаёт туда, куда щёлкнули. */
  function click(e) {
    const { view } = press.editor;
    const at = view.posAtCoords({ left: e.clientX, top: e.clientY });
    if (at) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at.pos))));
    view.focus();
    const link = e.target.closest?.('a[href]');
    if (link && !e.altKey) deps.follow(link.getAttribute('href'));
  }

  function release() {
    press = null;
    removeEventListener('mousemove', move, true);
    removeEventListener('mouseup', up, true);
  }

  function begin(e) {
    const src = press.editor;
    const { selection } = src.state;
    const { from, to, $from, $to } = selection;
    const text = src.state.doc.textBetween(from, to, ' ', ' ').replace(/\s+/g, ' ').trim();
    const mark = h('span', { class: 'drag-icon' });
    const chip = h('div', { class: 'drag-chip' }, mark,
      h('span', { class: 'drag-text' }, text.length > 46 ? `${text.slice(0, 46)}…` : text || L('Фрагмент')));
    const caret = h('div', { class: 'drop-caret', hidden: true });
    document.body.append(chip, caret);
    drag = {
      src,
      id: press.id,
      from,
      to,
      // Выделены целые слова, а не часть слова: тогда пробелы вокруг можно поправить.
      words: !(LETTER.test(src.state.doc.textBetween(Math.max(0, from - 1), from)) && LETTER.test(src.state.doc.textBetween(from, from + 1)))
        && !(LETTER.test(src.state.doc.textBetween(to - 1, to)) && LETTER.test(src.state.doc.textBetween(to, Math.min(src.state.doc.content.size, to + 1)))),
      // Часть одного абзаца переносится словами, без стиля абзаца (названия, заголовка).
      slice: $from.sameParent($to) ? new Slice($from.parent.content.cut($from.parentOffset, $to.parentOffset), 0, 0) : selection.content(),
      chip,
      caret,
      mark,
      x: e.clientX,
      y: e.clientY,
      copy: null,
      target: null,
      hover: null,
      lit: null,
      timer: 0,
      frame: 0,
      scroller: null,
      speed: 0,
      opening: Promise.resolve(),
      restore: deps.snapshot(src),
    };
    const d = drag;
    d.track = ({ transaction }) => {
      if (!transaction.docChanged) return;
      d.from = transaction.mapping.map(d.from, 1);
      d.to = transaction.mapping.map(d.to, -1);
    };
    src.on('transaction', d.track);
    document.body.classList.add('dragging-text');
    deps.hide();
    addEventListener('keydown', key, true);
    addEventListener('keyup', key, true);
    addEventListener('scroll', scrolled, true);
    addEventListener('blur', cancel);
  }

  function setCopy(on) {
    const copy = on || !drag.src.isEditable;
    if (copy === drag.copy) return;
    drag.copy = copy;
    drag.mark.replaceChildren(icon(copy ? 'copy' : 'move', 15));
  }

  function move(e) {
    if (!drag) {
      if (!press) return;
      if (!e.buttons) { release(); return; }
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) return;
      begin(e);
    }
    e.preventDefault();
    if (drag.dropping) return;
    if (!e.buttons) { cancel(); return; }
    drag.x = e.clientX;
    drag.y = e.clientY;
    setCopy(e.ctrlKey);
    drag.chip.style.transform = `translate(${Math.min(drag.x + 14, innerWidth - drag.chip.offsetWidth - 6)}px, ${drag.y + 16}px)`;
    scan();
  }

  const under = () => document.elementFromPoint(drag.x, drag.y);

  /** Что под курсором: заметка или папка (открываются, если задержаться) либо место в тексте. */
  function scan() {
    const el = under();
    const row = el?.closest?.('.list-scroll [data-id]');
    const folder = el?.closest?.('.side-row[data-view]');
    const other = row && row.dataset.id !== drag.id ? row : null;
    const lit = other || folder || null;
    if (lit !== drag.lit) {
      drag.lit?.classList.remove('drop');
      lit?.classList.add('drop');
      drag.lit = lit;
    }
    const hover = other ? `n:${other.dataset.id}` : folder ? `v:${folder.dataset.view}` : null;
    if (hover !== drag.hover) {
      clearTimeout(drag.timer);
      drag.hover = hover;
      const d = drag;
      const id = other?.dataset.id;
      const view = folder?.dataset.view;
      if (id) d.timer = setTimeout(() => { d.opening = d.opening.then(() => deps.open(id, d.src)).then(() => drag === d && scan()).catch(fail); }, HOVER_MS);
      else if (view) d.timer = setTimeout(() => deps.show(JSON.parse(view)), HOVER_MS);
    }
    aim(el);
    edges(el);
  }

  function aim(el) {
    const pane = el?.closest?.('.pane');
    const at = pane && deps.paneOf(pane);
    let target = null;
    if (at?.editor?.isEditable) {
      const { view } = at.editor;
      const box = view.dom.getBoundingClientRect();
      const found = view.posAtCoords({ left: Math.max(box.left + 1, Math.min(drag.x, box.right - 1)), top: drag.y });
      const raw = found ? found.pos : drag.y < box.top ? 0 : view.state.doc.content.size;
      const pos = dropPoint(view.state.doc, raw, Slice.fromJSON(view.state.schema, drag.slice.toJSON())) ?? raw;
      // Внутрь самого себя не перетаскивают.
      if (!(at.editor === drag.src && pos >= drag.from && pos <= drag.to)) target = { ...at, pos };
    }
    drag.target = target;
    draw(pane);
  }

  function draw(pane) {
    const { target, caret } = drag;
    caret.hidden = !target;
    if (!target) return;
    const { view } = target.editor;
    const $pos = view.state.doc.resolve(target.pos);
    let box;
    if ($pos.parent.inlineContent) {
      const c = view.coordsAtPos(target.pos);
      box = { left: c.left - 1, top: c.top, width: 2, height: c.bottom - c.top };
    } else {
      // Между абзацами — горизонтальная черта.
      const after = $pos.nodeAfter && view.nodeDOM(target.pos);
      const before = !after && $pos.nodeBefore && view.nodeDOM(target.pos - $pos.nodeBefore.nodeSize);
      const r = (after || before || view.dom).getBoundingClientRect();
      box = { left: r.left, top: after ? r.top - 2 : r.bottom, width: r.width, height: 2 };
    }
    const sheet = pane.getBoundingClientRect();
    caret.hidden = box.top < sheet.top || box.top + box.height > sheet.bottom;
    for (const key of ['left', 'top', 'width', 'height']) caret.style[key] = `${box[key]}px`;
  }

  /** У верхнего и нижнего края список и лист прокручиваются сами. */
  function edges(el) {
    const scroller = el?.closest?.('.sheet-scroll, .list-scroll, .side-scroll');
    let speed = 0;
    if (scroller) {
      const r = scroller.getBoundingClientRect();
      if (drag.y < r.top + EDGE) speed = -Math.ceil((r.top + EDGE - drag.y) / 4);
      else if (drag.y > r.bottom - EDGE) speed = Math.ceil((drag.y - r.bottom + EDGE) / 4);
    }
    drag.scroller = scroller;
    drag.speed = speed;
    if (speed && !drag.frame) drag.frame = requestAnimationFrame(roll);
  }

  function roll() {
    if (!drag) return;
    drag.frame = 0;
    if (drag.speed && drag.scroller) drag.scroller.scrollTop += drag.speed; // дальше сработает scrolled
  }

  let pending = 0;
  function scrolled() {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => { if (drag && !drag.dropping) scan(); });
  }

  function key(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    } else if (e.key === 'Control') setCopy(e.type === 'keydown');
    else e.preventDefault();
  }

  function detach(d) {
    clearTimeout(d.timer);
    cancelAnimationFrame(d.frame);
    cancelAnimationFrame(pending);
    d.lit?.classList.remove('drop');
    d.src.off('transaction', d.track);
    d.chip.remove();
    d.caret.remove();
    document.body.classList.remove('dragging-text');
    removeEventListener('keydown', key, true);
    removeEventListener('keyup', key, true);
    removeEventListener('scroll', scrolled, true);
    removeEventListener('blur', cancel);
    release();
    drag = null;
  }

  function cancel() {
    const d = drag;
    if (!d) { release(); return; }
    if (d.dropping) return;
    detach(d);
    d.opening.then(d.restore).catch(fail);
  }

  async function up(e) {
    if (e.button !== 0) return;
    if (!drag) { if (press) click(e); release(); return; }
    e.preventDefault();
    e.stopPropagation();
    const d = drag;
    if (d.dropping) return;
    d.x = e.clientX;
    d.y = e.clientY;
    setCopy(e.ctrlKey);
    d.dropping = true;
    clearTimeout(d.timer);
    const row = under()?.closest?.('.list-scroll [data-id]');
    const id = row?.dataset.id;
    let target = null;
    try {
      await d.opening;
      if (id) {
        // Отпустили над заметкой в списке: фрагмент ложится в её конец.
        if (id !== d.id) {
          await deps.open(id, d.src);
          const at = deps.paneWith(id);
          if (at?.editor?.isEditable) {
            const { doc } = at.editor.state;
            const blank = doc.lastChild?.type.name === 'paragraph' && !doc.lastChild.content.size;
            target = { ...at, pos: doc.content.size - (blank ? 1 : 0) };
          } else toast(L('Сначала разблокируйте заметку'));
        }
      } else {
        aim(under());
        target = d.target;
      }
    } catch (err) {
      fail(err);
    }
    const copy = d.copy;
    detach(d);
    if (!target || d.src.isDestroyed || target.editor.isDestroyed) { await d.restore(); return; }
    put(d, target, copy);
  }

  function put(d, target, copy) {
    const { view } = target.editor;
    const own = target.editor === d.src;
    const slice = Slice.fromJSON(view.state.schema, d.slice.toJSON());
    const { tr } = view.state;
    if (own && !copy) {
      tr.deleteRange(d.from, d.to);
      if (d.words) tidy(tr, tr.mapping.map(d.from));
    }
    const at = tr.mapping.map(target.pos);
    const steps = tr.steps.length;
    tr.replaceRange(at, at, slice);
    if (tr.steps.length === steps) { d.restore(); return; }
    let end = at;
    tr.mapping.maps.at(-1).forEach((_from, _to, _start, stop) => { end = stop; });
    let start = at;
    // Только слова внутри строки: абзацы и так встают отдельно.
    if (d.words && !slice.openStart && !slice.openEnd && slice.content.firstChild?.isInline) {
      const text = slice.content.textBetween(0, slice.content.size);
      const next = around(tr.doc, end)?.[1];
      if (next && CLOSES.test(text) && OPENS.test(next)) tr.insert(end, view.state.schema.text(' '));
      const previous = around(tr.doc, at)?.[0];
      if (previous && CLOSES.test(previous) && OPENS.test(text)) {
        tr.insert(at, view.state.schema.text(' '));
        start++;
        end++;
      }
    }
    tr.setSelection(TextSelection.between(tr.doc.resolve(start), tr.doc.resolve(end)));
    view.dispatch(tr);
    if (!own && !copy) {
      const cut = d.src.state.tr.deleteRange(d.from, d.to);
      if (d.words) tidy(cut, cut.mapping.map(d.from));
      d.src.view.dispatch(cut);
    }
    deps.done(target, { copy, own });
    view.focus();
  }

  return { active: () => Boolean(drag), cancel };
}
