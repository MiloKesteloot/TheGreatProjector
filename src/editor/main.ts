import './editor.css';
import {
  buildWorld,
  deviceLayer,
  formatData,
  DRAFT_KEY,
  poseFromDeg,
  type GameData,
  type RoomData,
  type LevelDef,
  type ObjData,
  type Rect,
} from '../data';
import { project } from '../projection';
import { checkStart, type StartCheck } from '../physics2d';
import type { World } from '../world';
import { Viewport, isTyping, type GizmoMode } from './viewport';
import { DeviceEditor, rectsOf, type DevSel, type Layer, type Tool } from './device';
import { objBounds, applyBounds, freeAxes, newObject, describe, type Bounds } from './objects';

const DEV = import.meta.env.DEV;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ======================================================================
// State
// ======================================================================
let data: GameData = { version: 1, rooms: [] };
let savedJSON = '';
let roomI = 0;
let levelI = 0;
let selObj: number | null = null;
let devSel: DevSel = null;
let history: string[] = [];
let hIdx = -1;
let world: World | null = null;
let worldDirty = true;
let version = 0;
let previewKey = '';
let inspectorKey = '';

/** Every level gets a (possibly empty) hint-zone list while editing. */
function normalize(d: GameData): GameData {
  for (const r of d.rooms) for (const l of r.levels) l.device.hint ??= [];
  return d;
}
/** The levels file text: empty hint-zone lists are left out. */
function serialize(): string {
  const c = JSON.parse(JSON.stringify(data)) as GameData;
  for (const r of c.rooms) for (const l of r.levels) if (!l.device.hint?.length) delete l.device.hint;
  return formatData(c);
}

const room = (): RoomData => data.rooms[roomI];
const level = (): LevelDef => room().levels[levelI];
const snapshot = () => JSON.stringify(data);
const isDirty = () => snapshot() !== savedJSON;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const toDeg = (r: number) => Math.round(((r * 180) / Math.PI) * 10) / 10;

// ======================================================================
// Views
// ======================================================================
let snapOn = true;
let ghostsOn = localStorage.getItem('great-projector-editor-ghosts') !== '0';
let altHeld = false;
const SNAP_3D = 0.1; // metres: faces this close to another object's face snap to it

/** Face positions along an axis that a dragged object can snap to (walls, floor and other objects). */
function snapTargets3d(axis: number, skip: number): number[] {
  const r = room();
  const [w, d, hgt] = r.size;
  const out = axis === 0 ? [-w / 2, w / 2] : axis === 1 ? [0, hgt] : [-d / 2, d / 2];
  r.objects.forEach((o, i) => {
    if (i === skip) return;
    const ol = objLevel(o);
    if (ol !== undefined && ol !== levelI && !ghostsOn) return;
    const b = objBounds(o, r);
    out.push(b.center[axis] - b.size[axis] / 2, b.center[axis] + b.size[axis] / 2);
  });
  return out;
}
/** The offset that snaps the nearest of `vals` onto a target, if any is within reach. */
function snapOffset3d(vals: number[], targets: number[]): number | null {
  let best: number | null = null;
  for (const v of vals) for (const t of targets) {
    const off = t - v;
    if (Math.abs(off) <= SNAP_3D && (best === null || Math.abs(off) < Math.abs(best))) best = off;
  }
  return best;
}

const viewport = new Viewport($<HTMLCanvasElement>('vp-canvas'), $('vp-frame'), {
  pick(i) {
    select(i === null ? null : { obj: i });
  },
  gizmoChange(b: Bounds) {
    if (selObj === null) return;
    const o = room().objects[selObj];
    const orig = objBounds(o, room());
    const free = freeAxes(o);
    const center = b.center.map((v, a) => (free.move[a] ? v : orig.center[a])) as Bounds['center'];
    const size = b.size.map((v, a) => (free.size[a] ? v : orig.size[a])) as Bounds['size'];
    // Moving: snap the faces of the axis being dragged onto nearby faces of other things.
    if (snapOn && !altHeld && gizmoMode === 'translate') {
      for (let a = 0; a < 3; a++) {
        if (Math.abs(center[a] - orig.center[a]) < 1e-9) continue;
        const off = snapOffset3d([center[a] - size[a] / 2, center[a] + size[a] / 2], snapTargets3d(a, selObj));
        if (off !== null) center[a] += off;
      }
    }
    applyBounds(o, { center, size });
    live(true);
  },
  faceChange(axis, side, value) {
    if (selObj === null) return;
    const o = room().objects[selObj];
    const b = objBounds(o, room());
    let lo = b.center[axis] - b.size[axis] / 2;
    let hi = b.center[axis] + b.size[axis] / 2;
    if (snapOn && !altHeld) {
      const off = snapOffset3d([value], snapTargets3d(axis, selObj));
      value = off !== null ? value + off : Math.round(value / 0.05) * 0.05;
    }
    if (side > 0) hi = Math.max(lo + 0.02, value);
    else lo = Math.min(hi - 0.02, value);
    b.center[axis] = (lo + hi) / 2;
    b.size[axis] = hi - lo;
    applyBounds(o, b);
    live(true);
  },
  gizmoEnd: () => commit(),
  poseMoved: () => {},
});

const device = new DeviceEditor($<HTMLCanvasElement>('dev-canvas'), {
  select(s) {
    select(s === null ? null : { dev: s });
  },
  live() {
    version++;
    renderInspector(true);
  },
  commit,
});

