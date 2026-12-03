/**
 * three.js scene of the 3D tank (imperative, no React). three is loaded by the caller with a dynamic import, so the
 * library is only downloaded when the "Vue 3D" tab is opened. Geometry comes from core/tank3d.ts (placements in metres).
 *
 * Convention: a point at angle a, radius r, height y is (r·cos a, y, −r·sin a).
 * Performance: shared materials, one mesh per part, pixel ratio ≤ 2, rendering stops when the tab is hidden.
 */
import type * as THREE from 'three';
import type { Element3D, Model, PartStatus, Placement } from '../../core';
import { placeCenter } from '../../core';
import type { StageKey } from '../../core';

type ThreeLib = typeof THREE;
export const STAGE_COLOR: Record<StageKey, string> = { cutting: '#6d7fe3', bevelling: '#8e6de3', bending: '#4a9ee8', assembly: '#b8891c', welding: '#159aa6', ndt: '#c64f9a', painting: '#4caf6d' };

interface Item {
  el: Element3D;
  group: THREE.Group;
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
  /** own material (one colour per part) */
  mat: THREE.MeshStandardMaterial;
  color: string;
  status: PartStatus;
  /** delivered share of a partly delivered part */
  frac: number;
  /** performance.now() of the arrival, null when not arriving */
  arrive: number | null;
  /** outward direction used by the arrival slide, and the distance */
  dir: THREE.Vector3;
  dist: number;
  stage: StageKey | null;
  /** the part shows as complete for the chosen stage filter */
  filtered: boolean;
  /** expected position (scene metres) and the dashed line from the origin */
  xyz: [number, number, number];
  dash: THREE.Line;
}
export interface LabelPos {
  id: string;
  text: string;
  x: number;
  y: number;
  kind: 'info' | 'miss';
}
export type ViewPreset = 'front' | 'top' | 'side' | 'iso';
export interface SceneOptions {
  reducedMotion: boolean;
  onLabels?: (l: LabelPos[]) => void;
  onUserMove?: () => void;
  /** pointer over a part (part id) or away from all (null); x,y relative to the scene */
  onHover?: (partId: string | null, x: number, y: number) => void;
  onPick?: (partId: string) => void;
}

const ARRIVE_MS = 1300;
const FLASH_MS = 2600;
const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

export class TankScene {
  private T: ThreeLib;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: import('three/examples/jsm/controls/OrbitControls.js').OrbitControls;
  private root: THREE.Group;
  private items: Item[] = [];
  private raf = 0;
  private disposed = false;
  private ro: ResizeObserver;
  private geos = new Map<string, THREE.BufferGeometry>();
  private labelIds = new Set<string>();
  private lastLabels = 0;
  private cutPlane: THREE.Plane;
  private cutOn = false;
  private radius = 6;
  private height = 6;
  private mats: {
    steel: THREE.MeshStandardMaterial;
    ghost: THREE.LineBasicMaterial;
    accent: THREE.LineBasicMaterial;
    stage: Map<string, THREE.MeshStandardMaterial>;
    edge: THREE.LineBasicMaterial;
    miss: THREE.MeshStandardMaterial;
    missEdge: THREE.LineBasicMaterial;
    soon: THREE.LineBasicMaterial;
    dash: THREE.LineDashedMaterial;
  };
  private autoRotate = false;
  private marks = true;
  private isolate = false;
  private highlight: string | null = null;
  private labelText = new Map<string, string>();
  private marksGroup: THREE.Group;
  private gizmo: { scene: THREE.Scene; cam: THREE.PerspectiveCamera };
  private tween: { from: THREE.Vector3; to: THREE.Vector3; tFrom: THREE.Vector3; tTo: THREE.Vector3; t0: number; ms: number } | null = null;
  private home = { pos: null as THREE.Vector3 | null, target: null as THREE.Vector3 | null, d: 20 };
  private raycaster: THREE.Raycaster;
  private pointer = { x: 0, y: 0, moved: false, down: 0, lastHover: 0, hover: null as string | null };
  private cleanups: (() => void)[] = [];

