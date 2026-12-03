import { SCREEN_W, SCREEN_H, type MultiPolygon } from './geom2d';
import type { Projection } from './projection';
import { CHAR_R } from './physics2d';

export const COLORS = {
  bg: '#ffffff',
  solid: '#111111',
  hazard: '#e2323c',
  goal: '#8a3ffc',
};

function fillMP(ctx: CanvasRenderingContext2D, mp: MultiPolygon, color: string) {
  if (!mp.length) return;
  ctx.beginPath();
  for (const poly of mp) {
    for (const ring of poly) {
      ring.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
    }
  }
  ctx.fillStyle = color;
  ctx.fill('evenodd');
}

export interface CharDraw {
  x: number;
  y: number;
  facing: number;
  alpha?: number;
  flash?: boolean;
}

/** Draw the 2D scene into a canvas of any pixel size (scaled to the 4:3 screen). */
export function drawScene(ctx: CanvasRenderingContext2D, proj: Projection | null, ch: CharDraw | null, opts: { time?: number } = {}) {
  const { width, height } = ctx.canvas;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
  const s = width / SCREEN_W;
  ctx.setTransform(s, 0, 0, -s, 0, height);
  if (proj) {
    for (const d of proj.decor) fillMP(ctx, d.mp, d.color);
    fillMP(ctx, proj.hazard, COLORS.hazard);
    fillMP(ctx, proj.goal, COLORS.goal);
    fillMP(ctx, proj.solid, COLORS.solid);
  }
  if (ch) drawCharacter(ctx, ch, opts.time ?? 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  void SCREEN_H;
}

function drawCharacter(ctx: CanvasRenderingContext2D, ch: CharDraw, time: number) {
  const flashOn = ch.flash && Math.floor(time * 8) % 2 === 0;
  const k = CHAR_R / 8; // the drawing was designed at radius 8
  ctx.save();
  ctx.globalAlpha = ch.alpha ?? 1;
  ctx.beginPath();
  ctx.arc(ch.x, ch.y, CHAR_R - 0.75 * k, 0, Math.PI * 2);
  ctx.fillStyle = flashOn ? COLORS.hazard : '#ffffff';
  ctx.fill();
  ctx.lineWidth = 1.5 * k;
  ctx.strokeStyle = flashOn ? '#7a0008' : '#111111';
  ctx.stroke();
  // Eyes
  ctx.fillStyle = '#111111';
  const ex = ch.x + ch.facing * 2 * k;
  ctx.beginPath();
  ctx.arc(ex - 2.3 * k, ch.y + 1.5 * k, 1.1 * k, 0, Math.PI * 2);
  ctx.arc(ex + 2.3 * k, ch.y + 1.5 * k, 1.1 * k, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
