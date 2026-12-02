// The editor's 3D viewport: player-eye view or orbiting overview, object picking and gizmos.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { buildWorldMeshes, VIEW_VFOV } from '../scene3d';
import { DEVICE_VFOV, EYE_HEIGHT, type Pose } from '../projection';
import type { World } from '../world';
import type { Bounds, V3 } from './objects';

export type ViewMode = 'player' | 'orbit';

export interface ViewportEvents {
  /** Clicked an object (index) or empty space (null). */
  pick(index: number | null): void;
  /** Gizmo moved/resized the selection (live, during the drag). */
  gizmoChange(b: Bounds): void;
  /** Gizmo drag finished. */
  gizmoEnd(): void;
}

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
  private selBox = new THREE.Box3Helper(new THREE.Box3(), 0x00a2ff);
  private poseMarker: THREE.Group;
  private poseHelper: THREE.CameraHelper;
  private keys = new Set<string>();
  private looking = false;
  private downAt: [number, number] | null = null;
  private w = 1;
  private h = 1;
  private hovered = false;

  constructor(private canvas: HTMLCanvasElement, private frameEl: HTMLElement, private ev: ViewportEvents) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene.background = new THREE.Color(0xffffff);
    this.scene.add(this.worldGroup, this.selBox, this.proxy);
    this.selBox.visible = false;
    this.playerCam.rotation.order = 'YXZ';

    this.orbit = new OrbitControls(this.orbitCam, canvas);
    this.orbit.enabled = false;
    this.orbit.enableDamping = false;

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

    // A little frustum showing where the device camera is, for the overview.
    this.poseMarker = new THREE.Group();
    const cam = new THREE.PerspectiveCamera(DEVICE_VFOV, 4 / 3, 0.05, 0.6);
    // CameraHelper copies the camera's world matrix, so it must live at the scene root.
    this.poseHelper = new THREE.CameraHelper(cam);
    this.poseMarker.add(cam);
    this.scene.add(this.poseHelper);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.06), new THREE.MeshBasicMaterial({ color: 0xff7a00 }));
    this.poseMarker.add(eye);
    this.scene.add(this.poseMarker);

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    window.addEventListener('pointermove', (e) => this.onMove(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('pointerenter', () => (this.hovered = true));
    canvas.addEventListener('pointerleave', () => (this.hovered = false));
    window.addEventListener('keydown', (e) => {
      if (isTyping()) return;
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE'].includes(e.code) && !e.ctrlKey && !e.metaKey) this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  setWorld(world: World, level: number) {
    this.worldGroup.clear();
    const built = buildWorldMeshes(world);
    this.worldGroup.add(built.group);
    this.levelObjs = built.levelObjs;
    this.setLevel(level);
  }

  setLevel(level: number) {
    for (const m of this.levelObjs) m.obj.visible = m.level === level;
  }

  setMode(mode: ViewMode, roomCenterY = 2) {
    this.mode = mode;
    this.orbit.enabled = mode === 'orbit';
    this.gizmo.camera = mode === 'orbit' ? this.orbitCam : this.playerCam;
    this.poseMarker.visible = mode === 'orbit';
    this.poseHelper.visible = mode === 'orbit';
    this.frameEl.style.display = mode === 'player' ? 'block' : 'none';
    if (mode === 'orbit') {
      this.orbit.target.set(this.pose.x, roomCenterY * 0.5, this.pose.z);
      this.orbitCam.position.set(this.pose.x + 6, 9, this.pose.z + 8);
      this.orbit.update();
    }
  }

  setGizmoMode(m: 'translate' | 'scale') {
    this.gizmo.setMode(m);
  }

  setSnap(on: boolean) {
    this.gizmo.setTranslationSnap(on ? 0.05 : null);
    this.gizmo.setScaleSnap(on ? 0.05 : null);
  }

  /** Show the selection box + gizmo (or hide them with null). */
  setSelection(b: Bounds | null, axes?: { move: boolean[]; size: boolean[] }) {
    if (!b) {
      this.selBox.visible = false;
      this.gizmo.detach();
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
    if (this.gizmo.object !== this.proxy) this.gizmo.attach(this.proxy);
    if (axes) {
      const a = this.gizmo.mode === 'scale' ? axes.size : axes.move;
      this.gizmo.showX = a[0];
      this.gizmo.showY = a[1];
      this.gizmo.showZ = a[2];
    }
  }

  get dragging() {
    return this.gizmo.dragging;
  }

  resize() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    this.w = r.width;
    this.h = r.height;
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

  /** Advance camera movement; returns true if the pose changed. */
  update(dt: number, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }): boolean {
    let changed = false;
    const fwd = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const str = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    if ((fwd || str) && (this.hovered || this.looking)) {
      const speed = 2.6 * dt;
      const sy = Math.sin(this.pose.yaw);
      const cy = Math.cos(this.pose.yaw);
      const len = Math.hypot(fwd, str);
      this.pose.x += ((-sy * fwd + cy * str) / len) * speed;
      this.pose.z += ((-cy * fwd - sy * str) / len) * speed;
      this.pose.x = Math.max(bounds.minX + 0.05, Math.min(bounds.maxX - 0.05, this.pose.x));
      this.pose.z = Math.max(bounds.minZ + 0.05, Math.min(bounds.maxZ - 0.05, this.pose.z));
      changed = true;
    }
    this.playerCam.position.set(this.pose.x, EYE_HEIGHT, this.pose.z);
    this.playerCam.rotation.set(this.pose.pitch, this.pose.yaw, 0);
    this.poseMarker.position.copy(this.playerCam.position);
    this.poseMarker.rotation.set(this.pose.pitch, this.pose.yaw, 0, 'YXZ');
    return changed;
  }

  render() {
    this.renderer.render(this.scene, this.mode === 'orbit' ? this.orbitCam : this.playerCam);
  }

  private onDown(e: PointerEvent) {
    if (e.button === 2 && this.mode === 'player') {
      this.looking = true;
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button === 0) this.downAt = [e.clientX, e.clientY];
  }

  private onMove(e: PointerEvent) {
    if (this.looking) {
      this.pose.yaw -= e.movementX * 0.004;
      this.pose.pitch = Math.max(-1.45, Math.min(1.45, this.pose.pitch - e.movementY * 0.004));
    }
  }

  private onUp(e: PointerEvent) {
    if (e.button === 2) this.looking = false;
    if (e.button !== 0 || !this.downAt) return;
    const moved = Math.hypot(e.clientX - this.downAt[0], e.clientY - this.downAt[1]);
    this.downAt = null;
    if (moved > 4 || this.gizmo.dragging || this.gizmo.axis !== null) return;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.mode === 'orbit' ? this.orbitCam : this.playerCam);
    const hits = ray.intersectObject(this.worldGroup, true).filter((h) => h.object.visible && h.object instanceof THREE.Mesh);
    const src: number = hits[0]?.object.userData.src ?? -1;
    this.ev.pick(src >= 0 ? src : null);
  }

  get size(): V3 {
    return [this.w, this.h, 0];
  }
}

export function isTyping(): boolean {
  const el = document.activeElement;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
}
