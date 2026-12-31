// Майнд-карта: какие заметки лежат в каких папках.
import { L } from './i18n.js';
import { avatarNode, glyph } from './icons.js';
import { panZoom } from './panzoom.js';
import { h, icon, iconButton } from './ui.js';

const SIZE = { root: [172, 64], folder: [200, 42], note: [226, 34], more: [120, 30] };
const GAP = 10;
const LEVEL = 270;
const PAGE = 30;
const MOTION = 340; // длительность разворачивания и сворачивания, мс
const CROWD = 600; // при таком числе узлов анимация только мешала бы
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const ease = (t) => 1 - (1 - t) ** 3;
const spring = (t) => 1 + 2.1 * (t - 1) ** 3 + 1.1 * (t - 1) ** 2; // лёгкий перелёт, как у всплывающих меню
const mix = (a, b, t) => a + (b - a) * t;

/** Линия от узла к его ребёнку по тому месту и размеру, где они сейчас. */
function curve(from, to) {
  const side = to.side;
  const x1 = from.x + (SIZE[from.kind][0] / 2) * (1 + side * from.s);
  const x2 = to.x + (SIZE[to.kind][0] / 2) * (1 - side * to.s);
  const y1 = from.y + SIZE[from.kind][1] / 2;
  const y2 = to.y + SIZE[to.kind][1] / 2;
  return `M${x1} ${y1}C${x1 + 34 * side} ${y1} ${x2 - 34 * side} ${y2} ${x2} ${y2}`;
}

