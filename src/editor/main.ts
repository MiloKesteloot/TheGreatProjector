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
import { project, type Pose, type Projection } from '../projection';
import { checkStart, type StartCheck } from '../physics2d';
import type { World } from '../world';
import { Viewport, isTyping } from './viewport';
import { DeviceEditor, type DevSel, type Layer, type Tool } from './device';
import { objBounds, applyBounds, freeAxes, newObject, describe, type Bounds } from './objects';

const DEV = import.meta.env.DEV;
const $ = (id: string) => document.getElementById(id)!;

// ---------- State ----------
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
let gizmoMode: 'translate' | 'scale' = 'translate';
let snap = true;

const room = (): RoomData => data.rooms[roomI];
const level = (): LevelDef => room().levels[levelI];

// ---------- Views ----------
const viewport = new Viewport($('vp-canvas') as HTMLCanvasElement, $('vp-frame'), {
  pick(i) {
    selObj = i;
    if (i !== null) devSel = null;
    refresh(false);
  },
  gizmoChange(b: Bounds) {
    if (selObj === null) return;
    const o = room().objects[selObj];
    const orig = objBounds(o, room());
    const free = freeAxes(o);
    const center = b.center.map((v, a) => (free.move[a] ? v : orig.center[a])) as Bounds['center'];
    const size = b.size.map((v, a) => (free.size[a] ? v : orig.size[a])) as Bounds['size'];
    applyBounds(o, { center, size });
    live();
  },
  gizmoEnd() {
    commit();
  },
});

const device = new DeviceEditor($('dev-canvas') as HTMLCanvasElement, {
  select(s) {
    devSel = s;
    if (s !== null) selObj = null;
    refresh(false);
  },
  live() {
    // Device shapes don't affect the 3D world; just refresh the preview and fields.
    version++;
    renderProps();
  },
  commit,
});

// ---------- History / persistence ----------
function snapshot() {
  return JSON.stringify(data);
}

function commit() {
  const j = snapshot();
  if (history[hIdx] !== j) {
    history = history.slice(0, hIdx + 1);
    history.push(j);
    if (history.length > 300) history.shift();
    hIdx = history.length - 1;
    localStorage.setItem(DRAFT_KEY, formatData(data));
  }
  worldDirty = true;
  refresh();
}

/** Data changed mid-drag: update the 3D view and preview, but don't record history yet. */
function live() {
  worldDirty = true;
  version++;
  rebuildWorld();
  syncSelection();
  renderProps();
}

function restore(idx: number) {
  hIdx = idx;
  data = JSON.parse(history[hIdx]);
  roomI = Math.min(roomI, data.rooms.length - 1);
  levelI = Math.min(levelI, room().levels.length - 1);
  if (selObj !== null && selObj >= room().objects.length) selObj = null;
  if (devSel && devSel !== 'start' && !level().device[devSel.layer][devSel.index]) devSel = null;
  localStorage.setItem(DRAFT_KEY, formatData(data));
  worldDirty = true;
  refresh();
}
const undo = () => hIdx > 0 && restore(hIdx - 1);
const redo = () => hIdx < history.length - 1 && restore(hIdx + 1);

async function save() {
  const text = formatData(data) + '\n';
  if (!DEV) {
    download();
    return;
  }
  try {
    const r = await fetch('/__levels', { method: 'POST', body: text });
    if (!r.ok) throw new Error(await r.text());
    savedJSON = snapshot();
    flash('Saved to src/levels.json');
  } catch (e) {
    alert(`Save failed: ${e}`);
  }
  renderStatus();
}

function download() {
  const blob = new Blob([formatData(data) + '\n'], { type: 'application/json' });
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
      if (d?.version !== 1 || !Array.isArray(d.rooms) || d.rooms.length === 0) throw new Error('Not a levels file');
      data = d;
      roomI = 0;
      levelI = 0;
      selObj = null;
      devSel = null;
      viewport.pose = poseFromDeg(room().entry);
      commit();
    } catch (e) {
      alert(`Couldn't load that file: ${e}`);
    }
  };
  input.click();
}

