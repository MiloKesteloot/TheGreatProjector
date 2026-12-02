import './style.css';
import { ROOMS } from './levels';
import { project, type Pose, type Projection } from './projection';
import { Character, checkStart, CHAR_R, type StartCheck } from './physics2d';
import { circleTouchesMP } from './geom2d';
import { drawScene, type CharDraw } from './render2d';
import { Scene3D, movePlayer } from './scene3d';
import type { World } from './world';

// ---------- DOM ----------
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas3d = $<HTMLCanvasElement>('view3d');
const canvas2d = $<HTMLCanvasElement>('view2d');
const frameEl = $('frame');
const titleEl = $('title');
const hintEl = $('hint');
const fadeEl = $('fade');
const ctx2d = canvas2d.getContext('2d')!;

const scene = new Scene3D(canvas3d);
const previewCtx = scene.previewCanvas.getContext('2d')!;

// ---------- State ----------
type Mode = '2d' | 'to3d' | '3d' | 'to2d' | 'won' | 'dead' | 'fade' | 'end';
let mode: Mode = '2d';
let roomIdx = 0;
let levelIdx = 0;
let world: World;
let pose: Pose = { x: 0, z: 0, yaw: 0, pitch: 0 };
let proj: Projection | null = null; // the projection being played in 2D
let start = { x: 0, y: 0 }; // validated (pushed-out) start
const char = new Character();
let facing = 1;
let unfocusUnlocked = false;
let modeT = 0; // time spent in the current mode
let time = 0;
let flashT = 0; // device/character red flash timer
let pushFrom = { x: 0, y: 0 };
let level2Timer = 0;
let deaths = 0;
let shown3dHelp = false;

let preview: { proj: Projection; check: StartCheck } | null = null;
let previewPoseKey = '';

const level = () => ROOMS[roomIdx].levels[levelIdx];

// ---------- Input ----------
const keys = new Set<string>();
const pressed = new Set<string>();
window.addEventListener('keydown', (e) => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (!keys.has(e.code)) pressed.add(e.code);
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

// The mouse stays locked across 2D/3D switches (only Esc releases it). A click anywhere re-locks it
// once the 3D side has been revealed. Mouse movement is ignored while in 2D.
window.addEventListener('click', () => {
  if (unfocusUnlocked && document.pointerLockElement !== canvas3d) canvas3d.requestPointerLock();
});
document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas3d || mode !== '3d') return;
  pose.yaw -= e.movementX * 0.0022;
  pose.pitch = Math.max(-1.45, Math.min(1.45, pose.pitch - e.movementY * 0.0022));
});

// ---------- Layout ----------
let W = window.innerWidth;
let H = window.innerHeight;
function letterbox() {
  const s = Math.min(W / 4, H / 3);
  return { left: (W - 4 * s) / 2, top: (H - 3 * s) / 2, width: 4 * s, height: 3 * s };
}
type Rect = ReturnType<typeof letterbox>;
function placeCanvas2d(r: Rect) {
  Object.assign(canvas2d.style, {
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
  });
}
function onResize() {
  W = window.innerWidth;
  H = window.innerHeight;
  scene.resize(W, H);
  const lb = letterbox();
  const dpr = Math.min(window.devicePixelRatio, 2);
  canvas2d.width = Math.round(lb.width * dpr);
  canvas2d.height = Math.round(lb.height * dpr);
  if (mode === '2d' || mode === 'won' || mode === 'dead') placeCanvas2d(lb);
  const f = scene.captureFrame(W, H);
  Object.assign(frameEl.style, { left: `${f.left}px`, top: `${f.top}px`, width: `${f.width}px`, height: `${f.height}px` });
}
window.addEventListener('resize', onResize);

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerpRect = (a: Rect, b: Rect, t: number): Rect => ({
  left: lerp(a.left, b.left, t),
  top: lerp(a.top, b.top, t),
  width: lerp(a.width, b.width, t),
  height: lerp(a.height, b.height, t),
});