// ======================================================================
// Selection
// ======================================================================
type Sel = { obj: number } | { dev: Exclude<DevSel, null> } | null;

function select(s: Sel) {
  selObj = s && 'obj' in s ? s.obj : null;
  devSel = s && 'dev' in s ? s.dev : null;
  device.sel = devSel;
  syncSelection();
  renderInspector();
  renderObjectList();
  renderChrome();
}

function syncSelection() {
  const o = selObj !== null ? room().objects[selObj] : undefined;
  if (o) viewport.setSelection(selObj, objBounds(o, room()), freeAxes(o));
  else viewport.setSelection(null, null);
}

// ======================================================================
// History & persistence
// ======================================================================
function commit() {
  const j = snapshot();
  if (history[hIdx] !== j) {
    history = history.slice(0, hIdx + 1);
    history.push(j);
    if (history.length > 300) history.shift();
    hIdx = history.length - 1;
    localStorage.setItem(DRAFT_KEY, serialize());
  }
  worldDirty = true;
  refresh();
}

/** Data changed mid-edit (dragging, typing): update views without an undo step. */
function live(fromViewport = false) {
  worldDirty = true;
  version++;
  rebuildWorld();
  syncSelection();
  if (fromViewport) renderInspector(true);
}

function restore(idx: number) {
  hIdx = idx;
  data = JSON.parse(history[hIdx]);
  roomI = Math.min(roomI, data.rooms.length - 1);
  levelI = Math.min(levelI, room().levels.length - 1);
  if (selObj !== null && selObj >= room().objects.length) selObj = null;
  if (devSel && devSel !== 'start' && !rectsOf(level(), devSel.layer)[devSel.index]) devSel = null;
  device.sel = devSel;
  localStorage.setItem(DRAFT_KEY, serialize());
  worldDirty = true;
  refresh();
}
const undo = () => hIdx > 0 && restore(hIdx - 1);
const redo = () => hIdx < history.length - 1 && restore(hIdx + 1);

async function save() {
  if (!DEV) return download();
  const btnEl = $<HTMLButtonElement>('btn-save');
  btnEl.textContent = 'Saving…';
  btnEl.disabled = true;
  try {
    const sent = snapshot();
    const r = await fetch('/__levels', { method: 'POST', body: serialize() + '\n' });
    if (!r.ok) throw new Error(await r.text());
    savedJSON = sent; // edits made while saving stay unsaved
  } catch (e) {
    alert(`Save failed: ${e}`);
  }
  renderChrome();
}

function download() {
  const blob = new Blob([serialize() + '\n'], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'levels.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

function importFile() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d?.version !== 1 || !Array.isArray(d.rooms) || d.rooms.length === 0) throw new Error('not a levels file');
      data = normalize(d);
      goToRoom(0, false);
      commit();
      toast(`Loaded ${f.name}`);
    } catch (e) {
      alert(`Couldn't load that file: ${e}`);
    }
  };
  input.click();
}

async function revertToSaved() {
  if (!confirm('Throw away all unsaved changes and reload src/levels.json?')) return;
  data = JSON.parse(savedJSON);
  roomI = Math.min(roomI, data.rooms.length - 1);
  levelI = Math.min(levelI, room().levels.length - 1);
  select(null);
  commit();
}

function playtest(how: 'view' | 'entry' | 'start') {
  localStorage.setItem(DRAFT_KEY, serialize());
  const p = viewport.pose;
  let url = './index.html?draft';
  if (how !== 'start') url += `&room=${roomI + 1}&level=${levelI + 1}`;
  if (how === 'view') url += `&pose=${p.x.toFixed(3)},${p.z.toFixed(3)},${toDeg(p.yaw)},${toDeg(p.pitch)}`;
  window.open(url, 'great-projector-playtest');
}

let toastTimer = 0;
function toast(msg: string) {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status ok';
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(renderChrome, 1800);
}

// ======================================================================
// DOM helpers
// ======================================================================
type Kid = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids) if (kid) el.append(kid);
  return el;
}

function btn(label: Kid, onclick: () => void, opts: { title?: string; cls?: string; disabled?: boolean } = {}) {
  return h('button', {
    class: opts.cls,
    title: opts.title,
    disabled: opts.disabled,
    onclick: (e: Event) => {
      (e.currentTarget as HTMLElement).blur();
      onclick();
    },
  }, label);
}

const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

/**
 * A number field. Typing updates live; the undo step is recorded when you leave the field.
 * Drag the label sideways to scrub the value.
 */
function numField(label: string, get: () => number, set: (v: number) => void, step = 0.05, title?: string) {
  const input = h('input', { type: 'number', step: String(step), value: fmt(get()) });
  const apply = (v: number) => {
    set(v);
    live();
  };
  input.addEventListener('input', () => {
    const v = parseFloat(input.value);
    if (Number.isFinite(v)) apply(v);
  });
  input.addEventListener('change', () => commit());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
  });
  const lab = h('span', { class: 'scrub', title: title ?? 'Drag left/right to adjust' }, label);
  lab.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    lab.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const v0 = get();
    const move = (ev: PointerEvent) => {
      const v = Math.round((v0 + Math.round((ev.clientX - x0) / 4) * step) / step) * step;
      input.value = fmt(v);
      apply(Math.round(v * 1000) / 1000);
    };
    const up = () => {
      lab.removeEventListener('pointermove', move);
      lab.removeEventListener('pointerup', up);
      commit();
    };
    lab.addEventListener('pointermove', move);
    lab.addEventListener('pointerup', up);
  });
  return h('label', { class: 'field' }, lab, input);
}

