// The editor's 3D viewport: player-eye view or orbiting overview, forgiving object picking,
// hover highlight, ghosts for objects that belong to other levels, and the move/resize gizmo.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { buildWorldMeshes, VIEW_VFOV } from '../scene3d';
import { DEVICE_VFOV, EYE_HEIGHT, type Pose } from '../projection';
import type { World } from '../world';
import type { Bounds } from './objects';

export type ViewMode = 'player' | 'orbit';
export type GizmoMode = 'translate' | 'scale' | 'faces';

export interface ViewportEvents {
  /** Clicked an object (index) or empty space (null). */
  pick(index: number | null): void;
  /** Gizmo moved/resized the selection (live, during the drag). */
  gizmoChange(b: Bounds): void;
  /** Gizmo drag finished. */
  gizmoEnd(): void;
  /** Faces mode: one face of the selection was dragged to `value` along `axis` (live). */
  faceChange(axis: 0 | 1 | 2, side: -1 | 1, value: number): void;
  /** The eye position was moved by double-clicking the floor in the overview. */
  poseMoved(): void;
}

const PICK_RADIUS = 28; // px: clicks this close to an object still select it

export class Viewport {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  playerCam = new THREE.PerspectiveCamera(VIEW_VFOV, 1, 0.03, 200);
  orbitCam = new THREE.PerspectiveCamera(55, 1, 0.05, 500);
  mode: ViewMode = 'player';
  pose: Pose = { x: 0, z: 0, yaw: 0, pitch: 0 };
  private orbit: OrbitControls;
  private gizmo: TransformControls;
  private proxy = new THREE.Object3D();
  private worldGroup = new THREE.Group();
  private levelObjs: { level: number; obj: THREE.Object3D }[] = [];
  private bySrc = new Map<number, THREE.Mesh[]>();
  private selBox = new THREE.Box3Helper(new THREE.Box3(), 0x1c7ed6);
  private hoverBox = new THREE.Box3Helper(new THREE.Box3(), 0x74c0fc);
  private poseMarker = new THREE.Group();
  private poseHelper: THREE.CameraHelper;
  private keys = new Set<string>();
  private down: { x: number; y: number; button: number; looked: boolean } | null = null;
  private hovered = false;
  private selected: number | null = null;
  private hoverIdx: number | null = null;
  private listHover: number | null = null;
  private showGhosts = true;
  private level = 0;
  // Faces mode: a handle on each resizable face; drag one to move just that face.
  private gizmoMode: GizmoMode = 'translate';
  private faceGroup = new THREE.Group();
  private faces: { axis: 0 | 1 | 2; side: -1 | 1; mesh: THREE.Mesh }[] = [];
  private hoverFace = -1;
  private faceDrag: { axis: 0 | 1 | 2; side: -1 | 1; origin: THREE.Vector3; offset: number } | null = null;
  private faceMat = new THREE.MeshBasicMaterial({ color: 0x1c7ed6, depthTest: false, transparent: true });
  private faceHotMat = new THREE.MeshBasicMaterial({ color: 0xff7a00, depthTest: false, transparent: true });

  constructor(private canvas: HTMLCanvasElement, private frameEl: HTMLElement, private ev: ViewportEvents) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene.background = new THREE.Color(0xffffff);
    this.scene.add(this.worldGroup, this.selBox, this.hoverBox, this.proxy, this.faceGroup);
    this.selBox.visible = false;
    this.hoverBox.visible = false;
    this.playerCam.rotation.order = 'YXZ';

    this.orbit = new OrbitControls(this.orbitCam, canvas);
    this.orbit.enabled = false;

