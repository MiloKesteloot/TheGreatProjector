// Converting room objects to/from an editable axis-aligned box (centre + size), with
// per-type constraints (paint sticks to its wall, glass is flat, no-walk zones lie on the floor).
import type { ObjData, RoomData } from '../data';
import { NOWALK_HEIGHT } from '../data';
import type { Pose } from '../projection';
import type { Wall } from '../world';

export type V3 = [number, number, number];
export interface Bounds {
  center: V3;
  size: V3;
}

const THIN = 0.02;
const EYE = 1.6;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const mid = (a: number, b: number) => (a + b) / 2;
const span = (a: number, b: number) => Math.abs(b - a);

export function wallAxis(wall: Wall): 'x' | 'z' {
  return wall === 'north' || wall === 'south' ? 'z' : 'x';
}

function wallCoord(wall: Wall, room: RoomData): number {
  const [w, d] = room.size;
  return { north: -d / 2, south: d / 2, west: -w / 2, east: w / 2 }[wall];
}

export function objBounds(o: ObjData, room: RoomData): Bounds {
  switch (o.type) {
    case 'box':
      return { center: [o.x + o.sx / 2, o.y + o.sy / 2, o.z + o.sz / 2], size: [o.sx, o.sy, o.sz] };
    case 'nowalk':
      return {
        center: [mid(o.x0, o.x1), NOWALK_HEIGHT / 2, mid(o.z0, o.z1)],
        size: [span(o.x0, o.x1), NOWALK_HEIGHT, span(o.z0, o.z1)],
      };
    case 'glass': {
      const a = mid(o.a0, o.a1), sa = span(o.a0, o.a1), y = mid(o.y0, o.y1), sy = span(o.y0, o.y1);
      return o.facing === 'z'
        ? { center: [a, y, o.at], size: [sa, sy, THIN] }
        : { center: [o.at, y, a], size: [THIN, sy, sa] };
    }
    case 'paint': {
      const a = mid(o.a0, o.a1), sa = span(o.a0, o.a1), y = mid(o.y0, o.y1), sy = span(o.y0, o.y1);
      const n = wallCoord(o.wall, room);
      return wallAxis(o.wall) === 'z'
        ? { center: [a, y, n], size: [sa, sy, THIN] }
        : { center: [n, y, a], size: [THIN, sy, sa] };
    }
  }
}

/** Which axes may be moved / resized for this object. */
export function freeAxes(o: ObjData): { move: [boolean, boolean, boolean]; size: [boolean, boolean, boolean] } {
  switch (o.type) {
    case 'box':
      return { move: [true, true, true], size: [true, true, true] };
    case 'nowalk':
      return { move: [true, false, true], size: [true, false, true] };
    case 'glass':
      return o.facing === 'z'
        ? { move: [true, true, true], size: [true, true, false] }
        : { move: [true, true, true], size: [false, true, true] };
    case 'paint':
      return wallAxis(o.wall) === 'z'
        ? { move: [true, true, false], size: [true, true, false] }
        : { move: [false, true, true], size: [false, true, true] };
  }
}

/** Write a (possibly constrained) centre/size back into the object. */
export function applyBounds(o: ObjData, b: Bounds) {
  const [cx, cy, cz] = b.center;
  const [sx, sy, sz] = b.size.map((v) => Math.max(0.02, Math.abs(v))) as V3;
  switch (o.type) {
    case 'box':
      o.x = r3(cx - sx / 2); o.y = r3(cy - sy / 2); o.z = r3(cz - sz / 2);
      o.sx = r3(sx); o.sy = r3(sy); o.sz = r3(sz);
      break;
    case 'nowalk':
      o.x0 = r3(cx - sx / 2); o.x1 = r3(cx + sx / 2);
      o.z0 = r3(cz - sz / 2); o.z1 = r3(cz + sz / 2);
      break;
    case 'glass':
      o.y0 = r3(cy - sy / 2); o.y1 = r3(cy + sy / 2);
      if (o.facing === 'z') { o.at = r3(cz); o.a0 = r3(cx - sx / 2); o.a1 = r3(cx + sx / 2); }
      else { o.at = r3(cx); o.a0 = r3(cz - sz / 2); o.a1 = r3(cz + sz / 2); }
      break;
    case 'paint':
      o.y0 = r3(cy - sy / 2); o.y1 = r3(cy + sy / 2);
      if (wallAxis(o.wall) === 'z') { o.a0 = r3(cx - sx / 2); o.a1 = r3(cx + sx / 2); }
      else { o.a0 = r3(cz - sz / 2); o.a1 = r3(cz + sz / 2); }
      break;
  }
}

