// The 3D world is described as a list of convex planar polygons ("surfaces").
// The same description drives both the Three.js rendering and the exact 2D projection.
import { Vector3 } from 'three';

export type Paint = 'white' | 'black' | 'red' | 'purple';
export type GlassColor = 'red' | 'blue' | 'yellow';

export interface Surface {
  pts: Vector3[]; // counter-clockwise when seen from the front (normal side)
  normal: Vector3;
  paint?: Paint; // opaque surface
  glass?: GlassColor; // transparent tinting surface
  twoSided: boolean;
  /** If set, the surface only exists while this level (index within the room) is active. */
  level?: number;
  /** Purely cosmetic shade for white surfaces in 3D. */
  shade?: number;
  outline?: boolean;
  /** Index of the room object this surface came from (-1 for the room shell). */
  src: number;
}

export interface Collider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface World {
  surfaces: Surface[];
  colliders: Collider[];
  bounds: Collider;
  height: number;
}

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);

type Axis = 'px' | 'nx' | 'py' | 'ny' | 'pz' | 'nz';
// (u, v) tangent axes for each face normal so that u × v = normal.
const FACE_AXES: Record<Axis, [Vector3, Vector3]> = {
  px: [V(0, 0, -1), V(0, 1, 0)],
  nx: [V(0, 0, 1), V(0, 1, 0)],
  pz: [V(1, 0, 0), V(0, 1, 0)],
  nz: [V(-1, 0, 0), V(0, 1, 0)],
  py: [V(0, 0, 1), V(1, 0, 0)],
  ny: [V(1, 0, 0), V(0, 0, 1)],
};

function quad(center: Vector3, axis: Axis, hu: number, hv: number): { pts: Vector3[]; normal: Vector3 } {
  const [u, v] = FACE_AXES[axis];
  const normal = new Vector3().crossVectors(u, v).normalize();
  const pts = [
    center.clone().addScaledVector(u, -hu).addScaledVector(v, -hv),
    center.clone().addScaledVector(u, hu).addScaledVector(v, -hv),
    center.clone().addScaledVector(u, hu).addScaledVector(v, hv),
    center.clone().addScaledVector(u, -hu).addScaledVector(v, hv),
  ];
  return { pts, normal };
}

export type Wall = 'north' | 'south' | 'east' | 'west';

export class WorldBuilder {
  surfaces: Surface[] = [];
  colliders: Collider[] = [];
  bounds: Collider = { minX: -1, maxX: 1, minZ: -1, maxZ: 1 };
  height = 4;
  /** Source object index stamped onto surfaces added from now on. */
  src = -1;
  private w = 2;
  private d = 2;

  /** Enclosed white room: x in [-w/2, w/2], z in [-d/2, d/2], y in [0, h]. */
  room(w: number, d: number, h: number): this {
    this.w = w;
    this.d = d;
    this.height = h;
    this.bounds = { minX: -w / 2, maxX: w / 2, minZ: -d / 2, maxZ: d / 2 };
    const add = (c: Vector3, axis: Axis, hu: number, hv: number, shade: number) =>
      this.surfaces.push({ ...quad(c, axis, hu, hv), paint: 'white', twoSided: false, shade, outline: true, src: -1 });
    add(V(0, 0, 0), 'py', d / 2, w / 2, 0.86); // floor
    add(V(0, h, 0), 'ny', w / 2, d / 2, 0.97); // ceiling
    add(V(0, h / 2, -d / 2), 'pz', w / 2, h / 2, 0.95); // north wall (faces +z)
    add(V(0, h / 2, d / 2), 'nz', w / 2, h / 2, 0.93); // south wall
    add(V(-w / 2, h / 2, 0), 'px', d / 2, h / 2, 0.91); // west wall (faces +x)
    add(V(w / 2, h / 2, 0), 'nx', d / 2, h / 2, 0.89); // east wall
    return this;
  }

