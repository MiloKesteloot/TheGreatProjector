// Editor for a level's device layer (shapes stuck to the device screen + the start point),
// drawn over the live projection from the current editor pose. Other levels of the room can be
// shown as ghosts, and dragged things snap to nearby edges, ghost shapes and ghost starts.
import type { LevelDef, Rect } from '../data';
import { SCREEN_W, SCREEN_H } from '../geom2d';
import type { Projection } from '../projection';
import { CHAR_R, type StartCheck } from '../physics2d';
import { drawScene } from '../render2d';

export type Layer = 'solid' | 'hazard' | 'goal' | 'hint';
export type DevSel = { layer: Layer; index: number } | 'start' | null;
export type Tool = 'select' | Layer;

export interface DeviceEvents {
  select(sel: DevSel): void;
  /** Data was mutated during a drag (not yet an undo step). */
  live(): void;
  /** A drag finished: record an undo step. */
  commit(): void;
}

type Drag =
  | { kind: 'move'; layer: Layer; index: number; from: [number, number]; orig: Rect }
  | { kind: 'resize'; layer: Layer; index: number; edges: [boolean, boolean, boolean, boolean]; orig: Rect; from: [number, number] }
  | { kind: 'start'; from: [number, number]; orig: [number, number] }
  | { kind: 'draw'; layer: Layer; index: number; anchor: [number, number] };

export const LAYERS: Layer[] = ['solid', 'hazard', 'goal', 'hint'];
const STROKE: Record<Layer, string> = { solid: '#888', hazard: '#8a0010', goal: '#4b1aa8', hint: '#0c8599' };
const SNAP_DIST = 6; // screen units: edges this close snap together
const norm = (r: Rect): Rect => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

/** A level's shapes of one kind (hint zones are optional in the data). */
export function rectsOf(l: LevelDef, layer: Layer): Rect[] {
  if (layer === 'hint') return (l.device.hint ??= []);
  return l.device[layer];
}

export interface Ghost {
  name: string;
  level: LevelDef;
}

export class DeviceEditor {
  tool: Tool = 'select';
  snap = true;
  showGhosts = true;
  level: LevelDef | null = null;
  /** The room's other levels. */
  ghosts: Ghost[] = [];
  proj: Projection | null = null;
  check: StartCheck | null = null;
  sel: DevSel = null;
  /** Hold Alt while dragging to turn snapping off. */
  alt = false;
  private ctx: CanvasRenderingContext2D;
  private drag: Drag | null = null;
  private guides: { x: number[]; y: number[] } = { x: [], y: [] };

  constructor(private canvas: HTMLCanvasElement, private ev: DeviceEvents) {
    canvas.width = SCREEN_W * 2;
    canvas.height = SCREEN_H * 2;
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', () => this.onUp());
    canvas.addEventListener('pointercancel', () => this.onUp());
  }

  get busy() {
    return this.drag !== null;
  }

