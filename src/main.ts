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
const promptEl = $('prompt');
const fadeEl = $('fade');
const menuEl = $('menu');
const ctx2d = canvas2d.getContext('2d')!;

const scene = new Scene3D(canvas3d);
const previewCtx = scene.previewCanvas.getContext('2d')!;

const params = new URLSearchParams(location.search);
/** Debug/testing: don't require pointer lock (headless browsers can't lock). */
const NO_LOCK = params.has('nolock');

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
let unfocusFrom = { x: 0, y: 0 }; // where the character was when you unfocused
let promptShown = false; // the level's hint prompt has been triggered
let shown3dHelp = false;

/** 'title' before the game starts, 'pause' when paused, null while playing. */
let menu: 'title' | 'pause' | null = 'title';
let resumeRequested = false;

let preview: { proj: Projection; check: StartCheck } | null = null;
let previewPoseKey = '';

const level = () => ROOMS[roomIdx].levels[levelIdx];

// Transition timings (seconds)
const UNFOCUS_FADE = 0.2; // room fades in around the raised device
const UNFOCUS_LOWER = 0.75; // device lowers to the hand
const FOCUS_RAISE = 0.75; // device raised to the eyes
const FOCUS_FADE = 0.2; // the crisp 2D view takes over

// ---------- Input ----------
const keys = new Set<string>();
const pressed = new Set<string>();
window.addEventListener('keydown', (e) => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (menu) {
    if (e.code === 'Enter' && menu === 'title') startOrResume();
    return;
  }
  if (e.code === 'Escape') {
    openMenu('pause');
    return;
  }
  if (!keys.has(e.code)) pressed.add(e.code);
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
// Left click switches between 2D and 3D (Enter does too).
window.addEventListener('mousedown', (e) => {
  if (menu || e.button !== 0) return;
  pressed.add('Mouse0');
});
document.addEventListener('mousemove', (e) => {
  if (menu || mode !== '3d' || (!NO_LOCK && document.pointerLockElement !== canvas3d)) return;
  pose.yaw -= e.movementX * 0.0022;
  pose.pitch = Math.max(-1.45, Math.min(1.45, pose.pitch - e.movementY * 0.0022));
});

// ---------- Menus & pointer lock ----------
// The game only runs while the mouse is locked. Losing the lock (Esc, tabbing out, ...) pauses it,
// and Resume re-locks the mouse.
function openMenu(kind: 'title' | 'pause') {
  if (menu === 'title' && kind === 'pause') return;
  menu = kind;
  resumeRequested = false;
  keys.clear();
  pressed.clear();
  document.body.dataset.menu = kind;
  $('menu-play').textContent = kind === 'title' ? (params.has('draft') ? 'Playtest' : 'Play') : 'Resume';
  $('menu-heading').textContent = kind === 'title' ? '' : 'Paused';
  $('menu-restart').hidden = kind === 'title';
  $('menu-controls-3d').hidden = !unfocusUnlocked;
  $('menu-note').textContent = '';
  menuEl.hidden = false;
  if (document.pointerLockElement) document.exitPointerLock();
}

function closeMenu() {
  const wasTitle = menu === 'title';
  menu = null;
  resumeRequested = false;
  delete document.body.dataset.menu;
  menuEl.hidden = true;
  last = performance.now(); // don't count the paused time
  if (wasTitle) introduceLevel();
}

function startOrResume() {
  if (NO_LOCK) {
    closeMenu();
    return;
  }
  resumeRequested = true;
  $('menu-note').textContent = '';
  try {
    const r = canvas3d.requestPointerLock() as unknown as Promise<void> | undefined;
    r?.catch?.(() => {
      resumeRequested = false;
      $('menu-note').textContent = 'The browser needs a moment — click again.';
    });
  } catch {
    resumeRequested = false;
  }
}

document.addEventListener('pointerlockchange', () => {
  if (NO_LOCK) return;
  const locked = document.pointerLockElement === canvas3d;
  if (locked && menu && resumeRequested) closeMenu();
  else if (!locked && !menu) openMenu('pause');
});
document.addEventListener('pointerlockerror', () => {
  resumeRequested = false;
  $('menu-note').textContent = 'Couldn’t capture the mouse — click again.';
});
window.addEventListener('blur', () => {
  keys.clear();
  if (!menu) openMenu('pause');
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && !menu) openMenu('pause');
});