function textField(label: string, value: string, set: (v: string) => void, placeholder = '') {
  const input = h('input', { type: 'text', value, placeholder });
  input.addEventListener('change', () => {
    set(input.value);
    commit();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
  });
  return h('label', { class: 'field wide' }, h('span', {}, label), input);
}

function selectField<T extends string | number>(label: string, options: [T, string][], value: T, set: (v: T) => void) {
  const el = h('select', {
    onchange: (e: Event) => {
      const raw = (e.target as HTMLSelectElement).value;
      const opt = options.find(([v]) => String(v) === raw);
      if (opt) {
        set(opt[0]);
        commit();
      }
      (e.target as HTMLElement).blur();
    },
  }, ...options.map(([v, l]) => h('option', { value: String(v), selected: v === value }, l)));
  return h('label', { class: 'field wide' }, h('span', {}, label), el);
}

/** A row of colour chips. */
function swatches<T extends string>(label: string, options: [T, string, string][], value: T, set: (v: T) => void) {
  return h('div', { class: 'field wide' }, h('span', {}, label), h('div', { class: 'swatch-row' },
    ...options.map(([v, text, cls]) => btn(h('span', {}, h('i', { class: `chip ${cls}` }), text), () => {
      set(v);
      commit();
    }, { cls: v === value ? 'chipbtn on' : 'chipbtn' })),
  ));
}

// ---------- Popup menus ----------
interface MenuItem {
  label: string;
  action: () => void;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
}
let openMenuEl: HTMLElement | null = null;
function closeMenu() {
  openMenuEl?.remove();
  openMenuEl = null;
}
function openMenu(anchor: HTMLElement, items: (MenuItem | '-')[]) {
  const wasOpenFor = openMenuEl?.dataset.anchor === anchor.id;
  closeMenu();
  if (wasOpenFor) return; // clicking the button again closes it
  const m = h('div', { class: 'menu' }, ...items.map((it) =>
    it === '-'
      ? h('hr')
      : h('button', {
          class: it.danger ? 'danger' : '',
          disabled: it.disabled,
          onclick: () => {
            closeMenu();
            it.action();
          },
        }, h('span', {}, it.label), it.hint ? h('kbd', {}, it.hint) : null),
  ));
  m.dataset.anchor = anchor.id;
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth;
  m.style.top = `${r.bottom + 4}px`;
  m.style.left = `${Math.max(4, Math.min(window.innerWidth - mw - 4, r.left))}px`;
  openMenuEl = m;
}
document.addEventListener('pointerdown', (e) => {
  if (openMenuEl && !openMenuEl.contains(e.target as Node) && !(e.target as HTMLElement).closest(`#${openMenuEl.dataset.anchor}`)) closeMenu();
});

// ======================================================================
// Rooms, levels, objects
// ======================================================================
function goToRoom(i: number, doRefresh = true) {
  roomI = i;
  levelI = 0;
  selObj = null;
  devSel = null;
  device.sel = null;
  viewport.pose = poseFromDeg(room().entry);
  worldDirty = true;
  if (doRefresh) refresh();
}

function goToLevel(i: number) {
  if (i < 0 || i >= room().levels.length) return;
  if (i === levelI) {
    select(null); // clicking the active tab shows its settings
    return;
  }
  levelI = i;
  devSel = null;
  device.sel = null;
  refresh();
}

function stepLevel(d: -1 | 1) {
  const j = levelI + d;
  if (j >= 0 && j < room().levels.length) goToLevel(j);
  else if (d > 0 && roomI + 1 < data.rooms.length) goToRoom(roomI + 1);
  else if (d < 0 && roomI > 0) {
    goToRoom(roomI - 1, false);
    levelI = room().levels.length - 1;
    refresh();
  }
}

const blankLevel = (name: string): LevelDef => ({
  name,
  start: [30, 62],
  device: { solid: [[0, 40, 60, 50]], hazard: [], goal: [[360, 40, 390, 70]], hint: [] },
});

function addRoom() {
  const n = data.rooms.length + 1;
  data.rooms.push({ name: `Room ${n}`, size: [8, 8, 4], entry: { x: 0, z: 2, yaw: 0, pitch: 0 }, objects: [], levels: [blankLevel(`${n}-1`)] });
  goToRoom(data.rooms.length - 1, false);
  commit();
}

function duplicateRoom() {
  const c = JSON.parse(JSON.stringify(room())) as RoomData;
  c.name += ' copy';
  data.rooms.splice(roomI + 1, 0, c);
  goToRoom(roomI + 1, false);
  commit();
}

function renameRoom() {
  const n = prompt('Room name', room().name);
  if (n !== null && n.trim()) {
    room().name = n.trim();
    commit();
  }
}

function deleteRoom() {
  if (data.rooms.length <= 1) return alert('The game needs at least one room.');
  if (!confirm(`Delete "${room().name}" and all ${room().levels.length} of its levels?`)) return;
  data.rooms.splice(roomI, 1);
  goToRoom(Math.min(roomI, data.rooms.length - 1), false);
  commit();
}

function moveRoom(d: -1 | 1) {
  const j = roomI + d;
  if (j < 0 || j >= data.rooms.length) return;
  [data.rooms[roomI], data.rooms[j]] = [data.rooms[j], data.rooms[roomI]];
  roomI = j;
  commit();
}

const objLevel = (o: ObjData) => ('level' in o ? o.level : undefined);
function setObjLevel(o: ObjData, l: number | undefined) {
  if (o.type !== 'nowalk') o.level = l;
}