function playtest(fromView: boolean) {
  localStorage.setItem(DRAFT_KEY, formatData(data));
  const p = viewport.pose;
  const deg = (r: number) => Math.round((r * 180) / Math.PI * 100) / 100;
  let url = `./index.html?draft&room=${roomI + 1}&level=${levelI + 1}`;
  if (fromView) url += `&pose=${p.x.toFixed(3)},${p.z.toFixed(3)},${deg(p.yaw)},${deg(p.pitch)}`;
  window.open(url, 'great-projector-playtest');
}

let flashTimer = 0;
function flash(msg: string) {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status ok';
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(renderStatus, 1800);
}

// ---------- DOM helpers ----------
type Kid = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'class') el.className = String(v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids) if (kid) el.append(kid);
  return el;
}

function num(label: string, value: number, set: (v: number) => void, step = 0.05) {
  return h('label', { class: 'field' }, h('span', {}, label), h('input', {
    type: 'number',
    step: String(step),
    value: String(Math.round(value * 1000) / 1000),
    onchange: (e: Event) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) {
        set(v);
        commit();
      }
    },
  }));
}

function text(label: string, value: string, set: (v: string) => void, wide = false) {
  return h('label', { class: wide ? 'field wide' : 'field' }, h('span', {}, label), h('input', {
    type: 'text',
    value,
    onchange: (e: Event) => {
      set((e.target as HTMLInputElement).value);
      commit();
    },
  }));
}

function select<T extends string | number>(label: string, options: [T, string][], value: T, set: (v: T) => void) {
  const el = h('select', {
    onchange: (e: Event) => {
      const raw = (e.target as HTMLSelectElement).value;
      const opt = options.find(([v]) => String(v) === raw);
      if (opt) {
        set(opt[0]);
        commit();
      }
    },
  }, ...options.map(([v, l]) => h('option', { value: String(v), selected: v === value }, l)));
  return h('label', { class: 'field' }, h('span', {}, label), el);
}

function btn(label: string, onclick: () => void, opts: { title?: string; cls?: string; disabled?: boolean } = {}) {
  return h('button', { class: opts.cls ?? '', title: opts.title, disabled: opts.disabled, onclick: (e: Event) => { (e.currentTarget as HTMLElement).blur(); onclick(); } }, label);
}

function section(title: string, ...kids: Kid[]) {
  return h('section', {}, h('h3', {}, title), ...kids);
}

function swap<T>(arr: T[], i: number, j: number) {
  [arr[i], arr[j]] = [arr[j], arr[i]];
}

// ---------- Room / level / object operations ----------
function selectRoom(i: number) {
  roomI = i;
  levelI = 0;
  selObj = null;
  devSel = null;
  viewport.pose = poseFromDeg(room().entry);
  worldDirty = true;
  refresh();
}

function selectLevel(i: number) {
  levelI = i;
  devSel = null;
  refresh(false);
}

function addRoom() {
  const n = data.rooms.length + 1;
  data.rooms.push({
    name: `Room ${n}`,
    size: [8, 8, 4],
    entry: { x: 0, z: 2, yaw: 0, pitch: 0 },
    objects: [],
    levels: [{ name: `${n}-1`, start: [30, 62], device: { solid: [[0, 40, 60, 50]], hazard: [], goal: [[360, 40, 390, 70]] } }],
  });
  roomI = data.rooms.length - 1;
  levelI = 0;
  selObj = null;
  viewport.pose = poseFromDeg(room().entry);
  commit();
}

function deleteRoom() {
  if (data.rooms.length <= 1) return alert('The game needs at least one room.');
  if (!confirm(`Delete "${room().name}" and all its levels?`)) return;
  data.rooms.splice(roomI, 1);
  selectRoomAfterChange(Math.min(roomI, data.rooms.length - 1));
}

