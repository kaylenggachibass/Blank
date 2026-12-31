// Рисунки: перо, маркер, ластик. Штрихи хранятся отдельно, поэтому рисунок можно доработать.
import { L } from './i18n.js';
import { confirmDialog, fail, h, icon, iconButton, leave } from './ui.js';

const W = 1400;
const H = 900;
const COLORS = ['#1f2430', '#e5484d', '#f27a1a', '#e5a50a', '#2f9e5b', '#2f7cf6', '#8b5cf6', '#ffffff'];

function paint(ctx, stroke) {
  const pts = stroke.points;
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = ctx.fillStyle = stroke.color;
  const base = stroke.width;
  if (stroke.tool === 'marker') {
    ctx.globalAlpha = 0.35;
    ctx.globalCompositeOperation = 'multiply';
  }
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], (stroke.tool === 'marker' ? base * 4 : base) / 2, 0, 7);
    ctx.fill();
  } else if (stroke.tool === 'marker') {
    ctx.lineWidth = base * 4;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts) ctx.lineTo(p[0], p[1]);
    ctx.stroke();
  } else {
    for (let i = 1; i < pts.length; i++) {
      ctx.lineWidth = base * (0.4 + pts[i][2] * 1.2);
      ctx.beginPath();
      ctx.moveTo(pts[i - 1][0], pts[i - 1][1]);
      ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function render(ctx, strokes) {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  for (const s of strokes) paint(ctx, s);
}

const near = (stroke, x, y, radius) => stroke.points.some((p, i) => {
  const q = stroke.points[i + 1] || p;
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - p[0] - t * dx, y - p[1] - t * dy) <= radius + stroke.width * (stroke.tool === 'marker' ? 2 : 1);
});

/** Открывает холст. onSave(pngBlob, strokesJsonBlob) вызывается по кнопке «Готово». */
export function openDrawing(initial, onSave) {
  let strokes = initial ? structuredClone(initial) : [];
  const undo = [];
  const redo = [];
  let tool = 'pen';
  let color = COLORS[0];
  let width = 4;
  let current = null;
  let before = null;
  let dirty = false;

  const canvas = h('canvas', { class: 'draw-canvas', width: W, height: H });
  const ctx = canvas.getContext('2d');
  const redraw = () => render(ctx, current ? [...strokes, current] : strokes);
  const commit = (previous) => { undo.push(previous); redo.length = 0; dirty = true; };

  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return [
      Math.round((e.clientX - r.left) * (W / r.width) * 10) / 10,
      Math.round((e.clientY - r.top) * (H / r.height) * 10) / 10,
      e.pointerType === 'pen' ? Math.round(e.pressure * 100) / 100 : 0.5,
    ];
  };
  const erase = (e) => {
    const [x, y] = point(e);
    const left = strokes.filter((s) => !near(s, x, y, 12));
    if (left.length !== strokes.length) { strokes = left; redraw(); }
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 5) return;
    canvas.setPointerCapture(e.pointerId);
    before = strokes;
    // Кнопка 5 — «резинка» на обратной стороне пера.
    if (tool === 'eraser' || e.button === 5) { current = null; erase(e); return; }
    current = { tool, color, width, points: [point(e)] };
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!before) return;
    if (!current) { erase(e); return; }
    for (const ev of e.getCoalescedEvents?.() || [e]) current.points.push(point(ev));
    redraw();
  });
  const finish = () => {
    if (!before) return;
    if (current) { commit(before); strokes = [...strokes, current]; current = null; }
    else if (before !== strokes) commit(before);
    before = null;
    redraw();
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);

  const step = (from, to) => {
    if (!from.length) return;
    to.push(strokes);
    strokes = from.pop();
    dirty = true;
    redraw();
  };

  const toolButtons = {};
  const pick = (t) => {
    tool = t;
    for (const [k, b] of Object.entries(toolButtons)) b.classList.toggle('on', k === t);
  };
  const tools = [['pen', 'draw', L('Перо')], ['marker', 'highlight', L('Маркер')], ['eraser', 'eraser', L('Ластик (стирает штрихи)')]]
    .map(([k, i, t]) => (toolButtons[k] = iconButton(i, t, () => pick(k))));
  const swatches = COLORS.map((c) => h('button', {
    type: 'button', class: 'swatch', style: `--c:${c}`, title: c,
    onclick: (e) => {
      color = c;
      if (tool === 'eraser') pick('pen');
      e.currentTarget.parentElement.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('on', s === e.currentTarget));
    },
  }));
  swatches[0].classList.add('on');

  const root = h('div', { class: 'backdrop' });
  const close = () => { leave(root); removeEventListener('keydown', keys, true); };
  const cancel = async () => {
    if (!dirty || (await confirmDialog(L('Закрыть без сохранения?'), L('Изменения в рисунке пропадут.'), L('Закрыть')))) close();
  };
  const done = async () => {
    try {
      if (!strokes.length && !initial) { close(); return; }
      render(ctx, strokes);
      const png = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      await onSave(png, new Blob([JSON.stringify(strokes)], { type: 'application/json' }));
      close();
    } catch (e) {
      fail(e);
    }
  };
  const keys = (e) => {
    if (root !== document.body.lastElementChild) return;
    e.stopPropagation();
    if (e.key === 'Escape') cancel();
    else if (e.ctrlKey && e.code === 'KeyZ') step(e.shiftKey ? redo : undo, e.shiftKey ? undo : redo);
    else if (e.ctrlKey && e.code === 'KeyY') step(redo, undo);
    else return;
    e.preventDefault();
  };

  root.append(h('div', { class: 'modal draw' },
    h('div', { class: 'draw-bar' },
      tools,
      h('span', { class: 'sep' }),
      h('div', { class: 'swatches' }, swatches),
      h('input', { type: 'range', min: 2, max: 16, value: width, title: L('Толщина'), oninput: (e) => { width = Number(e.target.value); } }),
      h('span', { class: 'sep' }),
      iconButton('undo', L('Отменить (Ctrl+Z)'), () => step(undo, redo)),
      iconButton('redo', L('Повторить (Ctrl+Y)'), () => step(redo, undo)),
      iconButton('trash', L('Очистить'), () => { if (strokes.length) { commit(strokes); strokes = []; redraw(); } }),
      h('span', { class: 'grow' }),
      h('button', { type: 'button', class: 'btn', onclick: cancel }, L('Отмена')),
      h('button', { type: 'button', class: 'btn primary', onclick: done }, icon('check', 16), L('Готово')),
    ),
    canvas,
  ));
  document.body.append(root);
  addEventListener('keydown', keys, true);
  pick('pen');
  redraw();
}