// ---------- UI text ----------
let hintTimeout = 0;
function showHint(text: string, seconds = 0) {
  hintEl.textContent = text;
  hintEl.classList.toggle('show', !!text);
  clearTimeout(hintTimeout);
  if (seconds > 0) hintTimeout = window.setTimeout(() => hintEl.classList.remove('show'), seconds * 1000);
}
let titleTimeout = 0;
function showTitle(text: string, seconds = 1.6) {
  titleEl.textContent = text;
  titleEl.classList.add('show');
  clearTimeout(titleTimeout);
  titleTimeout = window.setTimeout(() => titleEl.classList.remove('show'), seconds * 1000);
}

// ---------- Flow ----------
function loadRoom(i: number) {
  roomIdx = i;
  world = ROOMS[i].build();
  scene.setWorld(world);
  pose = { ...ROOMS[i].entry };
}

function setMode(m: Mode) {
  mode = m;
  modeT = 0;
  document.body.dataset.mode = m;
}

/** Start a level while in 2D, keeping the current view. */
function enterLevel(i: number) {
  levelIdx = i;
  scene.setLevel(i);
  level2Timer = 0;
  deaths = 0;
  if (roomIdx === 0 && i === 1) unfocusUnlocked = true;
  showTitle(level().name);
  showHint(level().hint ?? '', level().hint ? 6 : 0);
  const p = project(world, pose, levelIdx, level().device);
  const chk = checkStart(level().start[0], level().start[1], p);
  if (chk.ok) {
    proj = p;
    start = { x: chk.x, y: chk.y };
    char.setSolid(p.solid);
    char.reset(start.x, start.y);
    setMode('2d');
    placeCanvas2d(letterbox());
  } else {
    // The new start doesn't fit this view: pull out so the player can fix it.
    proj = p;
    start = { x: level().start[0], y: level().start[1] };
    char.reset(start.x, start.y);
    beginUnfocus();
    flashT = 1.2;
    showHint(`${chk.reason} Find another view.`, 4);
  }
}

function beginUnfocus() {
  previewPoseKey = '';
  showHint('');
  setMode('to3d');
  canvas2d.style.display = 'block';
}

function tryFocus() {
  updatePreview(true);
  const chk = preview!.check;
  if (!chk.ok) {
    flashT = 1.2;
    showHint(chk.reason, 3);
    return;
  }
  proj = preview!.proj;
  pushFrom = { x: level().start[0], y: level().start[1] };
  start = { x: chk.x, y: chk.y };
  char.setSolid(proj.solid);
  char.reset(start.x, start.y);
  showHint('');
  setMode('to2d');
  canvas2d.style.display = 'block';
}

function win() {
  setMode('won');
}

function advance() {
  const room = ROOMS[roomIdx];
  if (levelIdx + 1 < room.levels.length) {
    enterLevel(levelIdx + 1);
  } else if (roomIdx + 1 < ROOMS.length) {
    setMode('fade');
  } else {
    setMode('end');
    showTitle('That’s all for now — thanks for playing.', 1e6);
  }
}

function die() {
  deaths++;
  setMode('dead');
}

// ---------- Preview (device screen in 3D) ----------
function updatePreview(force = false) {
  const key = `${pose.x.toFixed(4)},${pose.z.toFixed(4)},${pose.yaw.toFixed(4)},${pose.pitch.toFixed(4)},${roomIdx},${levelIdx}`;
  if (!force && key === previewPoseKey && preview) return;
  previewPoseKey = key;
  const p = project(world, pose, levelIdx, level().device);
  const [sx, sy] = level().start;
  preview = { proj: p, check: checkStart(sx, sy, p) };
}

function drawPreview() {
  if (!preview) return;
  const chk = preview.check;
  const ch: CharDraw = chk.ok
    ? { x: chk.x, y: chk.y, facing: 1 }
    : { x: level().start[0], y: level().start[1], facing: 1, flash: true };
  drawScene(previewCtx, preview.proj, ch, { time: chk.ok ? time : flashT > 0 ? time : 0 });
  scene.previewTexture.needsUpdate = true;
}