function selectRoomAfterChange(i: number) {
  roomI = i;
  levelI = 0;
  selObj = null;
  devSel = null;
  viewport.pose = poseFromDeg(room().entry);
  commit();
}

function moveRoom(d: -1 | 1) {
  const j = roomI + d;
  if (j < 0 || j >= data.rooms.length) return;
  swap(data.rooms, roomI, j);
  roomI = j;
  commit();
}

function addLevel(copy: boolean) {
  const r = room();
  const base = level();
  const l: LevelDef = copy
    ? (JSON.parse(JSON.stringify(base)) as LevelDef)
    : { name: '', start: [30, 62], device: { solid: [[0, 40, 60, 50]], hazard: [], goal: [[360, 40, 390, 70]] } };
  l.name = `${roomI + 1}-${r.levels.length + 1}`;
  // Insert after the current level; shift level tags of later objects.
  const at = levelI + 1;
  for (const o of r.objects) if ('level' in o && o.level !== undefined && o.level >= at) o.level++;
  r.levels.splice(at, 0, l);
  levelI = at;
  devSel = null;
  commit();
}

function deleteLevel() {
  const r = room();
  if (r.levels.length <= 1) return alert('A room needs at least one level.');
  const tagged = r.objects.filter((o) => 'level' in o && o.level === levelI).length;
  if (!confirm(`Delete level "${level().name}"${tagged ? ` and the ${tagged} object(s) that only exist in it` : ''}?`)) return;
  r.objects = r.objects.filter((o) => !('level' in o && o.level === levelI));
  for (const o of r.objects) if ('level' in o && o.level !== undefined && o.level > levelI) o.level--;
  r.levels.splice(levelI, 1);
  levelI = Math.min(levelI, r.levels.length - 1);
  selObj = null;
  devSel = null;
  commit();
}

function moveLevel(d: -1 | 1) {
  const r = room();
  const j = levelI + d;
  if (j < 0 || j >= r.levels.length) return;
  swap(r.levels, levelI, j);
  for (const o of r.objects) {
    if (!('level' in o) || o.level === undefined) continue;
    if (o.level === levelI) o.level = j;
    else if (o.level === j) o.level = levelI;
  }
  levelI = j;
  commit();
}

function addObject(type: ObjData['type']) {
  room().objects.push(newObject(type, room(), viewport.pose));
  selObj = room().objects.length - 1;
  devSel = null;
  commit();
}

function duplicateObject() {
  if (selObj === null) return;
  const o = JSON.parse(JSON.stringify(room().objects[selObj])) as ObjData;
  const b = objBounds(o, room());
  const free = freeAxes(o);
  // Nudge the copy sideways along a free axis so it's visible.
  const a = free.move[0] ? 0 : 2;
  b.center[a] += 0.25;
  applyBounds(o, b);
  room().objects.push(o);
  selObj = room().objects.length - 1;
  commit();
}

function deleteSelection() {
  if (devSel && devSel !== 'start') {
    level().device[devSel.layer].splice(devSel.index, 1);
    devSel = null;
    commit();
  } else if (selObj !== null) {
    room().objects.splice(selObj, 1);
    selObj = null;
    commit();
  }
}

// ---------- Rendering panels ----------
function renderStatus() {
  const el = $('status');
  const dirty = snapshot() !== savedJSON;
  if (DEV) {
    el.textContent = dirty ? 'Unsaved changes' : 'Saved';
    el.className = dirty ? 'status dirty' : 'status';
  } else {
    el.textContent = dirty ? 'Changed — download to keep' : 'Built-in levels';
    el.className = dirty ? 'status dirty' : 'status';
  }
  ($('btn-undo') as HTMLButtonElement).disabled = hIdx <= 0;
  ($('btn-redo') as HTMLButtonElement).disabled = hIdx >= history.length - 1;
}

