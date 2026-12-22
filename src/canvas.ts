// Read-only viewer for Obsidian Canvas files (JSON Canvas 1.0: https://jsoncanvas.org).
// Pure helpers (parse, geometry, colours) are separate from the DOM viewer so they can be unit tested.

export type Side = 'top' | 'right' | 'bottom' | 'left';

export interface CanvasNode {
  id: string;
  type: 'text' | 'file' | 'link' | 'group';
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
}

export interface CanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: Side;
  toSide?: Side;
  fromEnd?: 'none' | 'arrow';
  toEnd?: 'none' | 'arrow';
  color?: string;
  label?: string;
}

export interface CanvasData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];
const NODE_TYPES = ['text', 'file', 'link', 'group'];
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v));
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** Parses a .canvas file, dropping malformed nodes and edges that point at missing nodes. */
export function parseCanvas(text: string): CanvasData {
  let raw: { nodes?: unknown[]; edges?: unknown[] };
  try {
    raw = JSON.parse(text || '{}');
  } catch {
    throw new Error('Canvasファイルを読み取れませんでした（JSONの形式が正しくありません）');
  }
  const nodes: CanvasNode[] = [];
  for (const n of Array.isArray(raw.nodes) ? raw.nodes : []) {
    const o = n as Record<string, unknown>;
    const node: CanvasNode = {
      id: String(o.id ?? ''),
      type: NODE_TYPES.includes(String(o.type)) ? (o.type as CanvasNode['type']) : 'text',
      x: num(o.x),
      y: num(o.y),
      width: num(o.width),
      height: num(o.height),
      color: str(o.color),
      text: str(o.text),
      file: str(o.file),
      subpath: str(o.subpath),
      url: str(o.url),
      label: str(o.label),
    };
    if (!node.id || ![node.x, node.y, node.width, node.height].every(Number.isFinite) || node.width <= 0 || node.height <= 0) continue;
    nodes.push(node);
  }
  const ids = new Set(nodes.map((n) => n.id));
  const edges: CanvasEdge[] = [];
  for (const e of Array.isArray(raw.edges) ? raw.edges : []) {
    const o = e as Record<string, unknown>;
    const edge: CanvasEdge = {
      id: String(o.id ?? ''),
      fromNode: String(o.fromNode ?? ''),
      toNode: String(o.toNode ?? ''),
      fromSide: SIDES.includes(o.fromSide as Side) ? (o.fromSide as Side) : undefined,
      toSide: SIDES.includes(o.toSide as Side) ? (o.toSide as Side) : undefined,
      fromEnd: o.fromEnd === 'arrow' ? 'arrow' : 'none',
      toEnd: o.toEnd === 'none' ? 'none' : 'arrow',
      color: str(o.color),
      label: str(o.label),
    };
    if (ids.has(edge.fromNode) && ids.has(edge.toNode)) edges.push(edge);
  }
  return { nodes, edges };
}

export interface Bounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

export function canvasBounds(nodes: CanvasNode[], padding = 80): Bounds {
  if (!nodes.length) return { minX: 0, minY: 0, width: 400, height: 300 };
  const minX = Math.min(...nodes.map((n) => n.x)) - padding;
  const minY = Math.min(...nodes.map((n) => n.y)) - padding;
  const maxX = Math.max(...nodes.map((n) => n.x + n.width)) + padding;
  const maxY = Math.max(...nodes.map((n) => n.y + n.height)) + padding;
  return { minX, minY, width: maxX - minX, height: maxY - minY };
}

const PRESET: Record<string, string> = {
  '1': '#e93147',
  '2': '#ec7500',
  '3': '#e0ac00',
  '4': '#08b94e',
  '5': '#00bfbc',
  '6': '#7852ee',
};

/** Canvas colours are "1"–"6" presets or hex; anything else is ignored (never injected into CSS). */
export function canvasColor(c?: string): string | null {
  if (!c) return null;
  if (PRESET[c]) return PRESET[c];
  return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c) ? c : null;
}

export function anchor(n: CanvasNode, side: Side): { x: number; y: number } {
  switch (side) {
    case 'top':
      return { x: n.x + n.width / 2, y: n.y };
    case 'bottom':
      return { x: n.x + n.width / 2, y: n.y + n.height };
    case 'left':
      return { x: n.x, y: n.y + n.height / 2 };
    case 'right':
      return { x: n.x + n.width, y: n.y + n.height / 2 };
  }
}

/** Picks the facing sides when an edge does not specify them. */
export function autoSides(from: CanvasNode, to: CanvasNode): [Side, Side] {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
  return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
}

const NORMAL: Record<Side, [number, number]> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