// ---------- Main loop ----------
let last = performance.now();
function frame(now: number) {
  const dt = Math.min(1 / 30, (now - last) / 1000);
  last = now;
  time += dt;
  modeT += dt;
  flashT = Math.max(0, flashT - dt);
  update(dt);
  pressed.clear();
  requestAnimationFrame(frame);
}

function update(dt: number) {
  const space = pressed.has('Space');
  frameEl.classList.toggle('flash', flashT > 0 && Math.floor(flashT * 8) % 2 === 0);
  scene.setDeviceFlash(flashT > 0 && Math.floor(flashT * 8) % 2 === 0);

  switch (mode) {
    case '2d': {
      if (space && unfocusUnlocked) {
        beginUnfocus();
        break;
      }
      const input = {
        left: keys.has('ArrowLeft') || keys.has('KeyA'),
        right: keys.has('ArrowRight') || keys.has('KeyD'),
        jump: keys.has('ArrowUp') || keys.has('KeyW') || keys.has('KeyZ'),
        jumpPressed: pressed.has('ArrowUp') || pressed.has('KeyW') || pressed.has('KeyZ'),
      };
      if (input.left !== input.right) facing = input.right ? 1 : -1;
      char.update(dt, input);
      if (proj) {
        if (circleTouchesMP(char.x, char.y, CHAR_R, proj.goal)) win();
        else if (circleTouchesMP(char.x, char.y, CHAR_R * 0.85, proj.hazard) || char.y < -CHAR_R * 2) die();
      }
      if (roomIdx === 0 && levelIdx === 1) {
        level2Timer += dt;
        if ((level2Timer > 5 || deaths > 0) && !hintEl.classList.contains('show')) showHint('Press SPACE to unfocus');
      }
      draw2d({ x: char.x, y: char.y, facing });
      break;
    }
    case 'won': {
      draw2d({ x: char.x, y: char.y, facing, alpha: 1 - Math.min(1, modeT / 0.5) });
      if (modeT > 0.7) advance();
      break;
    }
    case 'dead': {
      draw2d({ x: char.x, y: char.y, facing, flash: true }, true);
      if (modeT > 0.45) {
        char.reset(start.x, start.y);
        setMode('2d');
      }
      break;
    }
    case 'to3d': {
      const t = ease(Math.min(1, modeT / 0.8));
      updatePreview();
      drawPreview();
      scene.render(pose, true);
      canvas3d.style.opacity = '1';
      const dev = scene.deviceScreenRect(W, H);
      placeCanvas2d(lerpRect(letterbox(), dev, t));
      canvas2d.style.opacity = String(1 - Math.max(0, (modeT - 0.6) / 0.2));
      draw2d(null);
      if (modeT >= 0.8) {
        canvas2d.style.display = 'none';
        setMode('3d');
        if (!shown3dHelp && flashT === 0) {
          shown3dHelp = true;
          showHint('WASD to walk · click, then mouse to look · SPACE to focus', 8);
        }
      }
      break;
    }
    case '3d': {
      const speed = 2.6 * dt;
      const fwd = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
      const str = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
      if (fwd || str) {
        const len = Math.hypot(fwd, str);
        const sy = Math.sin(pose.yaw);
        const cy = Math.cos(pose.yaw);
        const dx = ((-sy * fwd + cy * str) / len) * speed;
        const dz = ((-cy * fwd - sy * str) / len) * speed;
        movePlayer(world, pose, dx, dz);
      }
      updatePreview();
      drawPreview();
      scene.render(pose, true);
      document.body.classList.toggle('unlocked', document.pointerLockElement !== canvas3d);
      if (space) tryFocus();
      break;
    }
    case 'to2d': {
      const t = ease(Math.min(1, modeT / 0.8));
      scene.render(pose, true);
      const dev = scene.deviceScreenRect(W, H);
      placeCanvas2d(lerpRect(dev, letterbox(), t));
      canvas2d.style.opacity = '1';
      canvas3d.style.opacity = String(1 - Math.max(0, (modeT - 0.5) / 0.3));
      draw2d({ x: lerp(pushFrom.x, start.x, t), y: lerp(pushFrom.y, start.y, t), facing: 1 });
      if (modeT >= 0.8) {
        canvas3d.style.opacity = '0';
        char.reset(start.x, start.y);
        setMode('2d');
      }
      break;
    }
    case 'fade': {
      fadeEl.style.opacity = String(Math.min(1, modeT / 0.5));
      if (modeT > 0.6) {
        loadRoom(roomIdx + 1);
        fadeEl.style.opacity = '0';
        canvas3d.style.opacity = '0';
        showTitle(ROOMS[roomIdx].name, 1.4);
        enterLevel(0);
      }
      break;
    }
    case 'end':
      draw2d(null);
      break;
  }
}