function renderLeft() {
  const r = room();
  const left = $('left-body');
  left.replaceChildren(
    section(
      'Rooms',
      h('ul', { class: 'list' }, ...data.rooms.map((rm, i) =>
        h('li', { class: i === roomI ? 'sel' : '', onclick: () => selectRoom(i) }, `${i + 1}. ${rm.name}`),
      )),
      h('div', { class: 'row' },
        btn('+ New', addRoom),
        btn('Duplicate', () => {
          const c = JSON.parse(JSON.stringify(r)) as RoomData;
          c.name += ' copy';
          data.rooms.splice(roomI + 1, 0, c);
          selectRoomAfterChange(roomI + 1);
        }),
        btn('↑', () => moveRoom(-1), { title: 'Move up' }),
        btn('↓', () => moveRoom(1), { title: 'Move down' }),
        btn('Delete', deleteRoom, { cls: 'danger' }),
      ),
    ),
    section(
      `Room: ${r.name}`,
      h('div', { class: 'grid' },
        text('Name', r.name, (v) => (r.name = v), true),
        num('Width (x)', r.size[0], (v) => (r.size[0] = Math.max(1, v)), 0.5),
        num('Depth (z)', r.size[1], (v) => (r.size[1] = Math.max(1, v)), 0.5),
        num('Height', r.size[2], (v) => (r.size[2] = Math.max(2, v)), 0.5),
      ),
      h('div', { class: 'sub' }, 'Entry view (where you start in this room)'),
      h('div', { class: 'grid' },
        num('x', r.entry.x, (v) => (r.entry.x = v)),
        num('z', r.entry.z, (v) => (r.entry.z = v)),
        num('yaw°', r.entry.yaw, (v) => (r.entry.yaw = v), 1),
        num('pitch°', r.entry.pitch, (v) => (r.entry.pitch = v), 1),
      ),
      h('div', { class: 'row' },
        btn('Set to current view', () => {
          const p = viewport.pose;
          const deg = (x: number) => Math.round((x * 180) / Math.PI * 100) / 100;
          r.entry = { x: Math.round(p.x * 1000) / 1000, z: Math.round(p.z * 1000) / 1000, yaw: deg(p.yaw), pitch: deg(p.pitch) };
          commit();
        }),
        btn('Go to entry view', () => {
          viewport.pose = poseFromDeg(r.entry);
        }),
      ),
    ),
    section(
      'Levels in this room',
      h('ul', { class: 'list' }, ...r.levels.map((l, i) =>
        h('li', { class: i === levelI ? 'sel' : '', onclick: () => selectLevel(i) }, `${l.name || '(unnamed)'}`),
      )),
      h('div', { class: 'row' },
        btn('+ New', () => addLevel(false)),
        btn('Duplicate', () => addLevel(true)),
        btn('↑', () => moveLevel(-1), { title: 'Move earlier' }),
        btn('↓', () => moveLevel(1), { title: 'Move later' }),
        btn('Delete', deleteLevel, { cls: 'danger' }),
      ),
      h('div', { class: 'grid' },
        text('Name', level().name, (v) => (level().name = v), true),
        text('Hint', level().hint ?? '', (v) => (level().hint = v || undefined), true),
      ),
    ),
    section(
      'Objects in this room',
      h('div', { class: 'row' },
        btn('+ Box', () => addObject('box')),
        btn('+ Paint', () => addObject('paint'), { title: 'Flat paint on the wall you are facing' }),
        btn('+ Glass', () => addObject('glass')),
        btn('+ No-walk', () => addObject('nowalk'), { title: 'Raised floor area the player cannot walk onto' }),
      ),
      h('ul', { class: 'list objects' }, ...r.objects.map((o, i) => {
        const lv = 'level' in o ? o.level : undefined;
        const hidden = lv !== undefined && lv !== levelI;
        const tag = lv !== undefined ? ` · only ${r.levels[lv]?.name ?? '?'}` : '';
        return h('li', {
          class: `${i === selObj ? 'sel' : ''} ${hidden ? 'dim' : ''}`,
          onclick: () => { selObj = i; devSel = null; refresh(false); },
        }, h('i', { class: `swatch ${'color' in o ? o.color : 'nowalk'}` }), `${describe(o)}${tag}`);
      })),
    ),
  );
}