  constructor(
    T: ThreeLib,
    OrbitControls: typeof import('three/examples/jsm/controls/OrbitControls.js').OrbitControls,
    private host: HTMLElement,
    private opts: SceneOptions,
  ) {
    this.T = T;
    const w = host.clientWidth || 800;
    const h = host.clientHeight || 500;
    this.renderer = new T.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'default' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.setClearColor(0x0b0f2c, 1);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = T.PCFSoftShadowMap;
    this.renderer.localClippingEnabled = true;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    host.appendChild(this.renderer.domElement);

    this.scene = new T.Scene();
    this.scene.background = new T.Color(0x0b0f2c);
    this.scene.fog = new T.Fog(0x0b0f2c, 40, 220);
    this.camera = new T.PerspectiveCamera(42, w / h, 0.1, 600);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.addEventListener('start', () => {
      if (this.autoRotate) this.setAutoRotate(false);
      this.opts.onUserMove?.();
    });

    this.scene.add(new T.HemisphereLight(0xaab4ff, 0x0b0f2c, 0.75));
    const sun = new T.DirectionalLight(0xffffff, 1.15);
    sun.position.set(18, 30, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0008;
    sun.shadow.normalBias = 0.05;
    sun.shadow.camera.left = -40;
    sun.shadow.camera.right = 40;
    sun.shadow.camera.top = 40;
    sun.shadow.camera.bottom = -40;
    this.scene.add(sun);
    const rim = new T.PointLight(0xef4430, 0.7, 120);
    rim.position.set(-16, 4, -12);
    this.scene.add(rim);

    this.cutPlane = new T.Plane(new T.Vector3(-1, 0, 0), 0);
    this.mats = {
      steel: new T.MeshStandardMaterial({ color: 0xb4bfd9, metalness: 0.12, roughness: 0.55, side: T.DoubleSide }),
      ghost: new T.LineBasicMaterial({ color: 0x8fa0ff, transparent: true, opacity: 0.75 }),
      accent: new T.LineBasicMaterial({ color: 0xef4430 }),
      stage: new Map(),
      edge: new T.LineBasicMaterial({ color: 0x05071a, transparent: true, opacity: 0.55 }),
      miss: new T.MeshStandardMaterial({ color: 0xef4444, emissive: 0xb91c1c, emissiveIntensity: 0.35, transparent: true, opacity: 0.25, depthWrite: false, side: T.DoubleSide }),
      missEdge: new T.LineBasicMaterial({ color: 0xff5a5a }),
      soon: new T.LineBasicMaterial({ color: 0x8b93b5, transparent: true, opacity: 0.28 }),
      dash: new T.LineDashedMaterial({ color: 0xff6b6b, dashSize: 0.5, gapSize: 0.35, transparent: true, opacity: 0.85 }),
    };
    this.root = new T.Group();
    this.scene.add(this.root);
    this.marksGroup = new T.Group();
    this.scene.add(this.marksGroup);

    // small orientation gizmo drawn in a corner (follows the camera rotation)
    const gs = new T.Scene();
    const axis = (to: [number, number, number], color: number, text: string) => {
      const g = new T.BufferGeometry().setFromPoints([new T.Vector3(0, 0, 0), new T.Vector3(...to)]);
      gs.add(new T.Line(g, new T.LineBasicMaterial({ color })));
      const sp = this.textSprite(text, '#' + color.toString(16).padStart(6, '0'), 0.55);
      sp.position.set(to[0] * 1.3, to[1] * 1.3, to[2] * 1.3);
      gs.add(sp);
    };
    axis([1, 0, 0], 0xef4444, 'X');
    axis([0, 1, 0], 0x22c55e, 'Y');
    axis([0, 0, 1], 0x3b82f6, 'Z');
    this.gizmo = { scene: gs, cam: new T.PerspectiveCamera(40, 1, 0.1, 20) };
    this.raycaster = new T.Raycaster();

    const el = this.renderer.domElement;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      this.pointer.x = e.clientX - r.left;
      this.pointer.y = e.clientY - r.top;
      this.pointer.moved = true;
    };
    let dx = 0;
    let dy = 0;
    const down = (e: PointerEvent) => {
      this.pointer.down = performance.now();
      dx = e.clientX;
      dy = e.clientY;
    };
    const up = (e: PointerEvent) => {
      if (performance.now() - this.pointer.down > 450 || Math.hypot(e.clientX - dx, e.clientY - dy) > 5) return;
      const r = el.getBoundingClientRect();
      const id = this.pick(e.clientX - r.left, e.clientY - r.top);
      if (id) this.opts.onPick?.(id);
    };
    const leave = () => this.opts.onHover?.(null, 0, 0);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointerleave', leave);
    this.cleanups.push(() => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointerleave', leave);
    });

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  private resize() {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- model
  private geo(key: string, make: () => THREE.BufferGeometry) {
    let g = this.geos.get(key);
    if (!g) {
      g = make();
      this.geos.set(key, g);
    }
    return g;
  }
  private seg(a0: number, a1: number) {
    return Math.max(3, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 48));
  }