/** The wall the pose is looking at, and where along it. */
function facedWall(room: RoomData, pose: Pose): { wall: Wall; a: number; t: number } {
  const [w, d] = room.size;
  const fx = -Math.sin(pose.yaw);
  const fz = -Math.cos(pose.yaw);
  const hits: { wall: Wall; t: number; a: number }[] = [];
  if (fz < -1e-6) { const t = (-d / 2 - pose.z) / fz; hits.push({ wall: 'north', t, a: pose.x + fx * t }); }
  if (fz > 1e-6) { const t = (d / 2 - pose.z) / fz; hits.push({ wall: 'south', t, a: pose.x + fx * t }); }
  if (fx < -1e-6) { const t = (-w / 2 - pose.x) / fx; hits.push({ wall: 'west', t, a: pose.z + fz * t }); }
  if (fx > 1e-6) { const t = (w / 2 - pose.x) / fx; hits.push({ wall: 'east', t, a: pose.z + fz * t }); }
  hits.sort((p, q) => p.t - q.t);
  return hits[0] ?? { wall: 'north', a: 0, t: 2 };
}

/** New objects appear where you're looking: on the floor spot or wall point at the view centre. */
export function newObject(type: ObjData['type'], room: RoomData, pose: Pose): ObjData {
  const fx = -Math.sin(pose.yaw);
  const fz = -Math.cos(pose.yaw);
  const [w, d, h] = room.size;
  // Distance along the floor to where the centre of the view meets the floor (or 2 m ahead).
  let dist = pose.pitch < -0.1 ? EYE / Math.tan(-pose.pitch) : 2;
  const wallT = facedWall(room, pose).t;
  dist = Math.min(Math.max(dist, 0.8), Math.max(0.8, wallT - 0.5), 6);
  const px = r3(Math.max(-w / 2 + 0.4, Math.min(w / 2 - 0.4, pose.x + fx * dist)));
  const pz = r3(Math.max(-d / 2 + 0.4, Math.min(d / 2 - 0.4, pose.z + fz * dist)));
  switch (type) {
    case 'box':
      return { type: 'box', x: r3(px - 0.25), y: 0, z: r3(pz - 0.25), sx: 0.5, sy: 0.5, sz: 0.5, color: 'black' };
    case 'nowalk':
      return { type: 'nowalk', x0: r3(px - 0.5), z0: r3(pz - 0.5), x1: r3(px + 0.5), z1: r3(pz + 0.5) };
    case 'glass':
      return Math.abs(fz) >= Math.abs(fx)
        ? { type: 'glass', facing: 'z', at: pz, a0: r3(px - 0.4), a1: r3(px + 0.4), y0: 1, y1: 1.8, color: 'red' }
        : { type: 'glass', facing: 'x', at: px, a0: r3(pz - 0.4), a1: r3(pz + 0.4), y0: 1, y1: 1.8, color: 'red' };
    case 'paint': {
      const { wall, a, t } = facedWall(room, pose);
      const y = Math.max(0.1, Math.min(h - 0.1, EYE + t * Math.tan(pose.pitch)));
      return { type: 'paint', wall, a0: r3(a - 0.3), a1: r3(a + 0.3), y0: r3(y - 0.05), y1: r3(y + 0.05), color: 'black' };
    }
  }
}

export function describe(o: ObjData): string {
  switch (o.type) {
    case 'box': return `box · ${o.color}`;
    case 'paint': return `paint · ${o.wall} · ${o.color}`;
    case 'glass': return `glass · ${o.color}`;
    case 'nowalk': return 'no-walk zone';
  }
}
