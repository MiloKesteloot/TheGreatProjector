// 2D geometry helpers in device-screen space (x right, y up, 0..SCREEN_W x 0..SCREEN_H).
import pcDefault from 'polygon-clipping';
import type { MultiPolygon, Polygon, Pair } from 'polygon-clipping';

export type { MultiPolygon, Polygon, Pair };
export type Vec2 = [number, number];

const pc = pcDefault as unknown as typeof import('polygon-clipping');

export const SCREEN_W = 400;
export const SCREEN_H = 300;

const nonEmpty = (g: MultiPolygon) => g.length > 0;

// Boolean ops that tolerate empty inputs and never throw (polygon-clipping can occasionally
// fail on degenerate float input; in that case we fall back to a sensible approximation).
export function union(...gs: MultiPolygon[]): MultiPolygon {
  const parts = gs.filter(nonEmpty);
  if (parts.length === 0) return [];
  if (parts.length === 1) return parts[0];
  try {
    return pc.union(parts[0], ...parts.slice(1));
  } catch {
    return parts.flat();
  }
}

export function intersection(a: MultiPolygon, ...bs: MultiPolygon[]): MultiPolygon {
  if (!nonEmpty(a) || bs.some((b) => !nonEmpty(b))) return [];
  try {
    return pc.intersection(a, ...bs);
  } catch {
    return [];
  }
}

export function difference(a: MultiPolygon, ...bs: MultiPolygon[]): MultiPolygon {
  if (!nonEmpty(a)) return [];
  const parts = bs.filter(nonEmpty);
  if (parts.length === 0) return a;
  try {
    return pc.difference(a, ...parts);
  } catch {
    return a;
  }
}

export function rect(x0: number, y0: number, x1: number, y1: number): MultiPolygon {
  return [[[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]];
}

export function signedArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

export function mpArea(mp: MultiPolygon): number {
  let a = 0;
  for (const poly of mp) {
    poly.forEach((ring, i) => {
      const s = Math.abs(signedArea(ring as Vec2[]));
      a += i === 0 ? s : -s;
    });
  }
  return a;
}

/** Convex polygon (open ring) -> MultiPolygon (closed ring). */
export function convexToMP(pts: Vec2[]): MultiPolygon {
  const ring: Pair[] = pts.map((p) => [p[0], p[1]]);
  ring.push([pts[0][0], pts[0][1]]);
  return [[ring]];
}

/** Clip a polygon by a convex CCW polygon (Sutherland–Hodgman). */
export function clipConvex(subject: Vec2[], clip: Vec2[]): Vec2[] {
  let out = subject;
  for (let i = 0; i < clip.length && out.length > 0; i++) {
    const a = clip[i];
    const b = clip[(i + 1) % clip.length];
    const side = (p: Vec2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j];
      const q = input[(j + 1) % input.length];
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
  }
  return out;
}

export function centroid(pts: Vec2[]): Vec2 {
  let cx = 0;
  let cy = 0;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    const f = x0 * y1 - x1 * y0;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
    a += f;
  }
  if (Math.abs(a) < 1e-9) {
    const n = pts.length;
    return [pts.reduce((s, p) => s + p[0], 0) / n, pts.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

export interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

export function mpSegments(mp: MultiPolygon): Segment[] {
  const segs: Segment[] = [];
  for (const poly of mp) {
    for (const ring of poly) {
      for (let i = 0; i + 1 < ring.length; i++) {
        const [ax, ay] = ring[i];
        const [bx, by] = ring[i + 1];
        if (ax !== bx || ay !== by) segs.push({ ax, ay, bx, by });
      }
    }
  }
  return segs;
}

export function closestOnSegment(px: number, py: number, s: Segment): Vec2 {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - s.ax) * dx + (py - s.ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return [s.ax + dx * t, s.ay + dy * t];
}

export function pointInMP(px: number, py: number, mp: MultiPolygon): boolean {
  for (const poly of mp) {
    let inside = false;
    for (const ring of poly) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    if (inside) return true;
  }
  return false;
}

/** Does a circle touch the multipolygon (center inside, or any edge within `r`)? */
export function circleTouchesMP(cx: number, cy: number, r: number, mp: MultiPolygon): boolean {
  if (mp.length === 0) return false;
  if (pointInMP(cx, cy, mp)) return true;
  for (const s of mpSegments(mp)) {
    const [qx, qy] = closestOnSegment(cx, cy, s);
    if ((qx - cx) ** 2 + (qy - cy) ** 2 < r * r) return true;
  }
  return false;
}

export function circlePolygon(cx: number, cy: number, r: number, n = 24): MultiPolygon {
  const pts: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return convexToMP(pts);
}