    this.gizmo = new TransformControls(this.playerCam, canvas);
    this.gizmo.setSize(0.8);
    this.scene.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = this.mode === 'orbit' && !e.value;
      if (!e.value) this.ev.gizmoEnd();
    });
    this.gizmo.addEventListener('objectChange', () => {
      const p = this.proxy.position;
      const s = this.proxy.scale;
      this.ev.gizmoChange({ center: [p.x, p.y, p.z], size: [s.x, s.y, s.z] });
    });

    // Where the device camera is, for the overview. (CameraHelper must live at the scene root.)
    const cam = new THREE.PerspectiveCamera(DEVICE_VFOV, 4 / 3, 0.05, 0.6);
    this.poseHelper = new THREE.CameraHelper(cam);
    this.poseMarker.add(cam, new THREE.Mesh(new THREE.SphereGeometry(0.06), new THREE.MeshBasicMaterial({ color: 0xff7a00 })));
    this.scene.add(this.poseMarker, this.poseHelper);

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('dblclick', (e) => this.onDouble(e));
    canvas.addEventListener('pointerenter', () => (this.hovered = true));
    canvas.addEventListener('pointerleave', () => {
      this.hovered = false;
      this.setHoverIdx(null);
    });
    window.addEventListener('keydown', (e) => {
      if (isTyping() || e.ctrlKey || e.metaKey || e.altKey) return;
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code) && this.hovered) {
        this.keys.add(e.code);
        e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  setWorld(world: World, level: number) {
    this.worldGroup.clear();
    const built = buildWorldMeshes(world);
    this.worldGroup.add(built.group);
    this.levelObjs = built.levelObjs;
    this.bySrc.clear();
    built.group.traverse((o) => {
      const src = o.userData.src;
      if (o instanceof THREE.Mesh && typeof src === 'number' && src >= 0) {
        if (!this.bySrc.has(src)) this.bySrc.set(src, []);
        this.bySrc.get(src)!.push(o);
      }
    });
    this.setLevel(level);
  }

  /** Objects of the active level are shown normally; objects of other levels become faint ghosts. */
  setLevel(level: number) {
    this.level = level;
    for (const { level: l, obj } of this.levelObjs) {
      const active = l === level;
      obj.visible = active || this.showGhosts;
      obj.userData.ghost = !active;
      if (obj instanceof THREE.Mesh) {
        const m = obj.material as THREE.MeshBasicMaterial;
        if (m.userData.baseOpacity === undefined) m.userData.baseOpacity = { opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite };
        const base = m.userData.baseOpacity;
        m.opacity = active ? base.opacity : 0.15;
        m.transparent = active ? base.transparent : true;
        m.depthWrite = active ? base.depthWrite : false;
        m.needsUpdate = true;
      } else {
        obj.visible = active;
      }
    }
  }

  /** Show or hide the faint objects that belong to the room's other levels. */
  setGhosts(on: boolean) {
    this.showGhosts = on;
    this.setLevel(this.level);
  }

  setMode(mode: ViewMode, roomHeight = 4) {
    this.mode = mode;
    this.orbit.enabled = mode === 'orbit';
    this.gizmo.camera = mode === 'orbit' ? this.orbitCam : this.playerCam;
    this.poseMarker.visible = mode === 'orbit';
    this.poseHelper.visible = mode === 'orbit';
    this.frameEl.style.display = mode === 'player' ? 'block' : 'none';
    if (mode === 'orbit') {
      this.orbit.target.set(this.pose.x, roomHeight * 0.3, this.pose.z);
      this.orbitCam.position.set(this.pose.x + 6, 9, this.pose.z + 8);
      this.orbit.update();
    }
  }

  setGizmoMode(m: GizmoMode) {
    this.gizmoMode = m;
    if (m === 'faces') this.gizmo.detach();
    else this.gizmo.setMode(m);
  }

  setSnap(on: boolean) {
    this.gizmo.setTranslationSnap(on ? 0.05 : null);
    this.gizmo.setScaleSnap(on ? 0.05 : null);
  }

  /** Show the selection box + gizmo (or hide them with null). */
  setSelection(index: number | null, b: Bounds | null, axes?: { move: boolean[]; size: boolean[] }) {
    this.selected = index;
    if (!b) {
      this.selBox.visible = false;
      this.gizmo.detach();
      this.setFaces(null);
      this.refreshHoverBox();
      return;
    }
    const [cx, cy, cz] = b.center;
    const [sx, sy, sz] = b.size;
    this.selBox.box.setFromCenterAndSize(new THREE.Vector3(cx, cy, cz), new THREE.Vector3(sx, sy, sz).addScalar(0.02));
    this.selBox.visible = true;
    if (!this.gizmo.dragging) {
      this.proxy.position.set(cx, cy, cz);
      this.proxy.scale.set(sx, sy, sz);
      this.proxy.updateMatrixWorld();
    }
    if (this.gizmoMode === 'faces') {
      this.gizmo.detach();
      this.setFaces(b, axes?.size ?? [true, true, true]);
      this.refreshHoverBox();
      return;
    }
    this.setFaces(null);
    if (this.gizmo.object !== this.proxy) this.gizmo.attach(this.proxy);
    if (axes) {
      const a = this.gizmo.mode === 'scale' ? axes.size : axes.move;
      this.gizmo.showX = a[0];
      this.gizmo.showY = a[1];
      this.gizmo.showZ = a[2];
    }
    this.refreshHoverBox();
  }

  /** Place a handle on each face that may be resized. */
  private setFaces(b: Bounds | null, free: boolean[] = []) {
    const want: { axis: 0 | 1 | 2; side: -1 | 1 }[] = [];
    if (b) for (const axis of [0, 1, 2] as const) if (free[axis]) want.push({ axis, side: -1 }, { axis, side: 1 });
    if (want.length !== this.faces.length || want.some((w, i) => w.axis !== this.faces[i].axis || w.side !== this.faces[i].side)) {
      this.faceGroup.clear();
      this.faces = want.map((w) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.faceMat);
        mesh.renderOrder = 999;
        this.faceGroup.add(mesh);
        return { ...w, mesh };
      });
      this.hoverFace = -1;
    }
    if (!b) return;
    for (const f of this.faces) {
      const p = new THREE.Vector3(...b.center);
      p.setComponent(f.axis, b.center[f.axis] + (f.side * b.size[f.axis]) / 2);
      f.mesh.position.copy(p);
    }
  }

  private setHoverFace(i: number) {
    if (i === this.hoverFace) return;
    this.hoverFace = i;
    this.faces.forEach((f, j) => (f.mesh.material = j === i ? this.faceHotMat : this.faceMat));
    this.canvas.style.cursor = i >= 0 ? 'grab' : '';
  }

  /** The face handle under the pointer (within a few pixels), or -1. */
  private faceAt(cx: number, cy: number): number {
    const r = this.canvas.getBoundingClientRect();
    let best = -1;
    let bestD = 14;
    this.faces.forEach((f, i) => {
      const v = f.mesh.position.clone().project(this.activeCam);
      if (v.z > 1) return;
      const d = Math.hypot(((v.x + 1) / 2) * r.width - (cx - r.left), ((1 - v.y) / 2) * r.height - (cy - r.top));
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  /** Position along the face's axis line closest to the pointer ray. */
  private axisParam(origin: THREE.Vector3, axis: 0 | 1 | 2, cx: number, cy: number): number | null {
    const ray = this.rayAt(cx, cy).ray;
    const d = new THREE.Vector3().setComponent(axis, 1);
    const w0 = origin.clone().sub(ray.origin);
    const b = d.dot(ray.direction);
    const denom = 1 - b * b;
    if (denom < 1e-4) return null; // looking straight along the axis
    const t = (b * ray.direction.dot(w0) - d.dot(w0)) / denom;
    return origin.getComponent(axis) + t;
  }

  /** Highlight an object because the mouse is over it in the object list. */
  setListHover(index: number | null) {
    this.listHover = index;
    this.refreshHoverBox();
  }

  get dragging() {
    return this.gizmo.dragging || this.faceDrag !== null;
  }

  resize() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    this.renderer.setSize(r.width, r.height, false);
    for (const c of [this.playerCam, this.orbitCam]) {
      c.aspect = r.width / r.height;
      c.updateProjectionMatrix();
    }
    const k = Math.tan(((DEVICE_VFOV / 2) * Math.PI) / 180) / Math.tan(((VIEW_VFOV / 2) * Math.PI) / 180);
    const fh = r.height * k;
    const fw = (fh * 4) / 3;
    Object.assign(this.frameEl.style, {
      left: `${(r.width - fw) / 2}px`,
      top: `${(r.height - fh) / 2}px`,
      width: `${fw}px`,
      height: `${fh}px`,
    });
  }

  /** Advance camera movement. */
  update(dt: number, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }) {
    const k = this.keys;
    const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const str = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    if (fwd || str) {
      const speed = 2.6 * dt;
      let fx: number, fz: number;
      if (this.mode === 'orbit') {
        // In the overview, walk relative to the overview camera's facing.
        const d = new THREE.Vector3();
        this.orbitCam.getWorldDirection(d);
        const a = Math.atan2(-d.x, -d.z);
        fx = Math.sin(a);
        fz = Math.cos(a);
      } else {
        fx = Math.sin(this.pose.yaw);
        fz = Math.cos(this.pose.yaw);
      }
      const len = Math.hypot(fwd, str);
      this.pose.x += ((-fx * fwd + fz * str) / len) * speed;
      this.pose.z += ((-fz * fwd - fx * str) / len) * speed;
      this.pose.x = Math.max(bounds.minX + 0.05, Math.min(bounds.maxX - 0.05, this.pose.x));
      this.pose.z = Math.max(bounds.minZ + 0.05, Math.min(bounds.maxZ - 0.05, this.pose.z));
    }
    this.playerCam.position.set(this.pose.x, EYE_HEIGHT, this.pose.z);
    this.playerCam.rotation.set(this.pose.pitch, this.pose.yaw, 0);
    this.poseMarker.position.copy(this.playerCam.position);
    this.poseMarker.rotation.set(this.pose.pitch, this.pose.yaw, 0, 'YXZ');
  }

  render() {
    // Face handles keep a constant size on screen.
    const cam = this.activeCam;
    for (const f of this.faces) f.mesh.scale.setScalar(f.mesh.position.distanceTo(cam.position) * 0.022);
    this.renderer.render(this.scene, this.activeCam);
  }

  private get activeCam() {
    return this.mode === 'orbit' ? this.orbitCam : this.playerCam;
  }

  // ---------- Pointer handling ----------
  private onDown(e: PointerEvent) {
    // Let the gizmo take the drag when the pointer is over one of its handles.
    if (e.button === 0 && this.gizmo.axis !== null) return;
    if (e.button === 0 && this.hoverFace >= 0) {
      const f = this.faces[this.hoverFace];
      const origin = f.mesh.position.clone();
      const t = this.axisParam(origin, f.axis, e.clientX, e.clientY);
      this.faceDrag = { axis: f.axis, side: f.side, origin, offset: t === null ? 0 : origin.getComponent(f.axis) - t };
      this.canvas.setPointerCapture(e.pointerId);
      this.canvas.style.cursor = 'grabbing';
      this.orbit.enabled = false;
      return;
    }
    this.down = { x: e.clientX, y: e.clientY, button: e.button, looked: false };
    if (this.mode === 'player' && (e.button === 0 || e.button === 2)) this.canvas.setPointerCapture(e.pointerId);
  }

  private onMove(e: PointerEvent) {
    const fd = this.faceDrag;
    if (fd) {
      const t = this.axisParam(fd.origin, fd.axis, e.clientX, e.clientY);
      if (t !== null) this.ev.faceChange(fd.axis, fd.side, t + fd.offset);
      return;
    }
    const d = this.down;
    if (d && this.mode === 'player' && !this.gizmo.dragging) {
      if (!d.looked && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.looked = true;
      if (d.looked) {
        this.pose.yaw -= e.movementX * 0.004;
        this.pose.pitch = Math.max(-1.45, Math.min(1.45, this.pose.pitch - e.movementY * 0.004));
      }
      return;
    }
    if (d && this.mode === 'orbit' && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.looked = true;
    if (!d && !this.gizmo.dragging) {
      const fi = this.faceAt(e.clientX, e.clientY);
      this.setHoverFace(fi);
      this.setHoverIdx(this.gizmo.axis !== null || fi >= 0 ? null : this.pickAt(e.clientX, e.clientY));
    }
  }

  private onUp(e: PointerEvent) {
    if (this.faceDrag) {
      this.faceDrag = null;
      this.orbit.enabled = this.mode === 'orbit';
      this.canvas.style.cursor = this.hoverFace >= 0 ? 'grab' : '';
      this.ev.gizmoEnd();
      return;
    }
    const d = this.down;
    this.down = null;
    if (!d || d.looked || d.button !== 0 || this.gizmo.dragging) return;
    this.ev.pick(this.pickAt(e.clientX, e.clientY));
  }

  private onDouble(e: MouseEvent) {
    if (this.mode !== 'orbit') return;
    // Double-click the floor in the overview to stand there.
    const ray = this.rayAt(e.clientX, e.clientY);
    const p = new THREE.Vector3();
    if (ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p)) {
      this.pose.x = p.x;
      this.pose.z = p.z;
      this.ev.poseMoved();
    }
  }

  private rayAt(cx: number, cy: number) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.activeCam);
    return ray;
  }

  /**
   * What object is at this point? A direct hit wins; otherwise the object whose on-screen
   * outline is clearly the nearest within PICK_RADIUS pixels.
   */
  pickAt(cx: number, cy: number): number | null {
    const hits = this.rayAt(cx, cy)
      .intersectObject(this.worldGroup, true)
      .filter((h) => h.object instanceof THREE.Mesh && h.object.visible && !h.object.userData.ghost);
    const direct: number = hits[0]?.object.userData.src ?? -1;
    if (direct >= 0) return direct;

    const r = this.canvas.getBoundingClientRect();
    const px = cx - r.left;
    const py = cy - r.top;
    const cam = this.activeCam;
    const cands: { src: number; dist: number; area: number }[] = [];
    const v = new THREE.Vector3();
    for (const [src, meshes] of this.bySrc) {
      if (meshes.every((m) => m.userData.ghost)) continue;
      const box = new THREE.Box3();
      for (const m of meshes) box.expandByObject(m);
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      let behind = false;
      for (let i = 0; i < 8; i++) {
        v.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(cam);
        if (v.z > 1) behind = true;
        const sx = ((v.x + 1) / 2) * r.width;
        const sy = ((1 - v.y) / 2) * r.height;
        minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
        minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
      }
      if (behind) continue;
      const dx = Math.max(minX - px, 0, px - maxX);
      const dy = Math.max(minY - py, 0, py - maxY);
      const dist = Math.hypot(dx, dy);
      if (dist <= PICK_RADIUS) cands.push({ src, dist, area: (maxX - minX) * (maxY - minY) });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => a.dist - b.dist || a.area - b.area);
    const [best, next] = cands;
    // Only guess when the nearest object is clearly nearer than the runner-up
    // (if the click is inside both outlines, the smaller one wins).
    if (next && next.dist - best.dist < 8 && !(best.dist === 0 && next.dist === 0)) return null;
    return best.src;
  }

  private setHoverIdx(i: number | null) {
    if (i === this.hoverIdx) return;
    this.hoverIdx = i;
    if (this.hoverFace < 0) this.canvas.style.cursor = i !== null ? 'pointer' : '';
    this.refreshHoverBox();
  }

  private refreshHoverBox() {
    const i = this.listHover ?? this.hoverIdx;
    const meshes = i !== null && i !== this.selected ? this.bySrc.get(i) : undefined;
    if (!meshes) {
      this.hoverBox.visible = false;
      return;
    }
    const box = new THREE.Box3();
    for (const m of meshes) box.expandByObject(m);
    box.expandByScalar(0.015);
    this.hoverBox.box.copy(box);
    this.hoverBox.visible = true;
  }
}

export function isTyping(): boolean {
  const el = document.activeElement;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
}
