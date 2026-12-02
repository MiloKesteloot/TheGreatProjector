// Editor for a level's device layer (shapes stuck to the device screen + the start point),
// drawn over the live projection from the current editor pose.
import type { LevelDef, Rect } from '../data';
import { SCREEN_W, SCREEN_H } from '../geom2d';
import type { Projection } from '../projection';
import type { StartCheck } from '../physics2d';
import { drawScene, COLORS } from '../render2d';

export type Layer = 'solid' | 'hazard' | 'goal';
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

const LAYERS: Layer[] = ['solid', 'hazard', 'goal'];
const STROKE: Record<Layer, string> = { solid: '#000', hazard: '#8a0010', goal: '#4b1aa8' };
const norm = (r: Rect): Rect => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

export class DeviceEditor {
  tool: Tool = 'select';
  snap = true;
  level: LevelDef | null = null;
  proj: Projection | null = null;
  check: StartCheck | null = null;
  sel: DevSel = null;
  private ctx: CanvasRenderingContext2D;
  private drag: Drag | null = null;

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

  private snapV(v: number) {
    return this.snap ? Math.round(v / 5) * 5 : Math.round(v * 10) / 10;
  }

  /** The device shape nearest the point (within a few units); inside several → the smallest. */
  private hitRect(x: number, y: number): { layer: Layer; index: number } | null {
    if (!this.level) return null;
    let best: { layer: Layer; index: number } | null = null;
    let bestD = 8;
    let bestA = Infinity;
    for (const layer of LAYERS) {
      this.level.device[layer].forEach((r, i) => {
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

  private onDown(e: PointerEvent) {
    if (!this.level || e.button !== 0) return;
    this.canvas.setPointerCapture(e.pointerId);
    const [x, y] = this.toScreen(e);
    const lv = this.level;
    if (this.tool !== 'select') {
      const sx = this.snapV(x), sy = this.snapV(y);
      const layer = this.tool;
      lv.device[layer].push([sx, sy, sx, sy]);
      const index = lv.device[layer].length - 1;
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
    if (this.sel && this.sel !== 'start') {
      const r = lv.device[this.sel.layer][this.sel.index];
      const edges = r && this.edgesNear(r, x, y);
      if (r && edges) {
        this.drag = { kind: 'resize', layer: this.sel.layer, index: this.sel.index, edges, orig: norm(r), from: [x, y] };
        return;
      }
    }
    const hit = this.hitRect(x, y);
    if (hit) {
      this.drag = { kind: 'move', ...hit, from: [x, y], orig: norm(lv.device[hit.layer][hit.index]) };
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
    const d = this.drag;
    const lv = this.level;
    if (d.kind === 'start') {
      lv.start = [this.snapV(d.orig[0] + x - d.from[0]), this.snapV(d.orig[1] + y - d.from[1])];
    } else if (d.kind === 'draw') {
      lv.device[d.layer][d.index] = [d.anchor[0], d.anchor[1], this.snapV(x), this.snapV(y)];
    } else if (d.kind === 'move') {
      const dx = this.snapV(x - d.from[0]), dy = this.snapV(y - d.from[1]);
      const o = d.orig;
      lv.device[d.layer][d.index] = [o[0] + dx, o[1] + dy, o[2] + dx, o[3] + dy];
    } else {
      const r: Rect = [...d.orig];
      const [l, b, rr, t] = d.edges;
      if (l) r[0] = this.snapV(x);
      if (b) r[1] = this.snapV(y);
      if (rr) r[2] = this.snapV(x);
      if (t) r[3] = this.snapV(y);
      lv.device[d.layer][d.index] = r;
    }
    this.ev.live();
  }

  private onUp() {
    const d = this.drag;
    if (!d || !this.level) return;
    this.drag = null;
    if (d.kind === 'draw' || d.kind === 'resize' || d.kind === 'move') {
      const rs = this.level.device[d.layer];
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
      if (this.nearStart(x, y)) cursor = 'grab';
      else if (this.sel && this.sel !== 'start' && this.level.device[this.sel.layer][this.sel.index]) {
        const e = this.edgesNear(this.level.device[this.sel.layer][this.sel.index], x, y);
        if (e) cursor = (e[0] || e[2]) && (e[1] || e[3]) ? 'move' : e[0] || e[2] ? 'ew-resize' : 'ns-resize';
        else if (this.hitRect(x, y)) cursor = 'move';
      } else if (this.hitRect(x, y)) cursor = 'move';
    }
    this.canvas.style.cursor = cursor;
  }

  private setSel(s: DevSel) {
    this.sel = s;
    this.ev.select(s);
  }

  draw(time: number) {
    const ctx = this.ctx;
    const lv = this.level;
    const chk = this.check;
    const startDraw = lv
      ? chk && chk.ok
        ? { x: chk.x, y: chk.y, facing: 1 }
        : { x: lv.start[0], y: lv.start[1], facing: 1, flash: true }
      : null;
    drawScene(ctx, this.proj, startDraw, { time: 0 });
    void time;
    if (!lv) return;
    const s = this.canvas.width / SCREEN_W;
    ctx.setTransform(s, 0, 0, -s, 0, this.canvas.height);
    // Device-layer outlines, so they're distinguishable from world shapes.
    ctx.lineWidth = 1;
    for (const layer of LAYERS) {
      lv.device[layer].forEach((r, i) => {
        const [x0, y0, x1, y1] = norm(r);
        const selected = this.sel && this.sel !== 'start' && this.sel.layer === layer && this.sel.index === i;
        ctx.setLineDash(selected ? [] : [3, 2]);
        ctx.strokeStyle = selected ? '#00a2ff' : layer === 'solid' ? '#888' : STROKE[layer];
        ctx.lineWidth = selected ? 1.5 : 1;
        ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
        if (selected) {
          ctx.fillStyle = '#00a2ff';
          for (const [hx, hy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) ctx.fillRect(hx - 2.5, hy - 2.5, 5, 5);
        }
      });
    }
    ctx.setLineDash([]);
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
    void COLORS;
  }
}
