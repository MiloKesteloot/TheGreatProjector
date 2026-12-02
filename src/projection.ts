// Exact geometric projection of the 3D world onto the device screen.
//
// 1. Every surface is transformed into the device camera's view space, clipped to the view
//    frustum and projected onto the 4:3 screen (convex polygons in, convex polygons out).
// 2. Hidden-surface removal: for each projected polygon we find every opaque polygon that
//    overlaps it on screen and is nearer (depth compared at a point inside the overlap; exact
//    for non-intersecting geometry). Visible part = polygon minus those occluders.
// 3. Visible regions are combined by colour into solid / hazard / goal / decoration, with
//    glass tinting everything behind it (paint-primary mixing, see DESIGN.md).
// 4. The level's device layer is laid on top.
import { Vector3 } from 'three';
import type { Surface, World } from './world';
import {
  SCREEN_W,
  SCREEN_H,
  type MultiPolygon,
  type Vec2,
  union,
  intersection,
  difference,
  convexToMP,
  clipConvex,
  signedArea,
  centroid,
} from './geom2d';

export const DEVICE_VFOV = 60; // degrees
export const DEVICE_ASPECT = SCREEN_W / SCREEN_H;
export const EYE_HEIGHT = 1.6;
const NEAR = 0.05;
const TAN_Y = Math.tan(((DEVICE_VFOV / 2) * Math.PI) / 180);
const TAN_X = TAN_Y * DEVICE_ASPECT;

export interface Pose {
  x: number;
  z: number;
  yaw: number; // radians, 0 looks toward -z, positive turns left
  pitch: number; // radians, positive looks up
}

export interface DeviceLayer {
  solid: MultiPolygon;
  hazard: MultiPolygon;
  goal: MultiPolygon;
}

export interface Projection {
  solid: MultiPolygon;
  hazard: MultiPolygon;
  goal: MultiPolygon;
  /** Harmless coloured areas (glass tints), drawn for readability. */
  decor: { color: string; mp: MultiPolygon }[];
}

interface Projected {
  surf: Surface;
  poly: Vec2[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  n: Vector3; // view-space plane normal
  d: number; // view-space plane offset (n · p0)
}

export function cameraBasis(pose: Pose) {
  const cp = Math.cos(pose.pitch);
  const sp = Math.sin(pose.pitch);
  const cy = Math.cos(pose.yaw);
  const sy = Math.sin(pose.yaw);
  const forward = new Vector3(-sy * cp, sp, -cy * cp);
  const right = new Vector3(cy, 0, -sy);
  const up = new Vector3().crossVectors(right, forward);
  return { forward, right, up };
}

type V3 = [number, number, number];

// Frustum planes in view space as functions >= 0 inside.
const PLANES: ((p: V3) => number)[] = [
  (p) => -p[2] - NEAR,
  (p) => -p[2] * TAN_X - p[0],
  (p) => -p[2] * TAN_X + p[0],
  (p) => -p[2] * TAN_Y - p[1],
  (p) => -p[2] * TAN_Y + p[1],
];

function clipFrustum(poly: V3[]): V3[] {
  let out = poly;
  for (const f of PLANES) {
    if (out.length === 0) break;
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const p = input[i];
      const q = input[(i + 1) % input.length];
      const fp = f(p);
      const fq = f(q);
      if (fp >= 0) out.push(p);
      if ((fp >= 0) !== (fq >= 0)) {
        const t = fp / (fp - fq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
      }
    }
  }
  return out;
}

function toScreen(p: V3): Vec2 {
  const z = -p[2];
  return [((p[0] / z / TAN_X + 1) / 2) * SCREEN_W, ((p[1] / z / TAN_Y + 1) / 2) * SCREEN_H];
}

/** Distance along the view ray through screen point `s` to the plane of `p`. */
function depthAt(p: Projected, s: Vec2): number {
  const dx = ((s[0] / SCREEN_W) * 2 - 1) * TAN_X;
  const dy = ((s[1] / SCREEN_H) * 2 - 1) * TAN_Y;
  const denom = p.n.x * dx + p.n.y * dy - p.n.z;
  if (Math.abs(denom) < 1e-9) return Infinity;
  return p.d / denom;
}

function projectSurfaces(world: World, pose: Pose, level: number): Projected[] {
  const eye = new Vector3(pose.x, EYE_HEIGHT, pose.z);
  const { forward, right, up } = cameraBasis(pose);
  const out: Projected[] = [];
  const tmp = new Vector3();
  for (const surf of world.surfaces) {
    if (surf.level !== undefined && surf.level !== level) continue;
    if (!surf.twoSided && tmp.subVectors(eye, surf.pts[0]).dot(surf.normal) <= 1e-6) continue;
    const view: V3[] = surf.pts.map((q) => {
      tmp.subVectors(q, eye);
      return [tmp.dot(right), tmp.dot(up), -tmp.dot(forward)];
    });
    const clipped = clipFrustum(view);
    if (clipped.length < 3) continue;
    let poly = clipped.map(toScreen);
    const area = signedArea(poly);
    if (Math.abs(area) < 1e-4) continue;
    if (area < 0) poly = poly.reverse();
    // View-space plane of the surface.
    const n = new Vector3(surf.normal.dot(right), surf.normal.dot(up), -surf.normal.dot(forward));
    const p0 = view[0];
    const d = n.x * p0[0] + n.y * p0[1] + n.z * p0[2];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of poly) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    out.push({ surf, poly, minX, maxX, minY, maxY, n, d });
  }
  return out;
}

