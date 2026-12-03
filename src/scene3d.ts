import * as THREE from 'three';
import type { Surface, World } from './world';
import { DEVICE_VFOV, EYE_HEIGHT, type Pose } from './projection';

export const VIEW_VFOV = 75; // wider than the device, so the capture frame fits inside the 3D view

// Where the device sits when held in the hand (camera space).
const HAND_POS = new THREE.Vector3(0.33, -0.24, -0.6);
const HAND_ROT = new THREE.Euler(0.12, -0.32, 0.02);

const PAINT_COLORS: Record<string, number> = { black: 0x141414, red: 0xd8303a, purple: 0x8a3ffc };
const GLASS_COLORS: Record<string, number> = { red: 0xff2a3a, blue: 0x2f63ff, yellow: 0xffd000 };

function surfaceGeometry(s: Surface): THREE.BufferGeometry {
  const pos: number[] = [];
  for (let i = 1; i + 1 < s.pts.length; i++) {
    for (const p of [s.pts[0], s.pts[i], s.pts[i + 1]]) pos.push(p.x, p.y, p.z);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

export interface WorldMeshes {
  group: THREE.Group;
  /** Objects that only exist in one level (toggle visibility with the active level). */
  levelObjs: { level: number; obj: THREE.Object3D }[];
}

/** Three.js meshes for a world. Each mesh has userData.src = index of its source room object. */
export function buildWorldMeshes(world: World): WorldMeshes {
  const group = new THREE.Group();
  const levelObjs: WorldMeshes['levelObjs'] = [];
  const lineMat = new THREE.LineBasicMaterial({ color: 0xc4c4c4 });
  for (const s of world.surfaces) {
    const g = surfaceGeometry(s);
    let mat: THREE.Material;
    if (s.glass) {
      mat = new THREE.MeshBasicMaterial({
        color: GLASS_COLORS[s.glass],
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    } else if (s.paint === 'white') {
      // Pushed back a hair so the outline lines on its edges never flicker against it.
      const v = s.shade ?? 1;
      mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(v, v, v), polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    } else {
      // Paint already sits a few millimetres off its wall, so it needs no depth bias (a slope-scaled
      // bias made it poke through nearby objects at grazing angles).
      mat = new THREE.MeshBasicMaterial({ color: PAINT_COLORS[s.paint!] });
    }
    const mesh = new THREE.Mesh(g, mat);
    mesh.userData.src = s.src;
    if (s.glass) mesh.renderOrder = 1;
    group.add(mesh);
    if (s.level !== undefined) levelObjs.push({ level: s.level, obj: mesh });
    if (s.outline) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...s.pts, s.pts[0]]), lineMat);
      group.add(line);
      if (s.level !== undefined) levelObjs.push({ level: s.level, obj: line });
    }
  }
  return { group, levelObjs };
}

export class Scene3D {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(VIEW_VFOV, 1, 0.03, 200);
  hudScene = new THREE.Scene();
  hudCamera = new THREE.PerspectiveCamera(VIEW_VFOV, 1, 0.01, 10);
  device = new THREE.Group();
  deviceScreen: THREE.Mesh;
  deviceBody: THREE.Mesh;
  previewCanvas: HTMLCanvasElement;
  previewTexture: THREE.CanvasTexture;
  private worldGroup = new THREE.Group();
  private levelMeshes: { level: number; obj: THREE.Object3D }[] = [];
  world: World | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.autoClear = false;
    this.scene.background = new THREE.Color(0xffffff);
    this.scene.add(this.worldGroup);
    this.camera.rotation.order = 'YXZ';