  private toScreen(e: PointerEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * SCREEN_W, SCREEN_H - ((e.clientY - r.top) / r.height) * SCREEN_H];
  }

  private grid(v: number) {
    return this.snap && !this.alt ? Math.round(v / 5) * 5 : Math.round(v * 10) / 10;
  }

  // ---------- Snapping ----------
  private get snapping() {
    return this.snap && !this.alt;
  }

  /** Edge positions things can snap to, excluding the shape being dragged. */
  private targets(axis: 0 | 1, skip?: { layer: Layer; index: number }): number[] {
    const out = axis === 0 ? [0, SCREEN_W] : [0, SCREEN_H];
    const add = (r: Rect) => {
      const n = norm(r);
      out.push(n[axis], n[axis + 2]);
    };
    if (this.level) {
      for (const layer of LAYERS) {
        rectsOf(this.level, layer).forEach((r, i) => {
          if (!skip || skip.layer !== layer || skip.index !== i) add(r);
        });
      }
    }
    if (this.showGhosts) for (const g of this.ghosts) for (const layer of LAYERS) rectsOf(g.level, layer).forEach(add);
    return out;
  }

  /** The nearest target to any of `vals` (within SNAP_DIST): returns the offset to apply. */
  private nearest(vals: number[], targets: number[]): { off: number; at: number } | null {
    let best: { off: number; at: number } | null = null;
    for (const v of vals) {
      for (const t of targets) {
        const off = t - v;
        if (Math.abs(off) <= SNAP_DIST && (!best || Math.abs(off) < Math.abs(best.off))) best = { off, at: t };
      }
    }
    return best;
  }

  /** Snap one edge value: to a nearby edge if there is one, otherwise to the grid. */
  private snapEdge(v: number, axis: 0 | 1, skip?: { layer: Layer; index: number }) {
    if (this.snapping) {
      const n = this.nearest([v], this.targets(axis, skip));
      if (n) {
        this.guides[axis === 0 ? 'x' : 'y'].push(n.at);
        return n.at;
      }
    }
    return this.grid(v);
  }

  /** Where the start marker snaps: another level's start, or standing on top of a shape. */
  private snapStart(x: number, y: number): [number, number] {
    if (this.snapping) {
      if (this.showGhosts) {
        for (const g of this.ghosts) {
          const [gx, gy] = g.level.start;
          if (Math.hypot(gx - x, gy - y) <= SNAP_DIST * 1.5) {
            this.guides.x.push(gx);
            this.guides.y.push(gy);
            return [gx, gy];
          }
        }
      }
      // Standing on a surface: y = top edge + the character's radius.
      const tops = this.targets(1).map((t) => t + CHAR_R);
      const n = this.nearest([y], tops);
      if (n) {
        this.guides.y.push(n.at - CHAR_R);
        return [this.grid(x), n.at];
      }
    }
    return [this.grid(x), this.grid(y)];
  }

  // ---------- Picking ----------
  /** The device shape nearest the point (within a few units); inside several → the smallest. */
  private hitRect(x: number, y: number): { layer: Layer; index: number } | null {
    if (!this.level) return null;
    let best: { layer: Layer; index: number } | null = null;
    let bestD = 8;
    let bestA = Infinity;
    for (const layer of LAYERS) {
      rectsOf(this.level, layer).forEach((r, i) => {
        const [x0, y0, x1, y1] = norm(r);
        const d = Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1));
        const a = (x1 - x0) * (y1 - y0);
        if (d < bestD || (d === bestD && a < bestA)) {
          best = { layer, index: i };
          bestD = d;
          bestA = a;
        }
      });
    }
    return best;
  }

  private nearStart(x: number, y: number) {
    return !!this.level && Math.hypot(x - this.level.start[0], y - this.level.start[1]) < 14;
  }

  private edgesNear(r: Rect, x: number, y: number): [boolean, boolean, boolean, boolean] | null {
    const [x0, y0, x1, y1] = norm(r);
    const t = 5;
    if (x < x0 - t || x > x1 + t || y < y0 - t || y > y1 + t) return null;
    const e: [boolean, boolean, boolean, boolean] = [Math.abs(x - x0) < t, Math.abs(y - y0) < t, Math.abs(x - x1) < t, Math.abs(y - y1) < t];
    return e.some(Boolean) ? e : null;
  }

  private selRect(): Rect | undefined {
    if (!this.level || !this.sel || this.sel === 'start') return undefined;
    return rectsOf(this.level, this.sel.layer)[this.sel.index];
  }

  // ---------- Pointer ----------
  private onDown(e: PointerEvent) {
    if (!this.level || e.button !== 0) return;
    this.alt = e.altKey;
    this.canvas.setPointerCapture(e.pointerId);
    const [x, y] = this.toScreen(e);
    const lv = this.level;
    this.guides = { x: [], y: [] };
    if (this.tool !== 'select') {
      const sx = this.snapEdge(x, 0), sy = this.snapEdge(y, 1);
      const layer = this.tool;
      const rs = rectsOf(lv, layer);
      rs.push([sx, sy, sx, sy]);
      const index = rs.length - 1;
      this.drag = { kind: 'draw', layer, index, anchor: [sx, sy] };
      this.setSel({ layer, index });
      return;
    }
    const [stx, sty] = lv.start;
    if (this.nearStart(x, y)) {
      this.drag = { kind: 'start', from: [x, y], orig: [stx, sty] };
      this.setSel('start');
      return;
    }
    const sr = this.selRect();
    if (sr && this.sel && this.sel !== 'start') {
      const edges = this.edgesNear(sr, x, y);
      if (edges) {
        this.drag = { kind: 'resize', layer: this.sel.layer, index: this.sel.index, edges, orig: norm(sr), from: [x, y] };
        return;
      }
    }
    const hit = this.hitRect(x, y);
    if (hit) {
      this.drag = { kind: 'move', ...hit, from: [x, y], orig: norm(rectsOf(lv, hit.layer)[hit.index]) };
      this.setSel(hit);
    } else {
      this.setSel(null);
    }
  }

  private onMove(e: PointerEvent) {
    const [x, y] = this.toScreen(e);
    if (!this.drag || !this.level) {
      this.updateCursor(x, y);
      return;
    }
    this.alt = e.altKey;
    this.guides = { x: [], y: [] };
    const d = this.drag;
    const lv = this.level;
    if (d.kind === 'start') {
      lv.start = this.snapStart(d.orig[0] + x - d.from[0], d.orig[1] + y - d.from[1]);
    } else if (d.kind === 'draw') {
      const skip = { layer: d.layer, index: d.index };
      rectsOf(lv, d.layer)[d.index] = [d.anchor[0], d.anchor[1], this.snapEdge(x, 0, skip), this.snapEdge(y, 1, skip)];
    } else if (d.kind === 'move') {
      const o = d.orig;
      const skip = { layer: d.layer, index: d.index };
      let dx = x - d.from[0];
      let dy = y - d.from[1];
      // Snap whichever edge is nearest to something; otherwise move in grid steps.
      const nx = this.snapping ? this.nearest([o[0] + dx, o[2] + dx], this.targets(0, skip)) : null;
      const ny = this.snapping ? this.nearest([o[1] + dy, o[3] + dy], this.targets(1, skip)) : null;
      if (nx) { dx += nx.off; this.guides.x.push(nx.at); } else dx = this.grid(dx);
      if (ny) { dy += ny.off; this.guides.y.push(ny.at); } else dy = this.grid(dy);
      rectsOf(lv, d.layer)[d.index] = [o[0] + dx, o[1] + dy, o[2] + dx, o[3] + dy];
    } else {
      const skip = { layer: d.layer, index: d.index };
      const r: Rect = [...d.orig];
      const [l, b, rr, t] = d.edges;
      if (l) r[0] = this.snapEdge(x, 0, skip);
      if (b) r[1] = this.snapEdge(y, 1, skip);
      if (rr) r[2] = this.snapEdge(x, 0, skip);
      if (t) r[3] = this.snapEdge(y, 1, skip);
      rectsOf(lv, d.layer)[d.index] = r;
    }
    this.ev.live();
  }

  private onUp() {
    const d = this.drag;
    this.guides = { x: [], y: [] };
    if (!d || !this.level) return;
    this.drag = null;
    if (d.kind === 'draw' || d.kind === 'resize' || d.kind === 'move') {
      const rs = rectsOf(this.level, d.layer);
      const r = norm(rs[d.index]);
      if (d.kind === 'draw' && (r[2] - r[0] < 2 || r[3] - r[1] < 2)) {
        rs.splice(d.index, 1);
        this.setSel(null);
        this.ev.live();
        return;
      }
      rs[d.index] = r;
      if (d.kind === 'draw') this.tool = 'select';
    }
    this.ev.commit();
  }

  private updateCursor(x: number, y: number) {
    if (!this.level) return;
    let cursor = this.tool === 'select' ? 'default' : 'crosshair';
    if (this.tool === 'select') {
      const sr = this.selRect();
      const e = sr && this.edgesNear(sr, x, y);
      if (this.nearStart(x, y)) cursor = 'grab';
      else if (e) cursor = (e[0] || e[2]) && (e[1] || e[3]) ? 'move' : e[0] || e[2] ? 'ew-resize' : 'ns-resize';
      else if (this.hitRect(x, y)) cursor = 'move';
    }
    this.canvas.style.cursor = cursor;
  }

  private setSel(s: DevSel) {
    this.sel = s;
    this.ev.select(s);
  }

  // ---------- Drawing ----------
  draw() {
    const ctx = this.ctx;
    const lv = this.level;
    const chk = this.check;
    const startDraw = lv
      ? chk && chk.ok
        ? { x: chk.x, y: chk.y, facing: 1 }
        : { x: lv.start[0], y: lv.start[1], facing: 1, flash: true }
      : null;
    drawScene(ctx, this.proj, startDraw, { time: 0 });
    if (!lv) return;
    const s = this.canvas.width / SCREEN_W;
    ctx.setTransform(s, 0, 0, -s, 0, this.canvas.height);

    // Ghosts: the room's other levels, faint.
    if (this.showGhosts) {
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      for (const g of this.ghosts) {
        for (const layer of LAYERS) {
          ctx.strokeStyle = layer === 'solid' ? '#9aa' : STROKE[layer];
          for (const r of rectsOf(g.level, layer)) {
            const [x0, y0, x1, y1] = norm(r);
            ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
          }
        }
        ctx.strokeStyle = '#ff9a3c';
        ctx.setLineDash([]);
        const [gx, gy] = g.level.start;
        ctx.beginPath();
        ctx.arc(gx, gy, CHAR_R, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([2, 3]);
      }
      ctx.restore();
      // Labels for ghost starts (drawn unflipped).
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.font = `${10 * (s / 2)}px system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(220, 110, 0, 0.75)';
      ctx.textAlign = 'center';
      for (const g of this.ghosts) {
        const [gx, gy] = g.level.start;
        ctx.fillText(g.name, gx * s, this.canvas.height - (gy + CHAR_R + 3) * s);
      }
      ctx.restore();
      ctx.setTransform(s, 0, 0, -s, 0, this.canvas.height);
    }

    // This level's device shapes, outlined so they're distinguishable from world shapes.
    for (const layer of LAYERS) {
      rectsOf(lv, layer).forEach((r, i) => {
        const [x0, y0, x1, y1] = norm(r);
        const selected = this.sel && this.sel !== 'start' && this.sel.layer === layer && this.sel.index === i;
        if (layer === 'hint') {
          ctx.fillStyle = 'rgba(21, 170, 191, 0.12)';
          ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
        ctx.setLineDash(selected ? [] : [3, 2]);
        ctx.strokeStyle = selected ? '#00a2ff' : STROKE[layer];
        ctx.lineWidth = selected ? 1.5 : 1;
        ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
        if (selected) {
          ctx.fillStyle = '#00a2ff';
          for (const [hx, hy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) ctx.fillRect(hx - 2.5, hy - 2.5, 5, 5);
        }
      });
    }
    ctx.setLineDash([]);
    // Hint zone labels.
    const hints = rectsOf(lv, 'hint');
    if (hints.length) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.font = `${10 * (s / 2)}px system-ui, sans-serif`;
      ctx.fillStyle = '#0c8599';
      for (const r of hints) {
        const [x0, , , y1] = norm(r);
        ctx.fillText('hint zone', (x0 + 3) * s, this.canvas.height - (y1 - 11) * s);
      }
      ctx.restore();
      ctx.setTransform(s, 0, 0, -s, 0, this.canvas.height);
    }

    // Snap guides.
    if (this.drag) {
      ctx.strokeStyle = '#f03e94';
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      for (const gx of this.guides.x) { ctx.moveTo(gx, 0); ctx.lineTo(gx, SCREEN_H); }
      for (const gy of this.guides.y) { ctx.moveTo(0, gy); ctx.lineTo(SCREEN_W, gy); }
      ctx.stroke();
    }

    // Start marker: where the level's start is (the character above may be pushed out of it).
    const [sx, sy] = lv.start;
    ctx.strokeStyle = this.sel === 'start' ? '#00a2ff' : '#ff7a00';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(sx - 12, sy); ctx.lineTo(sx - 9, sy);
    ctx.moveTo(sx + 9, sy); ctx.lineTo(sx + 12, sy);
    ctx.moveTo(sx, sy - 12); ctx.lineTo(sx, sy - 9);
    ctx.moveTo(sx, sy + 9); ctx.lineTo(sx, sy + 12);
    ctx.stroke();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
}