  /** Axis-aligned solid box (all six faces), given min corner and size. */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, paint: Paint, opts: { level?: number; collide?: boolean; nowalk?: boolean } = {}): this {
    const c = V(x + sx / 2, y + sy / 2, z + sz / 2);
    const faces: [Axis, Vector3, number, number][] = [
      ['px', V(sx / 2, 0, 0), sz / 2, sy / 2],
      ['nx', V(-sx / 2, 0, 0), sz / 2, sy / 2],
      ['pz', V(0, 0, sz / 2), sx / 2, sy / 2],
      ['nz', V(0, 0, -sz / 2), sx / 2, sy / 2],
      ['py', V(0, sy / 2, 0), sz / 2, sx / 2],
      ['ny', V(0, -sy / 2, 0), sx / 2, sz / 2],
    ];
    const shades: Record<Axis, number> = { px: 0.9, nx: 0.84, pz: 0.94, nz: 0.8, py: 1, ny: 0.75 };
    for (const [axis, off, hu, hv] of faces) {
      this.surfaces.push({
        ...quad(c.clone().add(off), axis, hu, hv),
        paint,
        twoSided: false,
        level: opts.level,
        shade: opts.nowalk ? (axis === 'py' ? 0.8 : 0.7) : shades[axis],
        outline: paint === 'white',
        src: this.src,
      });
    }
    if (opts.collide !== false) this.colliders.push({ minX: x, maxX: x + sx, minZ: z, maxZ: z + sz });
    return this;
  }

  /**
   * A flat painted rectangle on a wall. `a0..a1` is the horizontal coordinate along the wall
   * (x for north/south walls, z for east/west walls), `y0..y1` the height.
   * `layer` lifts the paint further off the wall so overlapping paint sorts correctly.
   */
  paint(wall: Wall, a0: number, a1: number, y0: number, y1: number, paint: Paint, opts: { level?: number; layer?: number } = {}): this {
    const off = 0.004 * (opts.layer ?? 1);
    const am = (a0 + a1) / 2;
    const ha = Math.abs(a1 - a0) / 2;
    const ym = (y0 + y1) / 2;
    const hy = Math.abs(y1 - y0) / 2;
    const W = this.w / 2;
    const D = this.d / 2;
    const spec: Record<Wall, [Vector3, Axis]> = {
      north: [V(am, ym, -D + off), 'pz'],
      south: [V(am, ym, D - off), 'nz'],
      west: [V(-W + off, ym, am), 'px'],
      east: [V(W - off, ym, am), 'nx'],
    };
    const [c, axis] = spec[wall];
    this.surfaces.push({ ...quad(c, axis, ha, hy), paint, twoSided: false, level: opts.level, src: this.src });
    return this;
  }

  /**
   * A thin hanging glass pane. `facing` 'z' means the pane lies in a constant-z plane
   * spanning x in [a0, a1]; 'x' means constant-x plane spanning z in [a0, a1].
   */
  glass(facing: 'x' | 'z', at: number, a0: number, a1: number, y0: number, y1: number, color: GlassColor, opts: { level?: number } = {}): this {
    const am = (a0 + a1) / 2;
    const ha = Math.abs(a1 - a0) / 2;
    const ym = (y0 + y1) / 2;
    const hy = Math.abs(y1 - y0) / 2;
    const q = facing === 'z' ? quad(V(am, ym, at), 'pz', ha, hy) : quad(V(at, ym, am), 'px', ha, hy);
    this.surfaces.push({ ...q, glass: color, twoSided: true, level: opts.level, src: this.src });
    const t = 0.03;
    this.colliders.push(
      facing === 'z'
        ? { minX: Math.min(a0, a1), maxX: Math.max(a0, a1), minZ: at - t, maxZ: at + t }
        : { minX: at - t, maxX: at + t, minZ: Math.min(a0, a1), maxZ: Math.max(a0, a1) },
    );
    return this;
  }

  build(): World {
    return { surfaces: this.surfaces, colliders: this.colliders, bounds: this.bounds, height: this.height };
  }
}