function draw2d(ch: CharDraw | null, flash = false) {
  drawScene(ctx2d, proj, ch ? { ...ch, flash: flash || ch.flash } : null, { time });
}

/** Debug: jump straight to a level (keys 9 / 0). Keeps the view within a room. */
function jumpToLevel(room: number, lvl: number) {
  if (room !== roomIdx) loadRoom(room);
  unfocusUnlocked = true;
  canvas3d.style.opacity = '0';
  canvas2d.style.display = 'block';
  canvas2d.style.opacity = '1';
  fadeEl.style.opacity = '0';
  titleEl.classList.remove('show');
  enterLevel(lvl);
}
function stepLevel(dir: 1 | -1) {
  let r = roomIdx;
  let l = levelIdx + dir;
  if (l >= ROOMS[r].levels.length) { r = (r + 1) % ROOMS.length; l = 0; }
  if (l < 0) { r = (r - 1 + ROOMS.length) % ROOMS.length; l = ROOMS[r].levels.length - 1; }
  jumpToLevel(r, l);
}
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.code === 'Digit9') stepLevel(1);
  if (e.code === 'Digit0') stepLevel(-1);
});

// ---------- Version label (hidden on the first real input) ----------
const versionEl = $('version');
versionEl.textContent = `v${__APP_VERSION__}${import.meta.env.DEV ? '-dev' : ''}`;
const hideVersion = () => {
  versionEl.classList.add('gone');
  for (const t of ['keydown', 'pointerdown', 'wheel', 'touchstart']) window.removeEventListener(t, hideVersion);
};
for (const t of ['keydown', 'pointerdown', 'wheel', 'touchstart']) window.addEventListener(t, hideVersion);

// ---------- Boot ----------
// ?room=N&level=M picks the level, ?pose=x,z,yawDeg,pitchDeg the view, ?3d starts unfocused,
// ?draft plays the level editor's unsaved draft.
const params = new URLSearchParams(location.search);
const startRoom = Math.max(0, Math.min(ROOMS.length - 1, Number(params.get('room') ?? 1) - 1));
loadRoom(startRoom);
const startLevel = Math.max(0, Math.min(ROOMS[startRoom].levels.length - 1, Number(params.get('level') ?? 1) - 1));
if (startRoom > 0 || startLevel > 0 || params.has('draft')) unfocusUnlocked = true;
const poseParam = params.get('pose')?.split(',').map(Number);
if (poseParam && poseParam.length === 4 && poseParam.every(Number.isFinite)) {
  pose = { x: poseParam[0], z: poseParam[1], yaw: (poseParam[2] * Math.PI) / 180, pitch: (poseParam[3] * Math.PI) / 180 };
}
onResize();
canvas3d.style.opacity = '0';
enterLevel(startLevel);
if (params.has('3d') && mode === '2d') {
  setMode('3d');
  canvas2d.style.display = 'none';
  canvas3d.style.opacity = '1';
}
requestAnimationFrame(frame);