function renderProps() {
  const el = $('props');
  if (devSel === 'start') {
    const l = level();
    el.replaceChildren(section('Start point',
      h('div', { class: 'grid' },
        num('x', l.start[0], (v) => (l.start[0] = v), 1),
        num('y', l.start[1], (v) => (l.start[1] = v), 1),
      ),
      h('p', { class: 'help' }, 'Where the character appears on the device screen. Drag the orange marker to move it.'),
    ));
    return;
  }
  if (devSel) {
    const l = level();
    const { layer, index } = devSel;
    const rc = l.device[layer][index];
    if (!rc) return el.replaceChildren();
    const set = (k: number) => (v: number) => (rc[k] = v);
    el.replaceChildren(section('Device shape',
      select<Layer>('Kind', [['solid', 'Solid (black)'], ['hazard', 'Hazard (red)'], ['goal', 'Goal (purple)']], layer, (v) => {
        l.device[layer].splice(index, 1);
        l.device[v].push(rc as Rect);
        devSel = { layer: v, index: l.device[v].length - 1 };
      }),
      h('div', { class: 'grid' }, num('x0', rc[0], set(0), 1), num('y0', rc[1], set(1), 1), num('x1', rc[2], set(2), 1), num('y1', rc[3], set(3), 1)),
      h('div', { class: 'row' }, btn('Delete', deleteSelection, { cls: 'danger' })),
      h('p', { class: 'help' }, 'Device shapes are drawn on the device screen itself: they never move with the view.'),
    ));
    return;
  }
  if (selObj === null) {
    el.replaceChildren(section('Properties', h('p', { class: 'help' }, 'Click an object in the 3D view (or the list), or a shape on the device, to edit it.')));
    return;
  }
  const o = room().objects[selObj];
  if (!o) return el.replaceChildren();
  const r = room();
  const levelOpts: [number, string][] = [[-1, 'All levels'], ...r.levels.map((l, i) => [i, `Only in ${l.name}`] as [number, string])];
  const levelField = 'level' in o || o.type !== 'nowalk'
    ? select<number>('Exists in', levelOpts, (o as { level?: number }).level ?? -1, (v) => {
        (o as { level?: number }).level = v < 0 ? undefined : v;
      })
    : null;
  const paintColors: ['white' | 'black' | 'red' | 'purple', string][] = [['black', 'Black (solid)'], ['red', 'Red (hazard)'], ['purple', 'Purple (goal)'], ['white', 'White (blocks view only)']];
  let fields: Kid[] = [];
  const n = (label: string, key: string, step = 0.05) =>
    num(label, (o as unknown as Record<string, number>)[key], (v) => ((o as unknown as Record<string, number>)[key] = v), step);
  switch (o.type) {
    case 'box':
      fields = [
        select('Colour', paintColors, o.color, (v) => (o.color = v)),
        levelField,
        h('div', { class: 'grid' }, n('x', 'x'), n('y', 'y'), n('z', 'z'), n('size x', 'sx'), n('size y', 'sy'), n('size z', 'sz')),
      ];
      break;
    case 'paint':
      fields = [
        select('Colour', paintColors, o.color, (v) => (o.color = v)),
        select('Wall', [['north', 'North (−z)'], ['south', 'South (+z)'], ['west', 'West (−x)'], ['east', 'East (+x)']], o.wall, (v) => (o.wall = v)),
        levelField,
        h('div', { class: 'grid' },
          n(o.wall === 'north' || o.wall === 'south' ? 'x from' : 'z from', 'a0'),
          n(o.wall === 'north' || o.wall === 'south' ? 'x to' : 'z to', 'a1'),
          n('y from', 'y0'), n('y to', 'y1'),
          num('layer', o.layer ?? 1, (v) => (o.layer = Math.max(1, Math.round(v))), 1),
        ),
        h('p', { class: 'help' }, 'Paint on a higher layer covers paint below it.'),
      ];
      break;
    case 'glass':
      fields = [
        select('Colour', [['red', 'Red'], ['blue', 'Blue'], ['yellow', 'Yellow']], o.color, (v) => (o.color = v)),
        select('Plane', [['z', 'Faces along z'], ['x', 'Faces along x']], o.facing, (v) => (o.facing = v)),
        levelField,
        h('div', { class: 'grid' },
          n(o.facing === 'z' ? 'z (plane)' : 'x (plane)', 'at'),
          n(o.facing === 'z' ? 'x from' : 'z from', 'a0'),
          n(o.facing === 'z' ? 'x to' : 'z to', 'a1'),
          n('y from', 'y0'), n('y to', 'y1'),
        ),
      ];
      break;
    case 'nowalk':
      fields = [
        h('div', { class: 'grid' }, n('x from', 'x0'), n('z from', 'z0'), n('x to', 'x1'), n('z to', 'z1')),
        h('p', { class: 'help' }, 'A slightly raised floor area the player can’t walk onto.'),
      ];
      break;
  }
  el.replaceChildren(section(`Object #${selObj + 1}: ${describe(o)}`,
    ...fields,
    h('div', { class: 'row' },
      btn('Duplicate (Ctrl+D)', duplicateObject),
      btn('Delete', deleteSelection, { cls: 'danger' }),
    ),
  ));
}

