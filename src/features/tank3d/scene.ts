/**
 * three.js scene of the 3D tank (imperative, no React). three is loaded by the caller with a dynamic import, so the
 * library is only downloaded when the "Vue 3D" tab is opened. Geometry comes from core/tank3d.ts (placements in metres).
 *
 * Convention: a point at angle a, radius r, height y is (r·cos a, y, −r·sin a).
 * Performance: shared materials, one mesh per part, pixel ratio ≤ 2, rendering stops when the tab is hidden.
 */
import type * as THREE from 'three';
import type { Element3D, Model, PartState, Placement } from '../../core';
import type { StageKey } from '../../core';

type ThreeLib = typeof THREE;
export const STAGE_COLOR: Record<StageKey, string> = { cutting: '#6d7fe3', bevelling: '#8e6de3', bending: '#4a9ee8', assembly: '#b8891c', welding: '#159aa6', ndt: '#c64f9a', painting: '#4caf6d' };

interface Item {
  el: Element3D;
  group: THREE.Group;
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
  state: PartState | 'hidden';
  /** performance.now() of the arrival, null when not arriving */
  arrive: number | null;
  /** outward direction used by the arrival slide, and the distance */
  dir: THREE.Vector3;
  dist: number;
  stage: StageKey | null;
  /** the part shows as complete for the chosen stage filter */
  filtered: boolean;
}
export interface LabelPos {
  id: string;
  text: string;
  x: number;
  y: number;
}
export interface SceneOptions {
  reducedMotion: boolean;
  onLabels?: (l: LabelPos[]) => void;
  onUserMove?: () => void;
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
  private mats: { steel: THREE.MeshStandardMaterial; ghost: THREE.LineBasicMaterial; accent: THREE.LineBasicMaterial; stage: Map<string, THREE.MeshStandardMaterial> };
  private autoRotate = false;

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
    };
    this.root = new T.Group();
    this.scene.add(this.root);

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
  setModel(model: Model, stageOf: (partId: string) => StageKey | null) {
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
      this.items.push({ el, group, mesh, edges, state: 'pending', arrive: null, dir: dir.normalize(), dist, stage: stageOf(el.partId), filtered: false });
      mesh.visible = false;
      mesh.userData.id = el.id;
    }
    this.frame(R, H);
    this.applyCut();
  }
  private floorMeshes: THREE.Object3D[] = [];

  private frame(R: number, H: number) {
    const d = Math.max(R * 2.6, H * 2.2, 8);
    this.camera.position.set(d * 0.8, H * 0.9 + R * 0.7, d * 0.8);
    this.controls.target.set(0, H * 0.45, 0);
    this.controls.minDistance = d * 0.2;
    this.controls.maxDistance = d * 4;
    this.camera.far = d * 20;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  private clear() {
    for (const it of this.items) {
      this.root.remove(it.group);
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
  setStates(states: Map<string, PartState>, opts: { animate: boolean; stageFilter: StageKey | null; stageDone?: (partId: string, stage: StageKey) => boolean }) {
    const now = performance.now();
    for (const it of this.items) {
      const s = states.get(it.el.partId) ?? 'pending';
      const prev = it.state;
      it.state = s;
      it.filtered = !!opts.stageFilter && !!opts.stageDone && opts.stageDone(it.el.partId, opts.stageFilter);
      if (s === 'delivered' && prev !== 'delivered' && opts.animate && !this.opts.reducedMotion) it.arrive = now;
      else if (s !== 'delivered' || !opts.animate) it.arrive = null;
      this.paint(it, now);
    }
  }

  private stageMat(stage: StageKey | null) {
    const key = stage ?? 'none';
    let m = this.mats.stage.get(key);
    if (!m) {
      m = new this.T.MeshStandardMaterial({ color: stage ? STAGE_COLOR[stage] : '#59639a', metalness: 0.3, roughness: 0.6, transparent: true, opacity: 0.55, side: this.T.DoubleSide });
      this.mats.stage.set(key, m);
    }
    return m;
  }

  private paint(it: Item, now: number) {
    const solid = it.state === 'delivered' || it.filtered;
    const fab = it.state === 'fabricating' && !it.filtered;
    it.mesh.visible = solid || fab;
    it.mesh.material = solid ? this.mats.steel : this.stageMat(it.stage);
    it.edges.visible = !solid || it.arrive !== null;
    const arriving = it.arrive !== null && now - it.arrive < FLASH_MS;
    it.edges.material = arriving ? this.mats.accent : this.mats.ghost;
    if (it.arrive === null) {
      it.group.position.set(0, 0, 0);
      it.mesh.material = solid ? this.mats.steel : this.stageMat(it.stage);
    }
    this.applyClip(it);
  }

  private applyClip(it: Item) {
    const planes = this.cutOn ? [this.cutPlane] : [];
    (it.mesh.material as THREE.Material).clippingPlanes = planes;
    (it.edges.material as THREE.Material).clippingPlanes = planes;
  }
  private applyCut() {
    for (const it of this.items) this.applyClip(it);
    for (const m of [this.mats.steel, this.mats.ghost, this.mats.accent, ...this.mats.stage.values()]) {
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
  setLabels(ids: string[]) {
    this.labelIds = new Set(ids);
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
        const m = it.mesh.material as THREE.MeshStandardMaterial;
        void m;
      } else if (age < FLASH_MS) {
        it.group.position.set(0, 0, 0);
      } else {
        it.arrive = null;
        this.paint(it, now);
      }
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    if (this.opts.onLabels && now - this.lastLabels > 120) {
      this.lastLabels = now;
      this.opts.onLabels(this.labels());
    }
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
      out.push({ id: it.el.id, text: it.el.label, x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h });
    }
    return out;
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.controls.dispose();
    this.clear();
    this.mats.steel.dispose();
    this.mats.ghost.dispose();
    this.mats.accent.dispose();
    this.mats.stage.forEach((m) => m.dispose());
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}