    // The handheld device.
    this.previewCanvas = document.createElement('canvas');
    this.previewCanvas.width = 1024;
    this.previewCanvas.height = 768;
    this.previewTexture = new THREE.CanvasTexture(this.previewCanvas);
    this.previewTexture.colorSpace = THREE.SRGBColorSpace;
    this.previewTexture.anisotropy = 4;

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x2a2b31, roughness: 0.55, metalness: 0.1 });
    this.deviceBody = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.215, 0.03), bodyMat);
    this.device.add(this.deviceBody);
    this.deviceScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.24, 0.18),
      new THREE.MeshBasicMaterial({ map: this.previewTexture, toneMapped: false }),
    );
    this.deviceScreen.position.set(0, 0.004, 0.0155);
    this.device.add(this.deviceScreen);
    // A little lens bump on top, so it reads as a camera.
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.018, 0.018, 0.02, 24),
      new THREE.MeshStandardMaterial({ color: 0x111114, roughness: 0.2 }),
    );
    lens.position.set(0.11, 0.1075 + 0.006, 0);
    this.device.add(lens);
    this.device.position.copy(HAND_POS);
    this.device.rotation.copy(HAND_ROT);
    this.hudScene.add(this.device);
    this.hudScene.add(new THREE.HemisphereLight(0xffffff, 0x888888, 2.2));
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(-1, 2, 1);
    this.hudScene.add(key);
  }

  setWorld(world: World) {
    this.world = world;
    this.worldGroup.clear();
    const built = buildWorldMeshes(world);
    this.worldGroup.add(built.group);
    this.levelMeshes = built.levelObjs;
  }

  setLevel(level: number) {
    for (const m of this.levelMeshes) m.obj.visible = m.level === level;
  }

  resize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.hudCamera.aspect = w / h;
    this.hudCamera.updateProjectionMatrix();
  }

  render(pose: Pose, showDevice: boolean) {
    this.camera.position.set(pose.x, EYE_HEIGHT, pose.z);
    this.camera.rotation.set(pose.pitch, pose.yaw, 0);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    if (showDevice) {
      this.renderer.clearDepth();
      this.renderer.render(this.hudScene, this.hudCamera);
    }
  }

  /** Where the device screen currently is, in CSS pixels of a w x h viewport. */
  deviceScreenRect(w: number, h: number) {
    this.device.updateMatrixWorld(true);
    const xs: number[] = [];
    const ys: number[] = [];
    for (const [x, y] of [[-0.12, -0.09], [0.12, -0.09], [0.12, 0.09], [-0.12, 0.09]]) {
      const v = new THREE.Vector3(x, y, 0).applyMatrix4(this.deviceScreen.matrixWorld).project(this.hudCamera);
      xs.push(((v.x + 1) / 2) * w);
      ys.push(((1 - v.y) / 2) * h);
    }
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
  }

  /** The device camera's 4:3 capture frame inside the 3D view, in CSS pixels. */
  captureFrame(w: number, h: number) {
    const k = Math.tan(((DEVICE_VFOV / 2) * Math.PI) / 180) / Math.tan(((VIEW_VFOV / 2) * Math.PI) / 180);
    const fh = h * k;
    const fw = (fh * 4) / 3;
    return { left: (w - fw) / 2, top: (h - fh) / 2, width: fw, height: fh };
  }

  /**
   * Raise the device from the hand (t = 0) to the eyes (t = 1). At t = 1 its screen exactly covers
   * the centred 4:3 letterbox whose height is `lbFrac` of the window, so the crisp 2D view can take
   * over seamlessly.
   */
  setDeviceLift(t: number, lbFrac: number) {
    const k = Math.min(1, Math.max(0, t));
    const d = 0.18 / (2 * lbFrac * Math.tan(((VIEW_VFOV / 2) * Math.PI) / 180));
    const eye = new THREE.Vector3(0, -0.004, -d - 0.0155);
    this.device.position.lerpVectors(HAND_POS, eye, k);
    // A slight arc so it swings up rather than sliding.
    this.device.position.y -= Math.sin(k * Math.PI) * 0.035;
    this.device.position.x += Math.sin(k * Math.PI) * 0.02;
    const s = 1 - k;
    this.device.rotation.set(HAND_ROT.x * s + Math.sin(k * Math.PI) * 0.12, HAND_ROT.y * s, HAND_ROT.z * s);
  }

  setDeviceFlash(on: boolean) {
    (this.deviceBody.material as THREE.MeshStandardMaterial).emissive.setHex(on ? 0xc0101a : 0x000000);
  }
}

/** Move in the XZ plane with simple circle-vs-AABB collision against the room. */
export function movePlayer(world: World, pose: Pose, dx: number, dz: number) {
  const r = 0.3;
  let x = pose.x + dx;
  let z = pose.z + dz;
  const b = world.bounds;
  for (const c of world.colliders) {
    const minX = c.minX - r, maxX = c.maxX + r, minZ = c.minZ - r, maxZ = c.maxZ + r;
    if (x > minX && x < maxX && z > minZ && z < maxZ) {
      const pushes = [
        [x - minX, minX, null],
        [maxX - x, maxX, null],
        [z - minZ, null, minZ],
        [maxZ - z, null, maxZ],
      ] as const;
      let best: (typeof pushes)[number] = pushes[0];
      for (const p of pushes) if (p[0] < best[0]) best = p;
      if (best[1] !== null) x = best[1];
      else z = best[2]!;
    }
  }
  pose.x = Math.max(b.minX + r, Math.min(b.maxX - r, x));
  pose.z = Math.max(b.minZ + r, Math.min(b.maxZ - r, z));
}