$('menu-play').addEventListener('click', startOrResume);
$('menu-restart').addEventListener('click', () => {
  jumpToLevel(roomIdx, levelIdx, true);
  startOrResume();
});

// ---------- Layout ----------
let W = window.innerWidth;
let H = window.innerHeight;
function letterbox() {
  const s = Math.min(W / 4, H / 3);
  return { left: (W - 4 * s) / 2, top: (H - 3 * s) / 2, width: 4 * s, height: 3 * s };
}
function onResize() {
  W = window.innerWidth;
  H = window.innerHeight;
  scene.resize(W, H);
  const lb = letterbox();
  const dpr = Math.min(window.devicePixelRatio, 2);
  canvas2d.width = Math.round(lb.width * dpr);
  canvas2d.height = Math.round(lb.height * dpr);
  Object.assign(canvas2d.style, { left: `${lb.left}px`, top: `${lb.top}px`, width: `${lb.width}px`, height: `${lb.height}px` });
  const f = scene.captureFrame(W, H);
  Object.assign(frameEl.style, { left: `${f.left}px`, top: `${f.top}px`, width: `${f.width}px`, height: `${f.height}px` });
  if (menu || mode === '2d' || mode === 'won' || mode === 'dead' || mode === 'end') draw2d(mode === '2d' ? { x: char.x, y: char.y, facing } : null);
  if (mode === '3d' && world) scene.render(pose, true); // keep the room visible behind a menu
}
window.addEventListener('resize', onResize);

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const lift = (t: number) => scene.setDeviceLift(t, letterbox().height / H);