/** Cubic Bézier between two anchors, leaving each node perpendicular to its side (like Obsidian). */
export function edgePath(a: { x: number; y: number }, aSide: Side, b: { x: number; y: number }, bSide: Side): string {
  const d = Math.max(40, Math.hypot(b.x - a.x, b.y - a.y) * 0.4);
  const [ax, ay] = NORMAL[aSide];
  const [bx, by] = NORMAL[bSide];
  const r = (v: number) => Math.round(v * 10) / 10;
  return `M ${r(a.x)} ${r(a.y)} C ${r(a.x + ax * d)} ${r(a.y + ay * d)}, ${r(b.x + bx * d)} ${r(b.y + by * d)}, ${r(b.x)} ${r(b.y)}`;
}

/* ---------- DOM viewer ---------- */

export interface CanvasDeps {
  /** Renders Markdown text into a card. */
  renderText(el: HTMLElement, markdown: string): void;
  /** Renders a vault file (note, image, other) into a card. */
  renderFile(el: HTMLElement, path: string, subpath?: string): void;
}

export interface CanvasView {
  fit(): void;
  destroy(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function mountCanvas(host: HTMLElement, data: CanvasData, deps: CanvasDeps): CanvasView {
  const doc = host.ownerDocument;
  const b = canvasBounds(data.nodes);
  const byId = new Map(data.nodes.map((n) => [n.id, n]));

  const viewport = doc.createElement('div');
  viewport.className = 'canvas-viewport';
  const world = doc.createElement('div');
  world.className = 'canvas-world';
  world.style.width = `${b.width}px`;
  world.style.height = `${b.height}px`;

  // Edges
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'canvas-edges');
  svg.setAttribute('width', String(b.width));
  svg.setAttribute('height', String(b.height));
  svg.setAttribute('viewBox', `${b.minX} ${b.minY} ${b.width} ${b.height}`);
  const defs = doc.createElementNS(SVG_NS, 'defs');
  const markers = new Map<string, string>();
  const markerFor = (color: string) => {
    if (!markers.has(color)) {
      const id = `arrow-${markers.size}`;
      const m = doc.createElementNS(SVG_NS, 'marker');
      m.setAttribute('id', id);
      m.setAttribute('viewBox', '0 0 10 10');
      m.setAttribute('refX', '9');
      m.setAttribute('refY', '5');
      m.setAttribute('markerWidth', '7');
      m.setAttribute('markerHeight', '7');
      m.setAttribute('orient', 'auto-start-reverse');
      const p = doc.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
      p.setAttribute('fill', color);
      m.appendChild(p);
      defs.appendChild(m);
      markers.set(color, id);
    }
    return markers.get(color)!;
  };
  svg.appendChild(defs);

  for (const e of data.edges) {
    const from = byId.get(e.fromNode)!;
    const to = byId.get(e.toNode)!;
    const [autoFrom, autoTo] = autoSides(from, to);
    const fs = e.fromSide ?? autoFrom;
    const ts = e.toSide ?? autoTo;
    const a = anchor(from, fs);
    const c = anchor(to, ts);
    const color = canvasColor(e.color) ?? 'var(--canvas-edge)';
    const markerColor = canvasColor(e.color) ?? '#8a8a96';
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', edgePath(a, fs, c, ts));
    path.setAttribute('class', 'canvas-edge');
    path.style.stroke = color;
    if (e.toEnd !== 'none') path.setAttribute('marker-end', `url(#${markerFor(markerColor)})`);
    if (e.fromEnd === 'arrow') path.setAttribute('marker-start', `url(#${markerFor(markerColor)})`);
    svg.appendChild(path);
    if (e.label) {
      const t = doc.createElementNS(SVG_NS, 'text');
      t.setAttribute('x', String((a.x + c.x) / 2));
      t.setAttribute('y', String((a.y + c.y) / 2));
      t.setAttribute('class', 'canvas-edge-label');
      t.setAttribute('text-anchor', 'middle');
      t.textContent = e.label;
      svg.appendChild(t);
    }
  }
  world.appendChild(svg);

  // Nodes: groups first so they sit behind cards.
  const ordered = [...data.nodes.filter((n) => n.type === 'group'), ...data.nodes.filter((n) => n.type !== 'group')];
  for (const n of ordered) {
    const el = doc.createElement('div');
    el.className = `canvas-node canvas-${n.type}`;
    el.style.left = `${n.x - b.minX}px`;
    el.style.top = `${n.y - b.minY}px`;
    el.style.width = `${n.width}px`;
    el.style.height = `${n.height}px`;
    const color = canvasColor(n.color);
    if (color) el.style.setProperty('--node-color', color);

    if (n.type === 'group') {
      if (n.label) {
        const label = doc.createElement('div');
        label.className = 'canvas-group-label';
        label.textContent = n.label;
        el.appendChild(label);
      }
    } else {
      const content = doc.createElement('div');
      content.className = 'canvas-node-content';
      if (n.type === 'text') {
        content.classList.add('markdown-body');
        deps.renderText(content, n.text ?? '');
      } else if (n.type === 'file' && n.file) {
        deps.renderFile(content, n.file, n.subpath);
      } else if (n.type === 'link' && n.url && /^https?:\/\//i.test(n.url)) {
        const a = doc.createElement('a');
        a.setAttribute('href', n.url);
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
        a.className = 'canvas-url';
        a.textContent = n.url;
        content.appendChild(a);
      }
      el.appendChild(content);
    }
    world.appendChild(el);
  }

  // Zoom controls
  const controls = doc.createElement('div');
  controls.className = 'canvas-controls';
  controls.innerHTML =
    '<button type="button" data-act="in" aria-label="拡大">＋</button><button type="button" data-act="out" aria-label="縮小">－</button><button type="button" data-act="fit" aria-label="全体を表示">全体</button>';

  viewport.append(world);
  host.replaceChildren(viewport, controls);

  /* ---- Pan & zoom ---- */
  let scale = 1;
  let tx = 0;
  let ty = 0;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const apply = () => {
    world.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  };
  const zoomAt = (factor: number, cx: number, cy: number) => {
    const next = clamp(scale * factor, 0.05, 4);
    tx = cx - (cx - tx) * (next / scale);
    ty = cy - (cy - ty) * (next / scale);
    scale = next;
    apply();
  };
  const fit = () => {
    const vw = viewport.clientWidth || 800;
    const vh = viewport.clientHeight || 600;
    scale = clamp(Math.min(vw / b.width, vh / b.height) * 0.95, 0.05, 1.5);
    tx = (vw - b.width * scale) / 2;
    ty = (vh - b.height * scale) / 2;
    apply();
  };

  const pointers = new Map<number, { x: number; y: number }>();
  let moved = false;
  let startX = 0;
  let startY = 0;
  let pinchDist = 0;
  const local = (e: PointerEvent | WheelEvent) => {
    const r = viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onDown = (e: PointerEvent) => {
    pointers.set(e.pointerId, local(e));
    if (pointers.size === 1) {
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
    } else if (pointers.size === 2) {
      const [p, q] = [...pointers.values()];
      pinchDist = Math.hypot(p.x - q.x, p.y - q.y);
      moved = true;
    }
  };
  const onMove = (e: PointerEvent) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const cur = local(e);
    if (pointers.size === 1) {
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) > 5) {
        moved = true;
        viewport.setPointerCapture?.(e.pointerId);
      }
      if (moved) {
        tx += cur.x - prev.x;
        ty += cur.y - prev.y;
        apply();
      }
    } else if (pointers.size === 2) {
      const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1];
      const dist = Math.hypot(cur.x - other.x, cur.y - other.y);
      const midPrev = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
      const mid = { x: (cur.x + other.x) / 2, y: (cur.y + other.y) / 2 };
      tx += mid.x - midPrev.x;
      ty += mid.y - midPrev.y;
      if (pinchDist > 0) zoomAt(dist / pinchDist, mid.x, mid.y);
      pinchDist = dist;
    }
    pointers.set(e.pointerId, cur);
  };
  const onUp = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
  };
  // A drag should not count as a tap on a link inside a card.
  const onClickCapture = (e: MouseEvent) => {
    if (moved) {
      e.preventDefault();
      e.stopPropagation();
      moved = false;
    }
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = local(e);
    if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), p.x, p.y);
    else {
      tx -= e.deltaX;
      ty -= e.deltaY;
      apply();
    }
  };
  const onControl = (e: MouseEvent) => {
    const act = (e.target as HTMLElement).closest('button')?.dataset.act;
    const cx = viewport.clientWidth / 2;
    const cy = viewport.clientHeight / 2;
    if (act === 'in') zoomAt(1.25, cx, cy);
    else if (act === 'out') zoomAt(0.8, cx, cy);
    else if (act === 'fit') fit();
  };
  const onResize = () => fit();

  viewport.addEventListener('pointerdown', onDown);
  viewport.addEventListener('pointermove', onMove);
  viewport.addEventListener('pointerup', onUp);
  viewport.addEventListener('pointercancel', onUp);
  viewport.addEventListener('click', onClickCapture, true);
  viewport.addEventListener('wheel', onWheel, { passive: false });
  controls.addEventListener('click', onControl);
  window.addEventListener('resize', onResize);
  requestAnimationFrame(fit);

  return {
    fit,
    destroy() {
      window.removeEventListener('resize', onResize);
      host.replaceChildren();
    },
  };
}