function renderDeviceToolbar() {
  const tb = $('dev-tools');
  const tools: [Tool, string][] = [['select', 'Select'], ['solid', '+ Solid'], ['hazard', '+ Hazard'], ['goal', '+ Goal']];
  tb.replaceChildren(
    ...tools.map(([t, l]) => btn(l, () => { device.tool = t; renderDeviceToolbar(); }, { cls: `${device.tool === t ? 'on' : ''} tool-${t}` })),
  );
  $('dev-title').textContent = `Device layer · ${level().name}`;
}

function renderStartStatus(chk: StartCheck | null) {
  const el = $('dev-status');
  if (!chk) return;
  if (chk.ok) {
    el.textContent = chk.win ? 'Start OK — and it’s already touching the goal.' : 'Start OK from this view.';
    el.className = 'dev-status ok';
  } else {
    el.textContent = `Start refused from this view: ${chk.reason}`;
    el.className = 'dev-status bad';
  }
}

// ---------- Refresh ----------
function rebuildWorld() {
  world = buildWorld(room());
  viewport.setWorld(world, levelI);
  worldDirty = false;
}

function syncSelection() {
  if (selObj !== null && room().objects[selObj]) {
    const o = room().objects[selObj];
    viewport.setSelection(objBounds(o, room()), freeAxes(o));
  } else {
    viewport.setSelection(null);
  }
}

function refresh(_full = true) {
  if (worldDirty || !world) rebuildWorld();
  viewport.setLevel(levelI);
  device.level = level();
  device.sel = devSel;
  version++;
  syncSelection();
  renderLeft();
  renderProps();
  renderDeviceToolbar();
  renderStatus();
}

let lastPreview: { proj: Projection; check: StartCheck } | null = null;
function updatePreview() {
  if (!world) return;
  const p = viewport.pose;
  const key = `${p.x},${p.z},${p.yaw},${p.pitch},${version}`;
  if (key === previewKey) return;
  previewKey = key;
  const l = level();
  const proj = project(world, p, levelI, deviceLayer(l.device));
  const check = checkStart(l.start[0], l.start[1], proj);
  lastPreview = { proj, check };
  device.proj = proj;
  device.check = check;
  renderStartStatus(check);
}

function renderPose() {
  const p = viewport.pose;
  const deg = (r: number) => ((r * 180) / Math.PI).toFixed(1);
  $('vp-pose').textContent = `x ${p.x.toFixed(2)}  z ${p.z.toFixed(2)}  yaw ${deg(p.yaw)}°  pitch ${deg(p.pitch)}°`;
}