function visibleRegion(t: Projected, opaque: Projected[]): MultiPolygon {
  const occluders: MultiPolygon[] = [];
  for (const o of opaque) {
    if (o === t) continue;
    if (o.maxX <= t.minX || o.minX >= t.maxX || o.maxY <= t.minY || o.minY >= t.maxY) continue;
    const overlap = clipConvex(t.poly, o.poly);
    if (overlap.length < 3 || Math.abs(signedArea(overlap)) < 1e-4) continue;
    const c = centroid(overlap);
    if (depthAt(o, c) < depthAt(t, c) - 1e-6) occluders.push(convexToMP(o.poly));
  }
  return difference(convexToMP(t.poly), ...occluders);
}

export function project(world: World, pose: Pose, level: number, device: DeviceLayer): Projection {
  const projected = projectSurfaces(world, pose, level);
  const opaque = projected.filter((p) => p.surf.paint);
  const byPaint: Record<string, MultiPolygon[]> = { black: [], red: [], purple: [] };
  const byGlass: Record<string, MultiPolygon[]> = { red: [], blue: [], yellow: [] };
  for (const p of projected) {
    const key = p.surf.paint ?? p.surf.glass!;
    const bucket = p.surf.paint ? byPaint[key] : byGlass[key];
    if (!bucket) continue; // white: occludes only
    const vis = visibleRegion(p, opaque);
    if (vis.length) bucket.push(vis);
  }
  const K = union(...byPaint.black);
  const R = union(...byPaint.red, ...byPaint.purple, ...byGlass.red);
  const B = union(...byPaint.purple, ...byGlass.blue);
  const Y = union(...byGlass.yellow);

  const RB = intersection(R, B);
  let solid = union(K, intersection(RB, Y));
  let goal = difference(RB, Y, K);
  let hazard = difference(R, B, Y, K);
  let decor = [
    { color: '#4a7dff', mp: difference(B, R, Y, K) },
    { color: '#ffd84a', mp: difference(Y, R, B, K) },
    { color: '#ff9a3c', mp: difference(intersection(R, Y), B, K) },
    { color: '#45c46a', mp: difference(intersection(B, Y), R, K) },
  ];

  // Device layer sits on top of everything.
  const dev = union(device.solid, device.hazard, device.goal);
  if (dev.length) {
    solid = union(difference(solid, dev), device.solid);
    hazard = union(difference(hazard, dev), device.hazard);
    goal = union(difference(goal, dev), device.goal);
    decor = decor.map((d) => ({ color: d.color, mp: difference(d.mp, dev) }));
  }
  return { solid, hazard, goal, decor: decor.filter((d) => d.mp.length) };
}