function addLevel(copy: boolean) {
  const r = room();
  const l: LevelDef = copy ? (JSON.parse(JSON.stringify(level())) as LevelDef) : blankLevel('');
  l.name = `${roomI + 1}-${r.levels.length + 1}`;
  const at = copy ? levelI + 1 : r.levels.length;
  for (const o of r.objects) {
    const ol = objLevel(o);
    if (ol !== undefined && ol >= at) setObjLevel(o, ol + 1);
  }
  r.levels.splice(at, 0, l);
  levelI = at;
  selObj = null;
  devSel = null;
  device.sel = null;
  commit();
}

function renameLevel() {
  const n = prompt('Level name', level().name);
  if (n !== null && n.trim()) {
    level().name = n.trim();
    commit();
  }
}

function deleteLevel() {
  const r = room();
  if (r.levels.length <= 1) return alert('A room needs at least one level. Delete the room instead.');
  const tagged = r.objects.filter((o) => objLevel(o) === levelI).length;
  if (!confirm(`Delete level ${level().name}${tagged ? ` and the ${tagged} object(s) that only exist in it` : ''}?`)) return;
  r.objects = r.objects.filter((o) => objLevel(o) !== levelI);
  for (const o of r.objects) {
    const ol = objLevel(o);
    if (ol !== undefined && ol > levelI) setObjLevel(o, ol - 1);
  }
  r.levels.splice(levelI, 1);
  levelI = Math.min(levelI, r.levels.length - 1);
  selObj = null;
  devSel = null;
  device.sel = null;
  commit();
}

function moveLevel(d: -1 | 1) {
  const r = room();
  const j = levelI + d;
  if (j < 0 || j >= r.levels.length) return;
  [r.levels[levelI], r.levels[j]] = [r.levels[j], r.levels[levelI]];
  for (const o of r.objects) {
    const ol = objLevel(o);
    if (ol === levelI) setObjLevel(o, j);
    else if (ol === j) setObjLevel(o, levelI);
  }
  levelI = j;
  commit();
}

function addObject(type: ObjData['type']) {
  room().objects.push(newObject(type, room(), viewport.pose));
  selObj = room().objects.length - 1;
  devSel = null;
  device.sel = null;
  setGizmo('translate');
  commit();
}

function duplicateSelection() {
  if (selObj !== null) {
    const o = JSON.parse(JSON.stringify(room().objects[selObj])) as ObjData;
    const b = objBounds(o, room());
    const free = freeAxes(o);
    const a = free.move[0] ? 0 : 2; // nudge along a free horizontal axis
    b.center[a] += Math.max(0.2, b.size[a] + 0.1);
    applyBounds(o, b);
    room().objects.push(o);
    selObj = room().objects.length - 1;
    commit();
  } else if (devSel && devSel !== 'start') {
    const rs = rectsOf(level(), devSel.layer);
    const r = rs[devSel.index];
    const w = r[2] - r[0];
    rs.push([r[0] + w + 5, r[1], r[2] + w + 5, r[3]]);
    devSel = { layer: devSel.layer, index: rs.length - 1 };
    device.sel = devSel;
    commit();
  }
}

function deleteSelection() {
  if (devSel && devSel !== 'start') {
    rectsOf(level(), devSel.layer).splice(devSel.index, 1);
    devSel = null;
    device.sel = null;
    commit();
  } else if (selObj !== null) {
    room().objects.splice(selObj, 1);
    selObj = null;
    commit();
  }
}

// ======================================================================
// Rendering: top bar, toolbars
// ======================================================================
function renderChrome() {
  // Room picker
  const rs = $<HTMLSelectElement>('room-select');
  rs.replaceChildren(...data.rooms.map((r, i) => h('option', { value: String(i), selected: i === roomI }, `${i + 1}. ${r.name}`)));

  // Level tabs
  const tabs = $('level-tabs');
  tabs.replaceChildren(
    h('span', { class: 'tb-label' }, 'Level'),
    ...room().levels.map((l, i) =>
      btn(l.name || `#${i + 1}`, () => goToLevel(i), {
        cls: `tab ${i === levelI ? 'on' : ''}`,
        title: i === levelI ? 'Show this level’s settings' : `Edit level ${l.name}`,
      }),
    ),
    btn('+', () => addLevel(false), { cls: 'tab add', title: 'Add a level to this room' }),
    h('button', { id: 'level-menu', class: 'icon', title: 'Level actions', onclick: () => openLevelMenu() }, '⋯'),
  );

  // Save state
  const dirty = isDirty();
  const status = $('status');
  if (DEV) {
    status.textContent = dirty ? '● Unsaved' : '';
    status.className = dirty ? 'status dirty' : 'status';
    const saveBtn = $<HTMLButtonElement>('btn-save');
    saveBtn.disabled = !dirty;
    saveBtn.textContent = dirty ? 'Save' : 'Saved ✓';
  } else {
    status.textContent = dirty ? '● Changed (download to keep)' : '';
    status.className = dirty ? 'status dirty' : 'status';
  }
  $<HTMLButtonElement>('btn-undo').disabled = hIdx <= 0;
  $<HTMLButtonElement>('btn-redo').disabled = hIdx >= history.length - 1;

  // Gizmo tools only make sense with an object selected
  $('gizmo-tools').classList.toggle('hidden', selObj === null);

  // Device tools
  const tools: [Tool, string, string][] = [['select', 'Select', ''], ['solid', 'Solid', 'black'], ['hazard', 'Hazard', 'red'], ['goal', 'Goal', 'purple'], ['hint', 'Hint', 'hintzone']];
  $('dev-tools').replaceChildren(...tools.map(([t, l, chip]) =>
    btn(h('span', {}, chip ? h('i', { class: `chip ${chip}` }) : null, t === 'select' ? l : `+ ${l}`), () => {
      device.tool = t;
      renderChrome();
    }, { cls: device.tool === t ? 'on' : '', title: t === 'select' ? 'Select, move and resize' : t === 'hint' ? 'Drag to draw an invisible zone that shows the level’s hint' : `Drag on the screen to draw a ${l.toLowerCase()} shape fixed to the device` }),
  ));
  $('dev-canvas').classList.toggle('drawing', device.tool !== 'select');
  renderHint();
}

