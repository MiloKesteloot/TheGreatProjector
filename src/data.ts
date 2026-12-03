// Level data format (stored in src/levels.json) and conversion into playable rooms.
import { WorldBuilder, type World, type Paint, type GlassColor, type Wall } from './world';
import type { DeviceLayer, Pose } from './projection';
import { rect, union, type MultiPolygon } from './geom2d';

/** Screen-space rectangle on the device: [x0, y0, x1, y1] in the 400x300 screen, y up. */
export type Rect = [number, number, number, number];

export interface BoxObj {
  type: 'box';
  x: number; y: number; z: number; // min corner
  sx: number; sy: number; sz: number;
  color: Paint;
  level?: number;
}
export interface PaintObj {
  type: 'paint';
  wall: Wall;
  a0: number; a1: number; // along the wall (x for north/south, z for east/west)
  y0: number; y1: number;
  color: Paint;
  layer?: number; // higher layers sit in front of lower ones
  level?: number;
}
export interface GlassObj {
  type: 'glass';
  facing: 'x' | 'z'; // pane lies in a constant-x or constant-z plane
  at: number;
  a0: number; a1: number;
  y0: number; y1: number;
  color: GlassColor;
  level?: number;
}
export interface NoWalkObj {
  type: 'nowalk';
  x0: number; z0: number; x1: number; z1: number;
}
export type ObjData = BoxObj | PaintObj | GlassObj | NoWalkObj;

export interface DeviceData {
  solid: Rect[];
  hazard: Rect[];
  goal: Rect[];
  /** Invisible zones: the level's hint appears when the character touches one. */
  hint?: Rect[];
}
export interface LevelDef {
  name: string;
  start: [number, number];
  hint?: string;
  device: DeviceData;
}
export interface PoseDeg {
  x: number; z: number;
  yaw: number; pitch: number; // degrees
}
export interface RoomData {
  name: string;
  size: [number, number, number]; // width (x), depth (z), height
  entry: PoseDeg;
  objects: ObjData[];
  levels: LevelDef[];
}
export interface GameData {
  version: 1;
  rooms: RoomData[];
}

export const NOWALK_HEIGHT = 0.06;

export interface Level {
  name: string;
  start: [number, number];
  device: DeviceLayer;
  hint?: string;
  /** Where the hint is triggered; null = show it as soon as the level starts. */
  hintZone: MultiPolygon | null;
}
export interface Room {
  name: string;
  build: () => World;
  entry: Pose;
  levels: Level[];
}

const deg = (d: number) => (d * Math.PI) / 180;
export const poseFromDeg = (p: PoseDeg): Pose => ({ x: p.x, z: p.z, yaw: deg(p.yaw), pitch: deg(p.pitch) });

/** Build the 3D world for a room. Every surface is tagged with the index of its source object. */
export function buildWorld(room: RoomData): World {
  const [w, d, h] = room.size;
  const b = new WorldBuilder().room(w, d, h);
  room.objects.forEach((o, i) => {
    b.src = i;
    switch (o.type) {
      case 'box':
        b.box(o.x, o.y, o.z, o.sx, o.sy, o.sz, o.color, { level: o.level });
        break;
      case 'paint':
        b.paint(o.wall, o.a0, o.a1, o.y0, o.y1, o.color, { level: o.level, layer: o.layer });
        break;
      case 'glass':
        b.glass(o.facing, o.at, o.a0, o.a1, o.y0, o.y1, o.color, { level: o.level });
        break;
      case 'nowalk': {
        const x = Math.min(o.x0, o.x1);
        const z = Math.min(o.z0, o.z1);
        b.box(x, 0, z, Math.abs(o.x1 - o.x0), NOWALK_HEIGHT, Math.abs(o.z1 - o.z0), 'white', { nowalk: true });
        break;
      }
    }
  });
  return b.build();
}

const rectsToMP = (rs: Rect[]): MultiPolygon =>
  union(...rs.map(([x0, y0, x1, y1]) => rect(Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1))));

export function deviceLayer(dev: DeviceData): DeviceLayer {
  return { solid: rectsToMP(dev.solid), hazard: rectsToMP(dev.hazard), goal: rectsToMP(dev.goal) };
}

export function levelFromData(l: LevelDef): Level {
  const zones = l.device.hint ?? [];
  return {
    name: l.name,
    start: l.start,
    hint: l.hint,
    device: deviceLayer(l.device),
    hintZone: zones.length ? rectsToMP(zones) : null,
  };
}

export function roomsFromData(data: GameData): Room[] {
  return data.rooms.map((r) => ({
    name: r.name,
    build: () => buildWorld(r),
    entry: poseFromDeg(r.entry),
    levels: r.levels.map(levelFromData),
  }));
}

/** JSON with small objects/arrays kept on one line, for readable diffs. */
export function formatData(value: unknown, indent = ''): string {
  const flat = JSON.stringify(value);
  if (flat === undefined) return 'null';
  if (typeof value !== 'object' || value === null || flat.length + indent.length <= 120) return flat;
  const inner = indent + '  ';
  if (Array.isArray(value)) {
    return `[\n${value.map((v) => inner + formatData(v, inner)).join(',\n')}\n${indent}]`;
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return `{\n${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${formatData(v, inner)}`).join(',\n')}\n${indent}}`;
}

export const DRAFT_KEY = 'great-projector-draft';
