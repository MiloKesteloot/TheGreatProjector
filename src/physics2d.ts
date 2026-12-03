// 2D platformer physics against arbitrary polygons (screen units, y up).
// The character is a circle, which handles slopes and corners from perspective naturally.
import {
  SCREEN_W,
  SCREEN_H,
  type MultiPolygon,
  type Segment,
  mpSegments,
  closestOnSegment,
  circleTouchesMP,
  circlePolygon,
  intersection,
  mpArea,
  pointInMP,
} from './geom2d';

/**
 * Size of the 2D world relative to the screen. Every length, speed and acceleration below scales
 * with it, so the character feels the same, just smaller (0.5 = half size, half as high a jump).
 */
const SCALE = 0.5;
export const CHAR_R = 8 * SCALE;
const GRAVITY = 900 * SCALE;
const JUMP_V = 340 * SCALE; // jump height = JUMP_V² / (2·GRAVITY) = 64·SCALE
const MAX_FALL = 520 * SCALE;
const RUN = 140 * SCALE;
const ACCEL_GROUND = 1800 * SCALE;
const ACCEL_AIR = 1000 * SCALE;
const GROUND_NY = 0.6; // contact normals steeper than this count as ground
const COYOTE = 0.08;
const JUMP_BUFFER = 0.12;

export interface Input {
  left: boolean;
  right: boolean;
  jump: boolean; // held
  jumpPressed: boolean; // edge
}

export class Character {
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  grounded = false;
  groundN: [number, number] = [0, 1];
  private coyote = 0;
  private buffer = 0;
  private segs: Segment[] = [];

  setSolid(solid: MultiPolygon) {
    this.segs = mpSegments(solid);
    // Screen sides are walls.
    this.segs.push({ ax: 0, ay: -1000, bx: 0, by: SCREEN_H + 1000 });
    this.segs.push({ ax: SCREEN_W, ay: -1000, bx: SCREEN_W, by: SCREEN_H + 1000 });
  }

  reset(x: number, y: number) {
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.grounded = false;
    this.coyote = 0;
    this.buffer = 0;
  }

  update(dt: number, input: Input) {
    if (input.jumpPressed) this.buffer = JUMP_BUFFER;
    const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const accel = this.grounded ? ACCEL_GROUND : ACCEL_AIR;
    const target = dir * RUN;
    const dv = target - this.vx;
    this.vx += Math.sign(dv) * Math.min(Math.abs(dv), accel * dt);

    if (this.grounded) this.coyote = COYOTE;
    if (this.buffer > 0 && this.coyote > 0) {
      this.vy = JUMP_V;
      this.buffer = 0;
      this.coyote = 0;
      this.grounded = false;
    }
    if (!input.jump && this.vy > 0) this.vy -= GRAVITY * 1.2 * dt; // short hop when released
    this.coyote -= dt;
    this.buffer -= dt;

    const steps = 4;
    const h = dt / steps;
    let grounded = false;
    for (let s = 0; s < steps; s++) {
      if (this.grounded && this.groundN[1] > GROUND_NY && dir === 0 && this.vy <= 0) {
        // Standing still on walkable ground: don't slide down slopes.
        this.vx *= 0.5;
      }
      this.vy = Math.max(this.vy - GRAVITY * h, -MAX_FALL);
      this.x += this.vx * h;
      this.y += this.vy * h;
      if (this.resolve(true)) grounded = true;
    }
    this.grounded = grounded;
  }

  /** Push the circle out of all segments. Returns true if standing on ground. */
  resolve(affectVelocity: boolean): boolean {
    let ground = false;
    for (let iter = 0; iter < 4; iter++) {
      let moved = false;
      for (const s of this.segs) {
        const [qx, qy] = closestOnSegment(this.x, this.y, s);
        const dx = this.x - qx;
        const dy = this.y - qy;
        const d2 = dx * dx + dy * dy;
        if (d2 >= CHAR_R * CHAR_R || d2 < 1e-12) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const ny = dy / d;
        const push = CHAR_R - d;
        this.x += nx * push;
        this.y += ny * push;
        moved = true;
        if (affectVelocity) {
          const vn = this.vx * nx + this.vy * ny;
          if (vn < 0) {
            this.vx -= vn * nx;
            this.vy -= vn * ny;
          }
        }
        if (ny > GROUND_NY) {
          ground = true;
          this.groundN = [nx, ny];
        }
      }
      if (!moved) break;
    }
    return ground;
  }
}

export type StartCheck =
  | { ok: true; x: number; y: number; win: boolean }
  | { ok: false; reason: string };

export const MAX_START_OVERLAP = 0.1;

/** Apply the focus rules to the character's start position in a projection. */
export function checkStart(
  sx: number,
  sy: number,
  proj: { solid: MultiPolygon; hazard: MultiPolygon; goal: MultiPolygon },
): StartCheck {
  if (circleTouchesMP(sx, sy, CHAR_R * 0.9, proj.hazard)) return { ok: false, reason: 'The start is on a hazard.' };
  if (pointInMP(sx, sy, proj.solid)) return { ok: false, reason: 'The start is inside something solid.' };
  const circle = circlePolygon(sx, sy, CHAR_R);
  const overlap = mpArea(intersection(circle, proj.solid)) / (Math.PI * CHAR_R * CHAR_R);
  if (overlap > MAX_START_OVERLAP) return { ok: false, reason: 'The start overlaps something solid.' };
  const c = new Character();
  c.setSolid(proj.solid);
  c.reset(sx, sy);
  for (let i = 0; i < 8; i++) c.resolve(false);
  if (circleTouchesMP(c.x, c.y, CHAR_R * 0.9, proj.hazard)) return { ok: false, reason: 'The start is on a hazard.' };
  const win = circleTouchesMP(c.x, c.y, CHAR_R, proj.goal);
  return { ok: true, x: c.x, y: c.y, win };
}