function renderHint() {
  const parts =
    viewport.mode === 'player'
      ? ['Drag to look', 'WASD to walk', 'Click to select']
      : ['Drag to orbit', 'Scroll to zoom', 'Double-click the floor to stand there'];
  if (selObj !== null) parts.push(gizmoMode === 'faces' ? 'Drag a handle to move that face' : 'G move · R scale · F faces · Del delete');
  $('vp-hint').textContent = parts.join(' · ');
}

function openLevelMenu() {
  const r = room();
  openMenu($('level-menu'), [
    { label: 'Rename level…', action: renameLevel },
    { label: 'Duplicate level', action: () => addLevel(true), hint: 'device shapes + start' },
    { label: 'Move earlier', action: () => moveLevel(-1), disabled: levelI === 0 },
    { label: 'Move later', action: () => moveLevel(1), disabled: levelI === r.levels.length - 1 },
    '-',
    { label: 'Delete level', action: deleteLevel, danger: true, disabled: r.levels.length <= 1 },
  ]);
}

// ======================================================================
// Rendering: inspector
// ======================================================================
function section(title: Kid, actions: Kid[], ...kids: Kid[]) {
  return h('section', {}, h('div', { class: 'panel-head' }, h('h3', {}, title), h('div', { class: 'actions' }, ...actions)), ...kids);
}

function currentInspectorKey() {
  return JSON.stringify([roomI, levelI, selObj, devSel, selObj !== null ? room().objects[selObj]?.type : null]);
}

/** Rebuild the inspector, unless the user is typing in it (so their cursor isn't lost). */
function renderInspector(valuesChangedElsewhere = false) {
  const el = $('inspector');
  const key = currentInspectorKey();
  const focused = el.contains(document.activeElement);
  if (focused && key === inspectorKey && !valuesChangedElsewhere) return;
  inspectorKey = key;
  el.replaceChildren(...buildInspector());
}

function buildInspector(): Node[] {
  const closeBtn = btn('✕', () => select(null), { cls: 'icon ghost', title: 'Deselect (Esc)' });

  // ---- Start point
  if (devSel === 'start') {
    const l = level();
    return [section('Start point', [closeBtn],
      h('div', { class: 'grid' },
        numField('x', () => l.start[0], (v) => (l.start[0] = v), 1),
        numField('y', () => l.start[1], (v) => (l.start[1] = v), 1),
      ),
      h('p', { class: 'help' }, 'Where the character appears on the device screen (0–400 × 0–300).'),
    )];
  }

  // ---- Device shape
  if (devSel) {
    const l = level();
    const { layer, index } = devSel;
    const rc = rectsOf(l, layer)[index];
    if (!rc) return [];
    const setK = (k: number) => (v: number) => (rc[k] = v);
    return [section('Device shape', [
        btn('Duplicate', duplicateSelection, { title: 'Ctrl+D' }),
        btn('Delete', deleteSelection, { cls: 'danger', title: 'Delete' }),
        closeBtn,
      ],
      swatches<Layer>('Kind', [['solid', 'Solid', 'black'], ['hazard', 'Hazard', 'red'], ['goal', 'Goal', 'purple'], ['hint', 'Hint zone', 'hintzone']], layer, (v) => {
        if (v === layer) return;
        rectsOf(l, layer).splice(index, 1);
        rectsOf(l, v).push(rc as Rect);
        devSel = { layer: v, index: rectsOf(l, v).length - 1 };
        device.sel = devSel;
      }),
      h('div', { class: 'grid' },
        numField('left', () => rc[0], setK(0), 1), numField('right', () => rc[2], setK(2), 1),
        numField('bottom', () => rc[1], setK(1), 1), numField('top', () => rc[3], setK(3), 1),
      ),
      h('p', { class: 'help' }, layer === 'hint'
        ? 'Invisible in the game. The level’s hint appears when the character touches it.'
        : 'Drawn on the device screen itself, so it never moves with the view.'),
    )];
  }

  // ---- Object
  if (selObj !== null && room().objects[selObj]) {
    return [objectInspector(room().objects[selObj], closeBtn)];
  }

  // ---- Nothing selected: level + room settings
  const r = room();
  const l = level();
  const levelSection = section(`Level ${l.name}`, [],
    h('div', { class: 'grid' },
      textField('Name', l.name, (v) => (l.name = v.trim() || l.name)),
      textField('Hint (shown in the middle of the screen)', l.hint ?? '', (v) => (l.hint = v.trim() || undefined), 'optional, e.g. Click to unfocus'),
    ),
    h('p', { class: 'help' }, rectsOf(l, 'hint').length
      ? 'The hint appears when the character touches one of this level’s hint zones.'
      : 'With no hint zone (+ Hint on the device screen), the hint shows as soon as the level starts.'),
  );
  const entry = r.entry;
  const setEntry = (k: 'x' | 'z' | 'yaw' | 'pitch') => (v: number) => {
    entry[k] = v;
    viewport.pose = poseFromDeg(entry);
  };
  const roomSection = section(`Room · ${r.name}`, [],
    h('div', { class: 'grid' },
      textField('Name', r.name, (v) => (r.name = v.trim() || r.name)),
      h('div', { class: 'grid3 wide' },
        numField('width', () => r.size[0], (v) => (r.size[0] = Math.max(1, v)), 0.5),
        numField('depth', () => r.size[1], (v) => (r.size[1] = Math.max(1, v)), 0.5),
        numField('height', () => r.size[2], (v) => (r.size[2] = Math.max(2, v)), 0.5),
      ),
    ),
    h('div', { class: 'sub' }, 'Entry view — where you stand when you enter this room'),
    h('div', { class: 'grid4' },
      numField('x', () => entry.x, setEntry('x')),
      numField('z', () => entry.z, setEntry('z')),
      numField('turn°', () => entry.yaw, setEntry('yaw'), 1, 'Yaw: 0° faces −z, 90° faces −x'),
      numField('tilt°', () => entry.pitch, setEntry('pitch'), 1, 'Pitch: positive looks up'),
    ),
    h('div', { class: 'row' },
      btn('Use my current view', () => {
        const p = viewport.pose;
        r.entry = { x: r3(p.x), z: r3(p.z), yaw: toDeg(p.yaw), pitch: toDeg(p.pitch) };
        commit();
        toast('Entry view set');
      }),
      btn('Go to entry view', () => (viewport.pose = poseFromDeg(r.entry))),
    ),
  );
  return [levelSection, roomSection];
}

