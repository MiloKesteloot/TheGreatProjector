// Rooms and levels.
//
// Screen space is 400 x 300 (4:3), origin bottom-left, y up.
// Useful facts when designing (device vertical FOV 60°, eye height 1.6m, pitch 0):
//   - A wall at distance d shows at scale S = 150 / (d * tan 30°) ≈ 260 / d screen units per metre.
//   - Screen centre (200, 150) is straight ahead; anything at eye height lies on the horizon y=150
//     at every distance — and looking down by φ moves the horizon up by 150·tanφ/tan30°.
import { WorldBuilder, type World } from './world';
import type { DeviceLayer, Pose } from './projection';
import { rect, type MultiPolygon } from './geom2d';
import { union } from './geom2d';

export interface Level {
  name: string;
  start: [number, number];
  device: DeviceLayer;
  hint?: string;
}

export interface Room {
  name: string;
  build: () => World;
  entry: Pose;
  levels: Level[];
}

const R = (x0: number, y0: number, x1: number, y1: number): MultiPolygon => rect(x0, y0, x1, y1);
const U = (...r: MultiPolygon[]) => union(...r);
const none: MultiPolygon = [];

const deg = (d: number) => (d * Math.PI) / 180;

// Room A canonical pose: centre of the room facing the north wall at distance 5.
const A_D = 5;
const A_S = 150 / (A_D * Math.tan(deg(30)));
/** Paint something on room A's north wall so that from the entry pose it covers the given screen rect. */
function aNorth(b: WorldBuilder, sx0: number, sy0: number, sx1: number, sy1: number, paint: 'black' | 'purple', level?: number) {
  const X = (sx: number) => (sx - 200) / A_S;
  const Y = (sy: number) => 1.6 + (sy - 150) / A_S;
  b.paint('north', X(sx0), X(sx1), Y(sy0), Y(sy1), paint, { level, layer: paint === 'purple' ? 2 : 1 });
}

export const ROOMS: Room[] = [
  {
    name: 'Room 1',
    entry: { x: 0, z: 0, yaw: 0, pitch: 0 },
    build() {
      const b = new WorldBuilder().room(10, 10, 4);
      // Level 1: a plain staircase of platforms on the north wall, goal in the world.
      aNorth(b, 20, 90, 150, 102, 'black');
      aNorth(b, 185, 120, 260, 132, 'black');
      aNorth(b, 295, 150, 385, 162, 'black');
      aNorth(b, 345, 162, 375, 192, 'purple', 0);
      // Level 2: a long stripe at eye height around the west wall ("the horizon").
      b.paint('west', -4.8, 4.8, 1.55, 1.65, 'black');
      // Level 3: a tiny flight of floating steps on the east wall, only useful up close.
      for (let i = 0; i < 6; i++) {
        const z0 = -0.8 + 0.28 * i;
        const y = 1.25 + 0.16 * i;
        b.paint('east', z0, z0 + 0.22, y - 0.04, y, 'black');
      }
      return b.build();
    },
    levels: [
      {
        name: '1-1',
        start: [50, 125],
        device: { solid: none, hazard: none, goal: none },
        hint: '← → to move · ↑ to jump · reach the purple',
      },
      {
        name: '1-2',
        start: [35, 245],
        device: {
          solid: U(R(0, 222, 70, 232), R(330, 222, 400, 232)),
          hazard: R(0, 0, 400, 14),
          goal: R(362, 232, 392, 262),
        },
      },
      {
        name: '1-3',
        start: [30, 62],
        device: {
          solid: U(R(0, 40, 60, 50), R(340, 250, 400, 260)),
          hazard: R(60, 0, 400, 14),
          goal: R(365, 260, 395, 290),
        },
      },
    ],
  },
  {
    name: 'Room 2',
    entry: { x: 1.5, z: 3, yaw: 0, pitch: 0 },
    build() {
      const b = new WorldBuilder().room(8, 12, 4);
      // Level 4: an eye-height stripe across the far end, cut by a red strip, with a white pillar
      // in the room that can hide the red strip.
      b.paint('north', -4, 4, 1.55, 1.65, 'black');
      b.paint('west', -6, -1, 1.55, 1.65, 'black');
      b.paint('east', -6, -1, 1.55, 1.65, 'black');
      b.paint('north', -0.15, 0.15, 0, 4, 'red', { layer: 2 });
      b.box(-0.25, 0, -2.25, 0.5, 4, 0.5, 'white');
      // Level 5: black cubes on white pedestals of different heights.
      const peds: [number, number][] = [
        [1.5, 0.6],
        [2.5, 1.05],
        [3.5, 1.5],
      ];
      for (const [z, h] of peds) {
        b.box(2.55, 0, z - 0.25, 0.5, h, 0.5, 'white');
        b.box(2.6, h, z - 0.2, 0.4, 0.4, 0.4, 'black', { collide: false });
      }
      return b.build();
    },
    levels: [
      {
        name: '2-1',
        start: [20, 165],
        device: { solid: none, hazard: none, goal: R(370, 152, 398, 182) },
      },
      {
        name: '2-2',
        start: [25, 72],
        device: {
          solid: U(R(0, 50, 50, 60), R(340, 220, 400, 230)),
          hazard: R(50, 0, 400, 12),
          goal: R(362, 230, 392, 260),
        },
      },
    ],
  },
  {
    name: 'Room 3',
    entry: { x: -1, z: 3, yaw: 0, pitch: 0 },
    build() {
      const b = new WorldBuilder().room(8, 10, 4);
      b.glass('z', -1, 0.1, 0.7, 0.9, 1.8, 'red');
      b.glass('z', -3, -3, -0.5, 0.2, 1.6, 'blue');
      return b.build();
    },
    levels: [
      {
        name: '3-1',
        start: [30, 52],
        device: { solid: R(0, 30, 400, 42), hazard: none, goal: none },
      },
    ],
  },
];