  /** Builds the geometry of one element; returns the mesh (placed in its group) and the outward direction. */
  private build(el: Element3D): { mesh: THREE.Mesh; dir: THREE.Vector3; dist: number } {
    const T = this.T;
    const p: Placement = el.place;
    const R = this.radius;
    const q = (n: number) => Math.round(n * 1000) / 1000;
    let g: THREE.BufferGeometry;
    let dir = new T.Vector3(0, 1, 0);
    let dist = this.height * 0.5 + 2;
    const mesh = (geom: THREE.BufferGeometry) => new T.Mesh(geom, this.mats.steel);
    switch (p.shape) {
      case 'sector': {
        const s = this.seg(p.a0, p.a1);
        g = new T.RingGeometry(Math.max(p.r0, 0.0001), p.r1, s, 1, p.a0, p.a1 - p.a0);
        if (p.r0 <= 0.001) g = new T.CircleGeometry(p.r1, s, p.a0, p.a1 - p.a0);
        g.rotateX(-Math.PI / 2);
        g.translate(0, p.y, 0);
        dir = new T.Vector3(0, 1, 0);
        dist = this.height * 0.4 + 2;
        return { mesh: mesh(g), dir, dist };
      }
      case 'wall': {
        g = this.geo(`wall:${q(p.r)}:${q(p.y1 - p.y0)}:${q(p.a1 - p.a0)}:${q(p.a0)}:${q(p.y0)}`, () => {
          const c = new T.CylinderGeometry(p.r, p.r, p.y1 - p.y0, this.seg(p.a0, p.a1), 1, true, p.a0 + Math.PI / 2, p.a1 - p.a0);
          c.translate(0, (p.y0 + p.y1) / 2, 0);
          return c;
        });
        const am = (p.a0 + p.a1) / 2;
        dir = new T.Vector3(Math.cos(am), 0.15, -Math.sin(am));
        dist = Math.max(3, R * 0.5);
        return { mesh: mesh(g), dir, dist };
      }
      case 'ring': {
        g = new T.TorusGeometry(p.r, p.width, 6, this.seg(p.a0, p.a1), p.a1 - p.a0);
        g.rotateZ(p.a0);
        g.rotateX(-Math.PI / 2);
        g.translate(0, p.y, 0);
        const am = (p.a0 + p.a1) / 2;
        dir = new T.Vector3(Math.cos(am), 0.6, -Math.sin(am));
        dist = 3;
        return { mesh: mesh(g), dir, dist };
      }
      case 'cone': {
        g = new T.ConeGeometry(p.r, p.h, this.seg(p.a0, p.a1), 1, true, p.a0 + Math.PI / 2, p.a1 - p.a0);
        g.translate(0, p.y + p.h / 2, 0);
        return { mesh: mesh(g), dir: new T.Vector3(0, 1, 0), dist: this.height * 0.5 + 3 };
      }
      case 'dome': {
        const rs = (p.r * p.r + p.h * p.h) / (2 * p.h);
        const th = Math.asin(Math.min(1, p.r / rs));
        g = new T.SphereGeometry(rs, this.seg(p.a0, p.a1), 8, p.a0 + Math.PI, p.a1 - p.a0, 0, th);
        g.translate(0, p.y + p.h - rs, 0);
        return { mesh: mesh(g), dir: new T.Vector3(0, 1, 0), dist: this.height * 0.5 + 3 };
      }
      case 'pipe': {
        let pg: THREE.BufferGeometry = new T.CylinderGeometry(p.radius, p.radius, p.length, 14);
        pg.rotateZ(Math.PI / 2);
        pg.translate(R + p.length / 2 - 0.02, 0, 0);
        if (p.flange) {
          const f = new T.CylinderGeometry(p.radius * 1.45, p.radius * 1.45, 0.05, 16);
          f.rotateZ(Math.PI / 2);
          f.translate(R + p.length, 0, 0);
          pg = this.merge(pg, f);
        }
        const m = mesh(pg);
        m.position.y = p.y;
        m.rotation.y = p.angle;
        dir = new T.Vector3(Math.cos(p.angle), 0.2, -Math.sin(p.angle));
        return { mesh: m, dir, dist: 4 };
      }
      case 'ladder': {
        const hgt = p.y1 - p.y0;
        const lg = new T.BoxGeometry(0.55, hgt, 0.05);
        lg.translate(R + 0.32, (p.y0 + p.y1) / 2, 0);
        const m = mesh(lg);
        m.rotation.y = p.angle;
        dir = new T.Vector3(Math.cos(p.angle), 0, -Math.sin(p.angle));
        return { mesh: m, dir, dist: 4 };
      }
      case 'platform': {
        g = new T.RingGeometry(p.r, p.r + p.width, this.seg(p.a0, p.a1), 1, p.a0, p.a1 - p.a0);
        g.rotateX(-Math.PI / 2);
        g.translate(0, p.y - 0.4, 0);
        const am = (p.a0 + p.a1) / 2;
        return { mesh: mesh(g), dir: new T.Vector3(Math.cos(am), 0.5, -Math.sin(am)), dist: 4 };
      }
      case 'baffle': {
        const bg = new T.BoxGeometry(p.length, p.y1 - p.y0, 0.03);
        bg.translate(0, (p.y0 + p.y1) / 2, 0);
        const m = mesh(bg);
        m.rotation.y = p.angle;
        return { mesh: m, dir: new T.Vector3(0, 1, 0), dist: this.height * 0.5 + 2 };
      }
    }
  }
  /** Merges two geometries into one (position, normal, index), small helper to avoid another addon import. */
  private merge(a: THREE.BufferGeometry, b: THREE.BufferGeometry) {
    const T = this.T;
    const out = new T.BufferGeometry();
    const attr = (name: string) => {
      const x = a.getAttribute(name);
      const y = b.getAttribute(name);
      const arr = new Float32Array(x.array.length + y.array.length);
      arr.set(x.array as Float32Array, 0);
      arr.set(y.array as Float32Array, x.array.length);
      return new T.BufferAttribute(arr, x.itemSize);
    };
    out.setAttribute('position', attr('position'));
    out.setAttribute('normal', attr('normal'));
    const ia = a.getIndex()!;
    const ib = b.getIndex()!;
    const na = a.getAttribute('position').count;
    const idx = new Uint32Array(ia.count + ib.count);
    for (let i = 0; i < ia.count; i++) idx[i] = ia.getX(i);
    for (let i = 0; i < ib.count; i++) idx[ia.count + i] = ib.getX(i) + na;
    out.setIndex(new T.BufferAttribute(idx, 1));
    return out;
  }