function objectInspector(o: ObjData, closeBtn: HTMLElement): HTMLElement {
  const r = room();
  const rec = o as unknown as Record<string, number>;
  const n = (label: string, key: string, step = 0.05) => numField(label, () => rec[key], (v) => (rec[key] = v), step);
  const levelField =
    o.type === 'nowalk'
      ? null
      : selectField<number>('Exists in', [[-1, 'Every level in this room'], ...r.levels.map((l, i) => [i, `Only level ${l.name}`] as [number, string])], o.level ?? -1, (v) =>
          setObjLevel(o, v < 0 ? undefined : v),
        );
  const paintChips: ['black' | 'red' | 'purple' | 'white', string, string][] = [
    ['black', 'Solid', 'black'],
    ['red', 'Hazard', 'red'],
    ['purple', 'Goal', 'purple'],
    ['white', 'Blocker', 'white'],
  ];
  let body: Kid[] = [];
  switch (o.type) {
    case 'box':
      body = [
        swatches('Colour', paintChips, o.color, (v) => (o.color = v)),
        levelField,
        h('div', { class: 'sub' }, 'Position (bottom corner) and size, in metres'),
        h('div', { class: 'grid3' }, n('x', 'x'), n('y', 'y'), n('z', 'z'), n('width', 'sx'), n('height', 'sy'), n('depth', 'sz')),
      ];
      break;
    case 'paint': {
      const along = o.wall === 'north' || o.wall === 'south' ? 'x' : 'z';
      body = [
        swatches('Colour', paintChips, o.color, (v) => (o.color = v)),
        selectField('Wall', [['north', 'North wall (−z)'], ['south', 'South wall (+z)'], ['west', 'West wall (−x)'], ['east', 'East wall (+x)']], o.wall, (v) => (o.wall = v)),
        levelField,
        h('div', { class: 'grid' }, n(`${along} from`, 'a0'), n(`${along} to`, 'a1'), n('bottom', 'y0'), n('top', 'y1')),
        h('div', { class: 'grid' }, numField('layer', () => o.layer ?? 1, (v) => (o.layer = Math.max(1, Math.round(v))), 1, 'Paint on a higher layer covers paint below it')),
      ];
      break;
    }
    case 'glass': {
      const along = o.facing === 'z' ? 'x' : 'z';
      body = [
        swatches('Colour', [['red', 'Red', 'red'], ['blue', 'Blue', 'blue'], ['yellow', 'Yellow', 'yellow']], o.color, (v) => (o.color = v)),
        selectField('Orientation', [['z', 'Spans x (faces north/south)'], ['x', 'Spans z (faces east/west)']], o.facing, (v) => {
          if (v === o.facing) return;
          const b = objBounds(o, r);
          o.facing = v;
          // keep it centred where it was
          const [cx, cy, cz] = b.center;
          const w = Math.abs(o.a1 - o.a0);
          o.at = r3(v === 'z' ? cz : cx);
          const c = v === 'z' ? cx : cz;
          o.a0 = r3(c - w / 2);
          o.a1 = r3(c + w / 2);
          void cy;
        }),
        levelField,
        h('div', { class: 'grid' }, n(`${o.facing} (plane)`, 'at'), h('span'), n(`${along} from`, 'a0'), n(`${along} to`, 'a1'), n('bottom', 'y0'), n('top', 'y1')),
        h('p', { class: 'help' }, 'Glass tints what’s behind it: red = hazard, red + blue = goal, red + blue + yellow = solid.'),
      ];
      break;
    }
    case 'nowalk':
      body = [
        h('div', { class: 'grid' }, n('x from', 'x0'), n('x to', 'x1'), n('z from', 'z0'), n('z to', 'z1')),
        h('p', { class: 'help' }, 'A slightly raised floor area the player can’t walk onto.'),
      ];
      break;
  }
  const title = { box: 'Box', paint: 'Paint', glass: 'Glass pane', nowalk: 'No-walk zone' }[o.type];
  return section(title, [
      btn('Duplicate', duplicateSelection, { title: 'Ctrl+D' }),
      btn('Delete', deleteSelection, { cls: 'danger', title: 'Delete' }),
      closeBtn,
    ],
    ...body,
  );
}