// ---------- Toolbar & shortcuts ----------
function setGizmo(m: 'translate' | 'scale') {
  gizmoMode = m;
  viewport.setGizmoMode(m);
  $('btn-move').classList.toggle('on', m === 'translate');
  $('btn-size').classList.toggle('on', m === 'scale');
  syncSelection();
}
function setView(m: 'player' | 'orbit') {
  viewport.setMode(m, room().size[2]);
  $('btn-eye').classList.toggle('on', m === 'player');
  $('btn-orbit').classList.toggle('on', m === 'orbit');
}
function setSnap(on: boolean) {
  snap = on;
  viewport.setSnap(on);
  device.snap = on;
  ($('chk-snap') as HTMLInputElement).checked = on;
}

$('btn-save').onclick = save;
$('btn-save').textContent = DEV ? 'Save' : 'Download';
$('btn-save').title = DEV ? 'Write src/levels.json (Ctrl+S)' : 'Download levels.json (Ctrl+S)';
$('btn-download').onclick = download;
$('btn-import').onclick = importFile;
$('btn-undo').onclick = undo;
$('btn-redo').onclick = redo;
$('btn-eye').onclick = () => setView('player');
$('btn-orbit').onclick = () => setView('orbit');
$('btn-move').onclick = () => setGizmo('translate');
$('btn-size').onclick = () => setGizmo('scale');
$('btn-play-view').onclick = () => playtest(true);
$('btn-play-entry').onclick = () => playtest(false);
($('chk-snap') as HTMLInputElement).onchange = (e) => setSnap((e.target as HTMLInputElement).checked);

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.code === 'KeyS') {
    e.preventDefault();
    save();
    return;
  }
  if (isTyping()) return;
  if (mod && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.code === 'KeyY') { e.preventDefault(); redo(); return; }
  if (mod && e.code === 'KeyD') { e.preventDefault(); duplicateObject(); return; }
  if (mod) return;
  if (e.code === 'Delete' || e.code === 'Backspace') { e.preventDefault(); deleteSelection(); }
  else if (e.code === 'Escape') { selObj = null; devSel = null; device.sel = null; device.tool = 'select'; refresh(false); }
  else if (e.code === 'KeyG') setGizmo('translate');
  else if (e.code === 'KeyR') setGizmo('scale');
  else if (e.code === 'KeyV') setView(viewport.mode === 'player' ? 'orbit' : 'player');
});

window.addEventListener('beforeunload', (e) => {
  if (DEV && snapshot() !== savedJSON) e.preventDefault();
});

// ---------- Boot ----------
async function load() {
  let fileData: GameData;
  if (DEV) {
    fileData = await (await fetch('/__levels')).json();
  } else {
    fileData = (await import('../levels.json')).default as unknown as GameData;
  }
  savedJSON = JSON.stringify(fileData);
  data = fileData;
  const draft = localStorage.getItem(DRAFT_KEY);
  if (draft) {
    try {
      const d = JSON.parse(draft) as GameData;
      if (d?.version === 1 && JSON.stringify(d) !== savedJSON && confirm('Restore your unsaved level-editor changes from last time?')) data = d;
    } catch {
      /* ignore a broken draft */
    }
  }
  history = [snapshot()];
  hIdx = 0;
  viewport.pose = poseFromDeg(room().entry);
  viewport.resize();
  setSnap(true);
  setGizmo('translate');
  setView('player');
  refresh();
}

new ResizeObserver(() => viewport.resize()).observe($('viewport'));

let last = performance.now();
function loop(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (world) {
    viewport.update(dt, world.bounds);
    updatePreview();
    device.draw(now / 1000);
    viewport.render();
    renderPose();
  }
  requestAnimationFrame(loop);
}

load().then(() => requestAnimationFrame(loop));
void lastPreview;
void gizmoMode;
void snap;