  /** (Re)builds the whole tank from a model: floor, grid and one mesh per part. */
  setModel(model: Model, stageOf: (partId: string) => StageKey | null, colorOf: (partId: string) => string = () => '#b4bfd9') {
    const T = this.T;
    this.clear();
    this.radius = model.params.diameter / 2;
    this.height = model.height;
    const R = this.radius;
    const H = this.height;
    const floor = new T.Mesh(new T.CircleGeometry(R * 3.2, 64).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ color: 0x131a43, roughness: 0.9, metalness: 0.1 }));
    floor.position.y = -0.02;
    floor.receiveShadow = true;
    this.root.add(floor);
    const grid = new T.GridHelper(R * 6.4, Math.round(R * 6.4 / 2), 0x333f80, 0x222c62);
    grid.position.y = 0;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.45;
    this.root.add(grid);
    this.floorMeshes = [floor, grid];

    for (const el of model.elements) {
      const { mesh, dir, dist } = this.build(el);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const group = new T.Group();
      group.add(mesh);
      const eg = new T.EdgesGeometry(mesh.geometry, 25);
      const edges = new T.LineSegments(eg, this.mats.ghost);
      edges.position.copy(mesh.position);
      edges.rotation.copy(mesh.rotation);
      group.add(edges);
      this.root.add(group);
      const color = colorOf(el.partId);
      const mat = new T.MeshStandardMaterial({ color, metalness: 0.2, roughness: 0.5, side: T.DoubleSide });
      mesh.material = mat;
      const xyz = placeCenter(el.place, R);
      const dash = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(0, 0.02, 0), new T.Vector3(...xyz)]), this.mats.dash);
      dash.computeLineDistances();
      dash.visible = false;
      this.marksGroup.add(dash);
      this.items.push({ el, group, mesh, edges, mat, color, status: 'avenir', frac: 0, arrive: null, dir: dir.normalize(), dist, stage: stageOf(el.partId), filtered: false, xyz, dash });
      mesh.visible = false;
      mesh.userData.id = el.id;
    }
    this.buildMarks(R, H);
    this.frame(R, H);
    this.applyCut();
  }

  // ---------------------------------------------------------------- reference marker (axes, ticks)
  private textSprite(text: string, color: string, scale: number) {
    const T = this.T;
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 64;
    const g = c.getContext('2d')!;
    g.font = 'bold 34px Segoe UI, Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = color;
    g.fillText(text, 64, 34);
    const tex = new T.CanvasTexture(c);
    const sp = new T.Sprite(new T.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    sp.scale.set(scale * 2, scale, 1);
    sp.renderOrder = 10;
    return sp;
  }
  private markObjects: THREE.Object3D[] = [];
  private buildMarks(R: number, H: number) {
    const T = this.T;
    for (const o of this.markObjects) {
      this.marksGroup.remove(o);
      o.traverse((c) => {
        const m = c as THREE.Mesh;
        m.geometry?.dispose();
        const mt = m.material as THREE.Material & { map?: THREE.Texture };
        mt?.map?.dispose();
        mt?.dispose?.();
      });
    }
    this.markObjects = [];
    const L = Math.max(R * 1.6, 6);
    const add = (o: THREE.Object3D) => {
      this.marksGroup.add(o);
      this.markObjects.push(o);
    };
    const line = (to: [number, number, number], color: number) => {
      const l = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(0, 0.03, 0), new T.Vector3(...to)]), new T.LineBasicMaterial({ color }));
      add(l);
    };
    line([L, 0.03, 0], 0xef4444);
    line([0, Math.max(H + 2, 4), 0], 0x22c55e);
    line([0, 0.03, L], 0x3b82f6);
    const lab = (t: string, c: string, p: [number, number, number], s = 0.9) => {
      const sp = this.textSprite(t, c, s);
      sp.position.set(...p);
      add(sp);
    };
    lab('X', '#ef4444', [L + 0.8, 0.3, 0]);
    lab('Y', '#22c55e', [0, Math.max(H + 2, 4) + 0.8, 0]);
    lab('Z', '#3b82f6', [0, 0.3, L + 0.8]);
    // measured ticks every 5 m (every 2 m on a small tank) along X and Z
    const step = R > 8 ? 5 : 2;
    for (let d = step; d <= L; d += step) {
      for (const [px, pz, col] of [[d, 0, '#fca5a5'], [0, d, '#93c5fd']] as const) {
        lab(`${d} m`, col, [px, 0.25, pz], 0.55);
        const t = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(px, 0.03, pz), new T.Vector3(px + (pz ? 0.35 : 0), 0.03, pz + (px ? 0.35 : 0))]), new T.LineBasicMaterial({ color: 0x9aa5cf }));
        add(t);
      }
    }
    this.marksGroup.visible = this.marks;
  }

  // ---------------------------------------------------------------- camera
  setMarks(on: boolean) {
    this.marks = on;
    this.marksGroup.visible = on;
    for (const it of this.items) this.paint(it, performance.now());
  }
  setIsolate(on: boolean) {
    this.isolate = on;
    for (const it of this.items) this.paint(it, performance.now());
  }
  setColorMode(on: boolean) {
    for (const it of this.items) {
      it.mat.color.set(on ? it.color : '#b4bfd9');
    }
  }
  setHighlight(partId: string | null) {
    this.highlight = partId;
    for (const it of this.items) this.paint(it, performance.now());
  }
  get canvas() {
    return this.renderer.domElement;
  }
  private goTo(pos: THREE.Vector3, target: THREE.Vector3) {
    if (this.opts.reducedMotion) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      return;
    }
    this.tween = { from: this.camera.position.clone(), to: pos, tFrom: this.controls.target.clone(), tTo: target, t0: performance.now(), ms: 650 };
  }
  setView(v: ViewPreset | 'reset') {
    const T = this.T;
    const { d } = this.home;
    const H = this.height;
    const tgt = new T.Vector3(0, H * 0.45, 0);
    if (v === 'reset' || v === 'iso') return this.goTo(this.home.pos!.clone(), this.home.target!.clone());
    if (v === 'front') return this.goTo(new T.Vector3(0, H * 0.5, d * 1.05), tgt);
    if (v === 'side') return this.goTo(new T.Vector3(d * 1.05, H * 0.5, 0), tgt);
    return this.goTo(new T.Vector3(0.001, d * 1.35, 0.001), new T.Vector3(0, 0, 0));
  }
  /** Moves the camera to look at a part (by part id). */
  focusPart(partId: string) {
    const it = this.items.find((i) => i.el.partId === partId);
    if (it) this.focusItems([it]);
  }
  /** Moves the camera to frame the parts that are missing. */
  focusMissing() {
    const m = this.items.filter((i) => i.status === 'manque');
    if (m.length) this.focusItems(m);
  }
  private focusItems(list: Item[]) {
    const T = this.T;
    const c = new T.Vector3();
    for (const it of list) c.add(new T.Vector3(...it.xyz));
    c.divideScalar(list.length);
    let r = 1;
    for (const it of list) r = Math.max(r, c.distanceTo(new T.Vector3(...it.xyz)));
    const out = new T.Vector3(c.x, 0, c.z);
    if (out.lengthSq() < 0.01) out.set(1, 0, 1);
    out.normalize();
    const dist = Math.max(this.radius * 0.9, r * 2.2, 5);
    this.goTo(c.clone().add(out.multiplyScalar(dist)).add(new T.Vector3(0, dist * 0.35, 0)), c);
  }
  /** Missing parts with their expected position, for the header and the list. */
  missing() {
    return this.items.filter((i) => i.status === 'manque').map((i) => ({ partId: i.el.partId, label: i.el.label, xyz: i.xyz }));
  }
  private pick(x: number, y: number): string | null {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (!w || !h) return null;
    this.raycaster.setFromCamera(new this.T.Vector2((x / w) * 2 - 1, -(y / h) * 2 + 1), this.camera);
    const hit = this.raycaster.intersectObjects(this.items.filter((i) => i.mesh.visible).map((i) => i.mesh), false)[0];
    if (!hit) return null;
    const id = hit.object.userData.id as string;
    return this.items.find((i) => i.el.id === id)?.el.partId ?? null;
  }
  private floorMeshes: THREE.Object3D[] = [];

  private frame(R: number, H: number) {
    const d = Math.max(R * 2.6, H * 2.2, 8);
    this.camera.position.set(d * 0.8, H * 0.9 + R * 0.7, d * 0.8);
    this.controls.target.set(0, H * 0.45, 0);
    this.home = { pos: this.camera.position.clone(), target: this.controls.target.clone(), d };
    this.controls.minDistance = d * 0.2;
    this.controls.maxDistance = d * 4;
    this.camera.far = d * 20;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  private clear() {
    for (const it of this.items) {
      this.root.remove(it.group);
      this.marksGroup.remove(it.dash);
      it.dash.geometry.dispose();
      it.mat.dispose();
      it.edges.geometry.dispose();
      if (!this.geos.has(this.keyOf(it.mesh.geometry))) it.mesh.geometry.dispose();
    }
    for (const f of this.floorMeshes) {
      this.root.remove(f);
      (f as THREE.Mesh).geometry?.dispose();
    }
    this.floorMeshes = [];
    this.items = [];
    this.geos.forEach((g) => g.dispose());
    this.geos.clear();
  }
  private keyOf(g: THREE.BufferGeometry) {
    for (const [k, v] of this.geos) if (v === g) return k;
    return '';
  }

  // ---------------------------------------------------------------- state
  /**
   * Applies the state of every part. `animate`: parts that become delivered slide in (unless reduced motion).
   * `stageFilter`: show only the parts that completed that stage as solid steel; the others as ghosts.
   */
  setStatuses(status: Map<string, PartStatus>, frac: Map<string, number>, opts: { animate: boolean; stageFilter: StageKey | null; stageDone?: (partId: string, stage: StageKey) => boolean }) {
    const now = performance.now();
    for (const it of this.items) {
      const s = status.get(it.el.partId) ?? 'avenir';
      const prev = it.status;
      it.status = s;
      it.frac = frac.get(it.el.partId) ?? 0;
      it.filtered = !!opts.stageFilter && !!opts.stageDone && opts.stageDone(it.el.partId, opts.stageFilter);
      if (s === 'livre' && prev !== 'livre' && opts.animate && !this.opts.reducedMotion) it.arrive = now;
      else if (s !== 'livre' || !opts.animate) it.arrive = null;
      this.paint(it, now);
    }
  }

  /**
   * LIVRÉ: solid, own colour. PARTIEL: same colour, semi-transparent. MANQUE: red pulsing ghost (+ dashed line from the origin).
   * À VENIR: very faint grey wireframe. "Isoler manque": everything present drops to 15 %.
   */
  private paint(it: Item, now: number) {
    const solid = it.status === 'livre' || it.filtered;
    const partial = it.status === 'partiel' && !it.filtered;
    const miss = it.status === 'manque' && !it.filtered;
    const soon = it.status === 'avenir' && !it.filtered;
    const dim = this.isolate && (solid || partial);
    it.mesh.visible = solid || partial || miss;
    const m = it.mat;
    const wantTransparent = partial || dim;
    if (m.transparent !== wantTransparent) {
      m.transparent = wantTransparent;
      m.needsUpdate = true;
    }
    m.opacity = dim ? 0.15 : partial ? 0.55 : 1;
    m.depthWrite = !wantTransparent;
    const hot = this.highlight === it.el.partId;
    m.emissive.set(hot ? it.color : '#000000');
    m.emissiveIntensity = hot ? 0.75 : 0;
    it.mesh.material = miss ? this.mats.miss : m;
    const arriving = it.arrive !== null && now - it.arrive < FLASH_MS;
    it.edges.visible = !(this.isolate && !miss && !hot) && (miss || soon || solid || partial);
    it.edges.material = hot ? this.mats.accent : arriving ? this.mats.accent : miss ? this.mats.missEdge : soon ? this.mats.soon : this.mats.edge;
    it.dash.visible = this.marks && miss;
    if (it.arrive === null) it.group.position.set(0, 0, 0);
    this.applyClip(it);
  }

  private applyClip(it: Item) {
    const planes = this.cutOn ? [this.cutPlane] : [];
    (it.mesh.material as THREE.Material).clippingPlanes = planes;
    (it.edges.material as THREE.Material).clippingPlanes = planes;
  }
  private applyCut() {
    for (const it of this.items) this.applyClip(it);
    for (const m of [this.mats.steel, this.mats.ghost, this.mats.accent, this.mats.edge, this.mats.miss, this.mats.missEdge, this.mats.soon, this.mats.dash, ...this.items.map((i) => i.mat)]) {
      m.clippingPlanes = this.cutOn ? [this.cutPlane] : [];
      m.needsUpdate = true;
    }
  }
  setCut(on: boolean) {
    this.cutOn = on;
    this.applyCut();
  }
  setAutoRotate(on: boolean) {
    this.autoRotate = on && !this.opts.reducedMotion;
    this.controls.autoRotate = this.autoRotate;
    this.controls.autoRotateSpeed = 0.9;
  }
  get isAutoRotating() {
    return this.autoRotate;
  }
  /** Parts that get a label (a dot and a line on the element). */
  setLabels(ids: string[], text?: Map<string, string>) {
    this.labelIds = new Set(ids);
    this.labelText = text ?? new Map();
  }

  // ---------------------------------------------------------------- loop
  private loop() {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    if (document.hidden) return;
    const now = performance.now();
    for (const it of this.items) {
      if (it.arrive === null) continue;
      const age = now - it.arrive;
      if (age < ARRIVE_MS) {
        const k = 1 - ease(age / ARRIVE_MS);
        it.group.position.copy(it.dir).multiplyScalar(it.dist * k);
      } else if (age < FLASH_MS) {
        it.group.position.set(0, 0, 0);
      } else {
        it.arrive = null;
        this.paint(it, now);
      }
    }
    // camera move (views, focus)
    if (this.tween) {
      const k = ease((now - this.tween.t0) / this.tween.ms);
      this.camera.position.lerpVectors(this.tween.from, this.tween.to, k);
      this.controls.target.lerpVectors(this.tween.tFrom, this.tween.tTo, k);
      if (k >= 1) this.tween = null;
    }
    // missing parts pulse slowly
    if (!this.opts.reducedMotion) this.mats.miss.opacity = 0.2 + 0.12 * Math.sin(now / 520);
    // hover (throttled)
    if (this.pointer.moved && now - this.pointer.lastHover > 60 && this.opts.onHover) {
      this.pointer.moved = false;
      this.pointer.lastHover = now;
      const id = this.pick(this.pointer.x, this.pointer.y);
      if (id !== this.pointer.hover) this.pointer.hover = id;
      this.opts.onHover(id, this.pointer.x, this.pointer.y);
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.renderGizmo();
    if (this.opts.onLabels && now - this.lastLabels > 120) {
      this.lastLabels = now;
      this.opts.onLabels(this.labels());
    }
  }

  private renderGizmo() {
    if (!this.marks) return;
    const T = this.T;
    const size = this.renderer.getSize(new T.Vector2());
    const g = Math.min(120, Math.max(70, size.x * 0.16));
    const x = size.x - g - 16;
    const y = 92;
    this.gizmo.cam.position.copy(this.camera.position).sub(this.controls.target).setLength(3.2);
    this.gizmo.cam.up.copy(this.camera.up);
    this.gizmo.cam.lookAt(0, 0, 0);
    this.renderer.autoClear = false;
    this.renderer.clearDepth();
    this.renderer.setScissorTest(true);
    this.renderer.setViewport(x, y, g, g);
    this.renderer.setScissor(x, y, g, g);
    this.renderer.render(this.gizmo.scene, this.gizmo.cam);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, size.x, size.y);
    this.renderer.autoClear = true;
  }

  private labels(): LabelPos[] {
    const T = this.T;
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    const out: LabelPos[] = [];
    const v = new T.Vector3();
    const box = new T.Box3();
    for (const it of this.items) {
      if (!this.labelIds.has(it.el.id) || !it.mesh.visible) continue;
      box.setFromObject(it.mesh);
      box.getCenter(v);
      v.project(this.camera);
      if (v.z > 1) continue;
      out.push({ id: it.el.id, text: this.labelText.get(it.el.id) ?? it.el.label, x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, kind: it.status === 'manque' ? 'miss' : 'info' });
    }
    return out;
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.cleanups.forEach((f) => f());
    this.controls.dispose();
    this.clear();
    this.buildMarks(1, 1);
    this.mats.steel.dispose();
    this.mats.ghost.dispose();
    this.mats.accent.dispose();
    this.mats.edge.dispose();
    this.mats.miss.dispose();
    this.mats.missEdge.dispose();
    this.mats.soon.dispose();
    this.mats.dash.dispose();
    this.mats.stage.forEach((m) => m.dispose());
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}