function renderObjectList() {
  const r = room();
  const det = $<HTMLDetailsElement>('object-list');
  det.querySelector('summary')!.textContent = `All objects in this room (${r.objects.length})`;
  det.querySelector('ul')!.replaceChildren(...r.objects.map((o, i) => {
    const lv = objLevel(o);
    const other = lv !== undefined && lv !== levelI;
    const chip = o.type === 'nowalk' ? 'nowalk' : o.type === 'glass' ? `${o.color} glass` : o.color;
    return h('li', {
      class: `${i === selObj ? 'sel' : ''} ${other ? 'dim' : ''}`,
      onclick: () => select({ obj: i }),
      onpointerenter: () => viewport.setListHover(i),
      onpointerleave: () => viewport.setListHover(null),
    },
      h('i', { class: `chip ${chip}` }),
      h('span', {}, describe(o)),
      lv !== undefined ? h('em', {}, `only ${r.levels[lv]?.name ?? '?'}`) : null,
    );
  }));
}

function renderStartStatus(chk: StartCheck) {
  const el = $('dev-status');
  if (chk.ok) {
    el.textContent = chk.win ? '✓ Start OK (already touching the goal)' : '✓ Start OK from this view';
    el.className = 'dev-status ok';
  } else {
    el.textContent = `✗ ${chk.reason} The game would refuse to focus here.`;
    el.className = 'dev-status bad';
  }
}

// ======================================================================
// Refresh & preview
// ======================================================================
function rebuildWorld() {
  world = buildWorld(room());
  viewport.setWorld(world, levelI);
  worldDirty = false;
}

function refresh() {
  if (worldDirty || !world) rebuildWorld();
  viewport.setLevel(levelI);
  device.level = level();
  device.ghosts = room().levels.map((l, i) => ({ name: l.name, level: l })).filter((_, i) => i !== levelI);
  device.sel = devSel;
  version++;
  syncSelection();
  renderChrome();
  renderInspector();
  renderObjectList();
}

function updatePreview() {
  if (!world) return;
  const p = viewport.pose;
  const key = `${p.x},${p.z},${p.yaw},${p.pitch},${version}`;
  if (key === previewKey) return;
  previewKey = key;
  const l = level();
  const proj = project(world, p, levelI, deviceLayer(l.device));
  const check = checkStart(l.start[0], l.start[1], proj);
  device.proj = proj;
  device.check = check;
  renderStartStatus(check);
}

function renderPose() {
  const p = viewport.pose;
  $('vp-pose').textContent = `x ${p.x.toFixed(2)}  z ${p.z.toFixed(2)}  turn ${toDeg(p.yaw).toFixed(1)}°  tilt ${toDeg(p.pitch).toFixed(1)}°`;
}

// ======================================================================
// Toolbar wiring & shortcuts
// ======================================================================
let gizmoMode: GizmoMode = 'translate';
function setGizmo(m: GizmoMode) {
  gizmoMode = m;
  viewport.setGizmoMode(m);
  $('btn-move').classList.toggle('on', m === 'translate');
  $('btn-size').classList.toggle('on', m === 'scale');
  $('btn-faces').classList.toggle('on', m === 'faces');
  syncSelection();
  renderHint();
}
function setView(m: 'player' | 'orbit') {
  viewport.setMode(m, room().size[2]);
  $('btn-eye').classList.toggle('on', m === 'player');
  $('btn-orbit').classList.toggle('on', m === 'orbit');
  renderHint();
}
function setSnap(on: boolean) {
  snapOn = on;
  viewport.setSnap(on);
  device.snap = on;
  $<HTMLInputElement>('chk-snap').checked = on;
}
function setGhosts(on: boolean) {
  ghostsOn = on;
  localStorage.setItem('great-projector-editor-ghosts', on ? '1' : '0');
  viewport.setGhosts(on);
  device.showGhosts = on;
  $<HTMLInputElement>('chk-ghosts').checked = on;
}
function toggleHelp(show?: boolean) {
  const el = $('help');
  el.hidden = !(show ?? el.hidden);
}

$<HTMLSelectElement>('room-select').onchange = (e) => {
  goToRoom(Number((e.target as HTMLSelectElement).value));
  (e.target as HTMLElement).blur();
};
$('room-menu').onclick = () =>
  openMenu($('room-menu'), [
    { label: 'New room', action: addRoom },
    { label: 'Duplicate room', action: duplicateRoom },
    { label: 'Rename room…', action: renameRoom },
    { label: 'Room settings', action: () => select(null), hint: 'size, entry view' },
    { label: 'Move earlier', action: () => moveRoom(-1), disabled: roomI === 0 },
    { label: 'Move later', action: () => moveRoom(1), disabled: roomI === data.rooms.length - 1 },
    '-',
    { label: 'Delete room', action: deleteRoom, danger: true, disabled: data.rooms.length <= 1 },
  ]);