// ---------- UI text ----------
let hintTimeout = 0;
function showHint(text: string, seconds = 0) {
  hintEl.textContent = text;
  hintEl.classList.toggle('show', !!text);
  clearTimeout(hintTimeout);
  if (seconds > 0) hintTimeout = window.setTimeout(() => hintEl.classList.remove('show'), seconds * 1000);
}
/** The big centred prompt (level hints such as "Click to unfocus"). */
function showPrompt(text: string) {
  if (text) promptEl.textContent = text;
  promptEl.classList.toggle('show', !!text);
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

function introduceLevel() {
  showTitle(level().name);
}

/** Show the level's hint once the character touches a hint zone (or right away if it has none). */
function checkPrompt() {
  const l = level();
  if (promptShown || !l.hint || menu) return;
  if (!l.hintZone || circleTouchesMP(char.x, char.y, CHAR_R, l.hintZone)) {
    promptShown = true;
    showPrompt(l.hint);
  }
}
function hidePrompt() {
  promptShown = false;
  showPrompt('');
}

/** Start a level while in 2D, keeping the current view. */
function enterLevel(i: number, quiet = false) {
  levelIdx = i;
  scene.setLevel(i);
  hidePrompt();
  if (roomIdx === 0 && i === 1) unfocusUnlocked = true;
  if (!quiet) introduceLevel();
  const p = project(world, pose, levelIdx, level().device);
  const chk = checkStart(level().start[0], level().start[1], p);
  proj = p;
  if (chk.ok) {
    start = { x: chk.x, y: chk.y };
    char.setSolid(p.solid);
    char.reset(start.x, start.y);
    canvas3d.style.opacity = '0';
    setMode('2d');
    draw2d({ x: char.x, y: char.y, facing });
  } else {
    // The new start doesn't fit this view: calmly pull out so the player can find another one.
    // (No red flash — they didn't do anything wrong.)
    start = { x: level().start[0], y: level().start[1] };
    char.reset(start.x, start.y);
    beginUnfocus();
  }
}

function beginUnfocus() {
  previewPoseKey = '';
  unfocusFrom = { x: char.x, y: char.y };
  showHint('');
  hidePrompt();
  lift(1);
  setMode('to3d');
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

/** Draw the device screen. `charAt` overrides where the character is drawn. */
function drawPreview(charAt?: { x: number; y: number }, projOverride?: Projection | null) {
  if (!preview) return;
  const chk = preview.check;
  let ch: CharDraw;
  if (charAt) ch = { x: charAt.x, y: charAt.y, facing };
  else if (chk.ok) ch = { x: chk.x, y: chk.y, facing: 1 };
  else ch = { x: level().start[0], y: level().start[1], facing: 1, flash: true };
  drawScene(previewCtx, projOverride ?? preview.proj, ch, { time: chk.ok || charAt ? time : flashT > 0 ? time : 0 });
  scene.previewTexture.needsUpdate = true;
}

// ---------- Main loop ----------
let last = performance.now();
function frame(now: number) {
  const dt = Math.min(1 / 30, (now - last) / 1000);
  last = now;
  if (!menu) {
    time += dt;
    modeT += dt;
    flashT = Math.max(0, flashT - dt);
    update(dt);
  }
  pressed.clear();
  requestAnimationFrame(frame);
}

function update(dt: number) {
  const toggle = pressed.has('Mouse0') || pressed.has('Enter') || pressed.has('NumpadEnter');
  frameEl.classList.toggle('flash', flashT > 0 && Math.floor(flashT * 8) % 2 === 0);
  scene.setDeviceFlash(flashT > 0 && Math.floor(flashT * 8) % 2 === 0);

  switch (mode) {
    case '2d': {
      if (toggle && unfocusUnlocked) {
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
        if (circleTouchesMP(char.x, char.y, CHAR_R, proj.goal)) {
          hidePrompt();
          setMode('won');
        }
        else if (circleTouchesMP(char.x, char.y, CHAR_R * 0.85, proj.hazard) || char.y < -CHAR_R * 2) die();
      }
      checkPrompt();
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
      // Look at the device screen, then the room fades in around it and the device lowers.
      updatePreview();
      if (modeT < UNFOCUS_FADE) {
        drawPreview(unfocusFrom, proj);
        lift(1);
      } else {
        drawPreview();
        lift(1 - ease(clamp01((modeT - UNFOCUS_FADE) / UNFOCUS_LOWER)));
      }
      canvas3d.style.opacity = String(clamp01(modeT / UNFOCUS_FADE));
      scene.render(pose, true);
      if (modeT >= UNFOCUS_FADE + UNFOCUS_LOWER) {
        lift(0);
        setMode('3d');
        if (!shown3dHelp && flashT === 0) {
          shown3dHelp = true;
          showHint('WASD to walk · mouse to look · click to look through the device', 8);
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
        movePlayer(world, pose, ((-sy * fwd + cy * str) / len) * speed, ((-cy * fwd - sy * str) / len) * speed);
      }
      updatePreview();
      drawPreview();
      lift(0);
      scene.render(pose, true);
      if (toggle) tryFocus();
      break;
    }
    case 'to2d': {
      // Raise the device to the eyes; once its screen fills the view, the crisp 2D view takes over.
      const t = ease(clamp01(modeT / FOCUS_RAISE));
      drawPreview({ x: lerp(pushFrom.x, start.x, t), y: lerp(pushFrom.y, start.y, t) }, proj);
      lift(t);
      scene.render(pose, true);
      draw2d({ x: start.x, y: start.y, facing: 1 });
      canvas3d.style.opacity = String(1 - clamp01((modeT - FOCUS_RAISE) / FOCUS_FADE));
      if (modeT >= FOCUS_RAISE + FOCUS_FADE) {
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

/** Jump straight to a level (debug keys 9 / 0, and Restart). Keeps the view within a room. */
function jumpToLevel(room: number, lvl: number, keepUnlock = false) {
  if (room !== roomIdx) loadRoom(room);
  if (!keepUnlock) unfocusUnlocked = true;
  canvas3d.style.opacity = '0';
  fadeEl.style.opacity = '0';
  titleEl.classList.remove('show');
  hintEl.classList.remove('show');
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
  if (e.repeat || menu) return;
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
// ?draft plays the level editor's unsaved draft, ?nolock skips mouse capture (testing).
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
enterLevel(startLevel, true);
if (params.has('3d') && mode === '2d') {
  setMode('3d');
  lift(0);
  canvas3d.style.opacity = '1';
  scene.render(pose, true);
}
openMenu('title');
requestAnimationFrame(frame);