export function createMindMap({ openNote, toggleSidebar, showAll, close }) {
  // Развёрнутые папки: у общей карты и у карты одной папки — свои.
  const whole = new Set();
  const single = new Set();
  let open = whole;
  let scope = null;
  const limits = new Map();
  let data = null;
  let fresh = true;
  let shown = new Map(); // ключ узла → что сейчас на экране и где
  const sideOf = new Map(); // с какой стороны от центра растёт ветвь
  let frame = 0;
  let steering = false; // вид ведёт анимация, пока пользователь не взялся за него сам

  const world = h('div', { class: 'world' });
  const board = h('div', { class: 'board' }, world);
  const pz = panZoom(board, world);
  const count = h('span');
  const expand = (all) => () => {
    open.clear();
    if (all) data.folders.forEach((f) => open.add(f.id));
    draw({ animate: true, refit: true });
  };
  const title = h('h1', {}, L('Карта заметок'));
  const allButton = h('button', { type: 'button', class: 'btn small', hidden: true, onclick: showAll }, L('Все папки'));
  const closeButton = iconButton('x', L('Вернуться к заметке'), close);
  closeButton.hidden = true;
  const el = h('section', { class: 'stage mindmap', 'aria-label': L('Карта заметок') },
    h('header', {},
      iconButton('sidebar', L('Боковая панель (Ctrl+\\)'), toggleSidebar),
      h('div', { class: 'heading' }, title, count),
      allButton,
      h('button', { type: 'button', class: 'btn small', onclick: expand(true) }, L('Развернуть всё')),
      h('button', { type: 'button', class: 'btn small', onclick: expand(false) }, L('Свернуть всё')),
      closeButton),
    board);
  let box = null;
  const fit = () => pz.fit(box);
  board.append(pz.bar(fit));
  for (const type of ['wheel', 'pointerdown']) board.addEventListener(type, () => { steering = false; }, { capture: true, passive: true });

  function tree() {
    const inFolder = new Map();
    for (const n of data.notes) {
      if (!inFolder.has(n.folder)) inFolder.set(n.folder, []);
      inFolder.get(n.folder).push(n);
    }
    const sorted = (id) => (inFolder.get(id) || []).sort((a, b) => b.modified - a.modified);
    const leaves = (id, notes) => {
      // Открытая заметка видна всегда, даже если она далеко в конце большой папки.
      const limit = Math.max(limits.get(id) || PAGE, notes.findIndex((n) => n.id === data.current) + 1);
      const list = notes.slice(0, limit).map((note) => ({ key: `n:${note.id}`, kind: 'note', note, kids: [] }));
      if (notes.length > limit) list.push({ key: `m:${id}`, kind: 'more', id, rest: notes.length - limit, kids: [] });
      return list;
    };
    const folder = (f) => {
      const notes = sorted(f.id);
      const subs = data.children(f.id);
      const node = { key: `f:${f.id}`, kind: 'folder', id: f.id, folder: f, total: notes.length, kids: [], empty: !notes.length && !subs.length };
      if (open.has(f.id)) node.kids = [...subs.map(folder), ...leaves(f.id, notes)];
      return node;
    };
    if (data.root) return [...data.children(data.root.id).map(folder), ...leaves(data.root.id, sorted(data.root.id))];
    return data.children(null).map(folder);
  }

  const measure = (n) => {
    const kids = n.kids.reduce((sum, k) => sum + measure(k), 0) + GAP * Math.max(0, n.kids.length - 1);
    n.height = Math.max(SIZE[n.kind][1], kids);
    n.kidsHeight = kids;
    return n.height;
  };

  /** side: 1 — вправо от центра, -1 — влево. */
  function place(n, side, depth, top, out, parent) {
    const [w, ht] = SIZE[n.kind];
    const near = SIZE.root[0] / 2 + 56 + (depth - 1) * LEVEL;
    n.x = side > 0 ? near : -near - w;
    n.y = top + n.height / 2 - ht / 2;
    n.side = side;
    n.depth = depth;
    n.parent = parent;
    out.push(n);
    let y = top + (n.height - n.kidsHeight) / 2;
    for (const k of n.kids) {
      place(k, side, depth + 1, y, out, n.key);
      y += k.height + GAP;
    }
  }

  function element(n) {
    const [w, ht] = SIZE[n.kind];
    const style = `left:${n.x}px;top:${n.y}px;width:${w}px;height:${ht}px`;
    if (n.kind === 'root' && data.root) {
      return h('div', { class: 'mm root of-folder', style, 'data-pan': true, title: data.root.name },
        h('div', {}, glyph(data.root.icon, 18) || icon('folder', 18), h('b', {}, data.root.name)), h('span', {}, `${data.notes.length}`));
    }
    if (n.kind === 'root') {
      return h('div', { class: 'mm root', style, 'data-pan': true }, h('b', {}, 'Blank'), h('span', {}, `${data.notes.length}`));
    }
    if (n.kind === 'note') {
      const { note } = n;
      const current = data.root && note.id === data.current;
      return h('button', { type: 'button', class: `mm note-node${current ? ' on' : ''}`, style, title: note.title, 'aria-current': current ? 'true' : null, onclick: () => openNote(note.id) },
        (note.title && !note.locked && avatarNode(note.avatar, 22)) || icon(note.locked ? 'lock' : 'notes', 15),
        h('span', {}, note.title || L('Новая заметка')));
    }
    if (n.kind === 'more') {
      const more = () => { limits.set(n.id, (limits.get(n.id) || PAGE) + 60); draw({ anchor: n.parent, animate: true }); };
      return h('button', { type: 'button', class: 'mm more', style, onclick: more }, L`ещё ${n.rest}`);
    }
    const isOpen = open.has(n.id);
    return h('button', {
      type: 'button', class: `mm folder-node${isOpen ? ' on' : ''}`, style, 'data-id': n.id, 'aria-expanded': String(isOpen), title: n.folder.name,
      onclick: () => { isOpen ? open.delete(n.id) : open.add(n.id); draw({ anchor: n.key, animate: true }); },
    },
    h('span', { class: 'fi' }, glyph(n.folder.icon, 15) || icon('folder', 15)),
    h('span', {}, n.folder.name),
    h('span', { class: 'count' }, String(n.total)),
    n.empty ? null : icon(isOpen ? (n.side > 0 ? 'left' : 'right') : (n.side > 0 ? 'right' : 'left'), 13));
  }

  /** Переставляет узлы и вид от `from` к `to`; ушедшие тают в том, что их вобрал. */
  function play(steer) {
    const started = performance.now();
    steering = Boolean(steer);
    const paint = (time) => {
      let busy = false;
      for (const it of shown.values()) {
        const t = Math.max(0, Math.min(1, (time - it.delay) / MOTION));
        if (t < 1) busy = true;
        const k = ease(t);
        it.x = mix(it.from.x, it.to.x, k);
        it.y = mix(it.from.y, it.to.y, k);
        it.s = mix(it.from.s, it.to.s, it.born ? spring(t) : k);
        it.o = mix(it.from.o, it.to.o, k);
        const still = it.x === it.left && it.y === it.top && it.s === 1;
        it.el.style.transform = still ? '' : `translate(${it.x - it.left}px, ${it.y - it.top}px) scale(${it.s})`;
        it.el.style.opacity = it.o === 1 ? '' : String(it.o);
      }
      for (const it of shown.values()) {
        const parent = it.path && shown.get(it.parent);
        if (!parent) continue;
        it.path.setAttribute('d', curve(parent, it));
        it.path.style.strokeOpacity = it.o === 1 ? '' : String(it.o);
      }
      if (steering) {
        const t = Math.min(1, time / MOTION);
        const k = ease(t);
        for (const key of ['x', 'y', 'scale']) pz.view[key] = mix(steer.from[key], steer.to[key], k);
        pz.apply();
        if (t < 1) busy = true;
      }
      if (busy) {
        frame = requestAnimationFrame((now) => paint(now - started));
        return;
      }
      steering = false;
      for (const [key, it] of shown) {
        it.born = false;
        it.el.style.zIndex = '';
        if (!it.ghost) continue;
        it.el.remove();
        it.path?.remove();
        shown.delete(key);
      }
    };
    paint(0);
  }

  /**
   * anchor — ключ узла, который должен остаться на месте; animate — показать перемену движением;
   * refit — разложить заново и подогнать вид.
   */
  function draw({ anchor = null, animate = false, refit = false } = {}) {
    cancelAnimationFrame(frame);
    steering = false;
    const top = tree();
    top.forEach(measure);
    // Ветви держатся своей стороны; заново по сторонам они делятся только при общей перестройке.
    if (refit) sideOf.clear();
    const lists = [[], []];
    const heights = [0, 0];
    for (const n of top) {
      const i = sideOf.get(n.key) ?? (heights[0] <= heights[1] ? 0 : 1);
      sideOf.set(n.key, i);
      lists[i].push(n);
      heights[i] += n.height + GAP;
    }
    const [w, ht] = SIZE.root;
    const nodes = [{ key: 'root', kind: 'root', x: -w / 2, y: -ht / 2, side: 0, depth: 0, kids: [] }];
    lists.forEach((list, i) => {
      let y = -(heights[i] - GAP) / 2;
      for (const n of list) {
        place(n, i ? -1 : 1, 1, y, nodes, 'root');
        y += n.height + GAP;
      }
    });
    const xs = nodes.flatMap((n) => [n.x, n.x + SIZE[n.kind][0]]);
    const ys = nodes.flatMap((n) => [n.y, n.y + SIZE[n.kind][1]]);
    box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };

    const old = shown;
    const keys = new Set(nodes.map((n) => n.key));
    const gone = [...old].filter(([key]) => !keys.has(key));
    const moving = animate && !calm.matches && board.clientWidth > 0 && nodes.length + gone.length <= CROWD;

    // Чтобы щёлкнутый узел не уезжал из-под курсора, вид сдвигается вслед за ним.
    const was = !refit && old.get(anchor);
    const now = was && nodes.find((n) => n.key === anchor);
    const shift = now ? { x: now.x - was.x, y: now.y - was.y } : { x: 0, y: 0 };
    if (now) {
      pz.view.x -= shift.x * pz.view.scale;
      pz.view.y -= shift.y * pz.view.scale;
      pz.apply();
    }

    const here = (it) => ({ kind: it.kind, x: it.x + shift.x, y: it.y + shift.y, s: it.s, o: it.o });
    const inside = (kind, at) => ({
      kind,
      x: at.x + (SIZE[at.kind][0] - SIZE[kind][0]) / 2,
      y: at.y + (SIZE[at.kind][1] - SIZE[kind][1]) / 2,
      s: 0.4,
      o: 0,
    });
    shown = new Map();
    let born = 0;
    for (const n of nodes) {
      const it = { kind: n.kind, side: n.side, depth: n.depth, parent: n.parent, el: element(n), left: n.x, top: n.y, x: n.x, y: n.y, s: 1, o: 1, delay: 0 };
      it.to = { kind: n.kind, x: n.x, y: n.y, s: 1, o: 1 };
      const before = old.get(n.key);
      it.from = before ? here(before) : it.to;
      if (!before && moving) {
        // Новое вырастает из своей папки, а открытое кнопкой «ещё» — из самой кнопки.
        const more = n.kind === 'note' && old.get(`m:${n.parent === 'root' ? data.root?.id : n.parent.slice(2)}`);
        it.from = inside(n.kind, more ? here(more) : shown.get(n.parent).from);
        it.born = true;
        it.delay = Math.min(born++ * 9, 110);
      }
      shown.set(n.key, it);
    }
    if (moving) {
      for (const [key, it] of gone) {
        let into = it.parent;
        while (into && !keys.has(into)) into = old.get(into)?.parent;
        const target = shown.get(into || 'root').to;
        it.el.inert = true;
        it.el.removeAttribute('data-id');
        shown.set(key, { ...it, ghost: true, born: false, delay: 0, from: here(it), to: inside(it.kind, target), left: it.left + shift.x, top: it.top + shift.y });
        const el = shown.get(key).el;
        el.style.left = `${it.left + shift.x}px`;
        el.style.top = `${it.top + shift.y}px`;
      }
    }

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const it of shown.values()) {
      it.path = null;
      if (!it.parent) continue;
      it.path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      it.path.setAttribute('class', it.kind);
      it.path.setAttribute('d', curve(shown.get(it.parent) || shown.get('root'), it));
      svg.append(it.path);
    }
    const items = [...shown.values()];
    world.replaceChildren(svg, ...items.filter((it) => it.ghost).map((it) => it.el), ...items.filter((it) => !it.ghost).map((it) => it.el));
    if (anchor && anchor !== 'root') shown.get(anchor)?.el.focus({ preventScroll: true });

    let steer = null;
    if (refit) {
      const from = { ...pz.view };
      fit();
      if (moving) {
        steer = { from, to: { ...pz.view } };
        Object.assign(pz.view, from);
        pz.apply();
      }
    }
    if (moving) {
      // Пока всё движется, родители лежат поверх детей: те выходят из-под них и уходят под них.
      for (const it of items) it.el.style.zIndex = String(20 - it.depth - (it.ghost ? 10 : 0));
      play(steer);
    }
  }

  return {
    el,
    /** next = { folders, notes, children(parent), root — карта одной папки, current — открытая заметка } */
    render(next) {
      data = next;
      const id = data.root?.id || null;
      const changed = id !== scope;
      scope = id;
      open = id ? single : whole;
      title.textContent = id ? L('Карта папки') : L('Карта заметок');
      allButton.hidden = !id;
      closeButton.hidden = !id;
      count.textContent = id ? L`Заметок: ${data.notes.length}` : L`Папок: ${data.folders.length}, заметок: ${data.notes.length}`;
      // Карта папки открывается развёрнутой целиком, общая — только пока заметок немного.
      if (changed && id) {
        single.clear();
        data.folders.forEach((f) => single.add(f.id));
      }
      if (!id && fresh && data.notes.length <= 120) data.folders.forEach((f) => whole.add(f.id));
      // Вид подгоняется при смене карты; обновления той же самой его не сбивают.
      draw({ refit: changed || (!id && fresh) });
      if (!id) fresh = false;
    },
  };
}