$('btn-save').textContent = DEV ? 'Save' : 'Download';
$('btn-save').title = DEV ? 'Write src/levels.json (Ctrl+S)' : 'Download levels.json (Ctrl+S)';
$('btn-save').onclick = save;
$('file-menu').onclick = () =>
  openMenu($('file-menu'), [
    { label: 'Download levels.json', action: download },
    { label: 'Load levels.json…', action: importFile },
    ...(DEV ? (['-', { label: 'Revert to saved file', action: revertToSaved, danger: true, disabled: !isDirty() }] as (MenuItem | '-')[]) : []),
  ]);
$('btn-undo').onclick = undo;
$('btn-redo').onclick = redo;
$('btn-play').onclick = () => playtest('view');
$('play-menu').onclick = () =>
  openMenu($('play-menu'), [
    { label: 'Play this level from my view', action: () => playtest('view'), hint: 'P' },
    { label: 'Play this level from the room entry', action: () => playtest('entry') },
    { label: 'Play the whole game from the start', action: () => playtest('start') },
  ]);
$('btn-help').onclick = () => toggleHelp();
$('help-close').onclick = () => toggleHelp(false);
$('help').onclick = (e) => {
  if (e.target === $('help')) toggleHelp(false);
};
$('btn-eye').onclick = () => setView('player');
$('btn-orbit').onclick = () => setView('orbit');
$('btn-move').onclick = () => setGizmo('translate');
$('btn-size').onclick = () => setGizmo('scale');
$('btn-faces').onclick = () => setGizmo('faces');
$<HTMLInputElement>('chk-ghosts').onchange = (e) => setGhosts((e.target as HTMLInputElement).checked);
window.addEventListener('keydown', (e) => (altHeld = e.altKey));
window.addEventListener('keyup', (e) => (altHeld = e.altKey));
window.addEventListener('blur', () => (altHeld = false));
$<HTMLInputElement>('chk-snap').onchange = (e) => setSnap((e.target as HTMLInputElement).checked);
$('btn-add').onclick = () =>
  openMenu($('btn-add'), [
    { label: 'Box', action: () => addObject('box'), hint: 'on the floor ahead' },
    { label: 'Paint', action: () => addObject('paint'), hint: 'on the wall you face' },
    { label: 'Glass pane', action: () => addObject('glass'), hint: 'tints what’s behind' },
    { label: 'No-walk zone', action: () => addObject('nowalk'), hint: 'blocks walking' },
  ]);
$('object-list').addEventListener('pointerleave', () => viewport.setListHover(null));

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.code === 'KeyS') {
    e.preventDefault();
    save();
    return;
  }
  if (e.code === 'Escape') {
    if (openMenuEl) closeMenu();
    else if (!$('help').hidden) toggleHelp(false);
    else if (isTyping()) (document.activeElement as HTMLElement).blur();
    else if (device.tool !== 'select') {
      device.tool = 'select';
      renderChrome();
    } else select(null);
    return;
  }
  if (isTyping()) return;
  if (mod && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.code === 'KeyY') { e.preventDefault(); redo(); return; }
  if (mod && e.code === 'KeyD') { e.preventDefault(); duplicateSelection(); return; }
  if (mod || e.altKey) return;
  if (e.code === 'Delete' || e.code === 'Backspace') { e.preventDefault(); deleteSelection(); }
  else if (e.code === 'KeyG') setGizmo('translate');
  else if (e.code === 'KeyR') setGizmo('scale');
  else if (e.code === 'KeyF') setGizmo('faces');
  else if (e.code === 'KeyV') setView(viewport.mode === 'player' ? 'orbit' : 'player');
  else if (e.code === 'KeyP') playtest('view');
  else if (e.code === 'BracketLeft') stepLevel(-1);
  else if (e.code === 'BracketRight') stepLevel(1);
  else if (e.key === '?') toggleHelp();
});

window.addEventListener('beforeunload', (e) => {
  if (DEV && isDirty()) e.preventDefault();
});
new ResizeObserver(() => viewport.resize()).observe($('viewport'));

// ======================================================================
// Boot
// ======================================================================
async function load() {
  let fileData: GameData;
  if (DEV) fileData = await (await fetch('/__levels')).json();
  else fileData = (await import('../levels.json')).default as unknown as GameData;
  normalize(fileData);
  savedJSON = JSON.stringify(fileData);
  data = fileData;
  const draft = localStorage.getItem(DRAFT_KEY);
  if (draft) {
    try {
      const d = JSON.parse(draft) as GameData;
      if (d?.version === 1) normalize(d);
      if (d?.version === 1 && JSON.stringify(d) !== savedJSON && confirm('You have unsaved level-editor changes from last time. Restore them?')) data = d;
    } catch {
      /* ignore a broken draft */
    }
  }
  history = [snapshot()];
  hIdx = 0;
  viewport.pose = poseFromDeg(room().entry);
  viewport.resize();
  setSnap(true);
  setGhosts(ghostsOn);
  setGizmo('translate');
  setView('player');
  refresh();
  if (!localStorage.getItem('great-projector-editor-seen-help')) {
    localStorage.setItem('great-projector-editor-seen-help', '1');
    toggleHelp(true);
  }
}

let last = performance.now();
function loop(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (world) {
    viewport.update(dt, world.bounds);
    updatePreview();
    device.draw();
    viewport.render();
    renderPose();
  }
  requestAnimationFrame(loop);
}

load().then(() => requestAnimationFrame(loop));

// Handy for debugging from the browser console in dev.
if (DEV) (window as unknown as Record<string, unknown>).__editor = { viewport, get data() { return data; } };
