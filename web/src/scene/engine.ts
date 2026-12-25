import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { direction, sunDirection, type Vec } from '../data/physics.ts';
import type { View } from '../data/store.ts';
import { COLOR } from '../palette.ts';
import type { EdgeFlow, Scene, SceneEdge, SceneNode } from './layout.ts';
import * as glsl from './shaders.ts';

const GLOBE_R = 5;
const MAX_EDGES = 1024, MAX_NODES = 1536, MAX_PACKETS = 12000;
const MORPH_S = 1.25;
const { EDGE_TEXELS } = glsl;

interface Node {
  data: SceneNode;
  pos: THREE.Vector3;
  from: THREE.Vector3;
  /** Progress of the current move, 0–1 */
  move: number;
  alpha: number;
  pulse: number;
  /** More sent than received lately */
  sending: boolean;
  gone: boolean;
  /** Screen position in CSS pixels, and whether the globe is in front */
  sx: number; sy: number; hidden: boolean; r: number;
}
interface Edge { data: SceneEdge; slot: number; alpha: number; reveal: number; arc: number; rate: number; glow: number; gone: boolean; length: number }

export interface EngineEvents {
  onHover(n: SceneNode | null): void;
  onPick(n: SceneNode | null): void;
  onGlobe(lat: number, lon: number): void;
}

const color = (hex: string) => new THREE.Color(hex);
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const approach = (v: number, to: number, dt: number, speed: number) => v + (to - v) * (1 - Math.exp(-dt * speed));

const CAMERA: Record<View, { target: Vec; distance: number; min: number; max: number }> = {
  world: { target: [0, 0, 0], distance: 19.5, min: 5.9, max: 34 },
  apps: { target: [0, 0, 0], distance: 18.5, min: 3, max: 34 },
  lan: { target: [0, 1.7, 0], distance: 17, min: 5, max: 34 },
};
const GLOBE: Record<View, { r: number; y: number }> = { world: { r: 1, y: 0 }, apps: { r: 0.0001, y: 0 }, lan: { r: 0.27, y: 4.3 } };

export class Engine {
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200);
  private controls: OrbitControls;
  private viewport = new THREE.Vector2(1, 1);
  private time = { value: 0 };
  private pixelScale = { value: 1 };

  private nodes = new Map<string, Node>();
  private edges = new Map<string, Edge>();
  private freeSlots = Array.from({ length: MAX_EDGES }, (_, i) => MAX_EDGES - 1 - i);
  private focus: Scene['focus'] = null;
  private hover: string | null = null;

  private edgeData = new Float32Array(MAX_EDGES * EDGE_TEXELS * 4);
  private edgeTexture = new THREE.DataTexture(this.edgeData, EDGE_TEXELS, MAX_EDGES, THREE.RGBAFormat, THREE.FloatType);
  private look = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NODES * 4), 4);
  private place = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NODES * 3), 3);
  private tint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NODES * 3), 3);
  private nodeMesh: THREE.Mesh<THREE.InstancedBufferGeometry>;
  private flight = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PACKETS * 4), 4);
  private body = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PACKETS * 2), 2);
  private nextPacket = 0;

  private globe: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private air: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private floor: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private globeAt = { r: 1, y: 0 };
  private globeFrom = { r: 1, y: 0 };
  private globeMove = 1;
  private floorAlpha = 0;

  private view: View = 'world';
  private flightCam: { from: THREE.Spherical; to: THREE.Spherical; fromT: THREE.Vector3; toT: THREE.Vector3; t: number; s: number } | null = null;
  private insets = { left: 0, right: 0, bottom: 0, top: 0 };
  private calm = matchMedia('(prefers-reduced-motion: reduce)');
  private touched = performance.now();
  private last = performance.now();
  private raf = 0;
  private slow = 0;
  private disposed = false;
  private observer: ResizeObserver;
  private started = false;

  /** Label elements by node ID, positioned here every frame. */
  readonly labels = new Map<string, HTMLElement>();
  private labelCheck = 0;
  /** The moment in view, for day and night. */
  now = Date.now();
  /** While true, a click on the globe reports a position instead of selecting. */
  pickingPlace = false;

  private box: HTMLElement;
  private events: EngineEvents;

  constructor(box: HTMLElement, events: EngineEvents) {
    this.box = box;
    this.events = events;
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', alpha: false });
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene.background = color(COLOR.abyss);
    box.append(this.renderer.domElement);
    this.composer = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.26, 0.45, 0.9);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.07, enablePan: false, autoRotateSpeed: 0.22 });
    this.controls.addEventListener('start', () => { this.flightCam = null; this.touched = performance.now(); });
    this.controls.addEventListener('end', () => { this.touched = performance.now(); });

    this.edgeTexture.minFilter = this.edgeTexture.magFilter = THREE.NearestFilter;
    this.globe = this.makeGlobe();
    this.air = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R * 1.11, 64, 48), new THREE.ShaderMaterial({
      vertexShader: glsl.airVertex, fragmentShader: glsl.airFragment, side: THREE.BackSide, transparent: true, depthWrite: false,
      uniforms: { uColor: { value: color('#4f86d8') }, uOpacity: { value: 0.75 } },
    }));
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.ShaderMaterial({
      vertexShader: glsl.floorVertex, fragmentShader: glsl.floorFragment, side: THREE.DoubleSide, transparent: true, depthWrite: false,
      uniforms: { uColor: { value: color(COLOR.coast) }, uOpacity: { value: 0 } },
    }));
    this.floor.rotation.x = -Math.PI / 2;
    this.scene.add(this.globe, this.air, this.floor, this.makeLines(), this.makePackets());
    this.nodeMesh = this.makeNodes();
    this.scene.add(this.nodeMesh);

    const el = this.renderer.domElement;
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerleave', this.onLeave);
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointerup', this.onUp);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(box);
    this.resize();
    this.frame();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    this.controls.dispose();
    this.composer.dispose();
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    });
    this.edgeTexture.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // --- Building blocks

  private makeGlobe() {
    const map = new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}earth-sdf.png`);
    map.wrapS = THREE.RepeatWrapping;
    map.minFilter = map.magFilter = THREE.LinearFilter;
    map.generateMipmaps = false;
    const u = (h: string) => ({ value: color(h) });
    return new THREE.Mesh(new THREE.SphereGeometry(GLOBE_R, 128, 96), new THREE.ShaderMaterial({
      vertexShader: glsl.globeVertex, fragmentShader: glsl.globeFragment,
      uniforms: {
        uMap: { value: map }, uSun: { value: new THREE.Vector3(...sunDirection(Date.now())) }, uOpacity: { value: 1 },
        uAbyss: u(COLOR.abyss), uDeep: u(COLOR.deep), uShoal: u(COLOR.shoal), uLand: u(COLOR.land), uCoast: u(COLOR.coast),
        uHome: { value: new THREE.Vector3(0, 1, 0) }, uReach: { value: 0 }, uReachOn: { value: 0 },
      },
    }));
  }

  /** A flat strip: x along the curve 0–1, y across it −1–1. */
  private strip(segments: number, instances: number) {
    const g = new THREE.InstancedBufferGeometry();
    const at: number[] = [], index: number[] = [];
    for (let i = 0; i <= segments; i++) {
      at.push(i / segments, -1, i / segments, 1);
      if (i < segments) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    }
    g.setAttribute('aAt', new THREE.Float32BufferAttribute(at, 2));
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array((at.length / 2) * 3), 3));
    g.setIndex(index);
    g.instanceCount = instances;
    return g;
  }

  private makeLines() {
    const m = new THREE.Mesh(this.strip(56, MAX_EDGES), new THREE.ShaderMaterial({
      vertexShader: glsl.lineVertex, fragmentShader: glsl.lineFragment, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uEdges: { value: this.edgeTexture }, uViewport: { value: this.viewport } },
    }));
    m.frustumCulled = false;
    m.renderOrder = 1;
    return m;
  }

  private makePackets() {
    const g = this.strip(6, MAX_PACKETS);
    this.flight.setUsage(THREE.DynamicDrawUsage);
    this.body.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aFlight', this.flight);
    g.setAttribute('aBody', this.body);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
      vertexShader: glsl.packetVertex, fragmentShader: glsl.packetFragment, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uEdges: { value: this.edgeTexture }, uViewport: { value: this.viewport }, uTime: this.time, uScale: this.pixelScale,
        uDown: { value: color(COLOR.down) }, uUp: { value: color(COLOR.up) },
      },
    }));
    m.frustumCulled = false;
    m.renderOrder = 2;
    return m;
  }

  private makeNodes() {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    for (const [name, a] of [['aPos', this.place], ['aLook', this.look], ['aTint', this.tint]] as const) {
      a.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name, a);
    }
    // Visibility behind the globe is worked out per node, so discs on its surface aren't cut in half.
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
      vertexShader: glsl.nodeVertex, fragmentShader: glsl.nodeFragment, transparent: true, depthWrite: false, depthTest: false,
      uniforms: { uViewport: { value: this.viewport }, uTime: this.time },
    }));
    m.frustumCulled = false;
    m.renderOrder = 3;
    return m;
  }

  // --- Data in

  setView(view: View) {
    const first = !this.started;
    if (view === this.view && !first) return;
    this.view = view;
    this.globeFrom = { ...this.globeAt };
    this.globeMove = 0;
    const c = CAMERA[view];
    this.controls.minDistance = 0.1;
    this.controls.maxDistance = 100;
    if (view !== 'world') {
      const s = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
      this.fly(new THREE.Spherical(this.fit(c.distance), view === 'lan' ? 1.08 : 1.25, s.theta), c.target, 1.5);
    }
  }

  setScene(s: Scene, rates: (edge: string) => number) {
    this.focus = s.focus;
    const seen = new Set<string>();
    for (const d of s.nodes) {
      seen.add(d.id);
      const n = this.nodes.get(d.id);
      if (!n) {
        if (this.nodes.size >= MAX_NODES) continue;
        const pos = this.spot(d, new THREE.Vector3());
        this.nodes.set(d.id, { data: d, pos, from: pos.clone(), move: 1, alpha: 0, pulse: 0, sending: false, gone: false, sx: 0, sy: 0, hidden: true, r: 0 });
        continue;
      }
      if (!sameSpot(n.data.spot, d.spot)) { n.from.copy(n.pos); n.move = this.calm.matches ? 1 : 0; }
      n.data = d;
      n.gone = false;
    }
    for (const [id, n] of this.nodes) if (!seen.has(id)) n.gone = true;

    seen.clear();
    // If curves run out, the main lines matter most.
    const order = { route: 0, trunk: 1, link: 2, spoke: 3 };
    for (const d of s.edges.length > MAX_EDGES ? [...s.edges].sort((a, b) => order[a.style] - order[b.style]) : s.edges) {
      if (!this.nodes.has(d.from) || (d.to !== 'globe' && !this.nodes.has(d.to))) continue;
      seen.add(d.id);
      let e = this.edges.get(d.id);
      if (!e) {
        const slot = this.freeSlots.pop();
        if (slot === undefined) continue;
        // A new connection draws itself from this end to the other.
        e = { data: d, slot, alpha: 0, reveal: this.started && !this.calm.matches ? 0 : 1, arc: d.visible && this.view === 'world' ? 1 : 0, rate: 0, glow: 0, gone: false, length: 1 };
        this.edges.set(d.id, e);
      }
      e.data = d;
      e.gone = false;
      e.rate = rates(d.id);
    }
    for (const [id, e] of this.edges) if (!seen.has(id)) e.gone = true;
    this.started = true;
  }

  /** Sends one sample's packets on their way, spread over the time it covers. */
  pulse(flow: EdgeFlow, seconds: number) {
    if (document.hidden) return;
    const now = this.time.value, first = this.nextPacket;
    let sent = 0;
    for (const [id, f] of flow) {
      const e = this.edges.get(id);
      if (!e || !e.data.visible) continue;
      const target = e.data.to !== 'globe' ? this.nodes.get(e.data.to) : undefined;
      if (target) target.pulse = Math.min(1, target.pulse + 0.25 + Math.log10(f.down + f.up + 1) * 0.09);
      if (target) target.sending = f.up > f.down;
      e.glow = 1;
      if (this.calm.matches) continue;
      for (const [packets, bytes, way] of [[f.packetsDown, f.down, -1], [f.packetsUp, f.up, 1]]) {
        if (!packets) continue;
        // One streak per packet while that is readable; busier links are condensed.
        const n = Math.round(Math.min(26, packets <= 6 ? packets : 6 + Math.log2(packets / 6) * 3.2));
        const size = Math.min(1, bytes / packets / 1400);
        for (let i = 0; i < n && sent < MAX_PACKETS / 6; i++, sent++) {
          const k = this.nextPacket;
          // Sent and received keep to their own side, like lanes, so the colours stay apart.
          this.nextPacket = (k + 1) % MAX_PACKETS;
          this.flight.setXYZW(k, e.slot, now + ((i + Math.random()) / n) * seconds, 0.95 + Math.min(1.5, e.length * 0.13) + Math.random() * 0.25, way);
          this.body.setXY(k, size, way * (1.5 + (n > 6 ? Math.random() * 2.2 : 0)));
        }
      }
    }
    if (!sent) return;
    for (const a of [this.flight, this.body]) {
      if (first + sent <= MAX_PACKETS) a.addUpdateRange(first * a.itemSize, sent * a.itemSize);
      else a.clearUpdateRanges();
      a.needsUpdate = true;
    }
  }

  private reach: { km: number; t: number } | null = null;
  /** Shows how far from `home` light could get in a measured time, spreading out from there. */
  setReach(home: { lat: number; lon: number } | null, km = 0) {
    if (!home) { this.reach = null; return; }
    this.globe.material.uniforms.uHome.value.set(...direction(home.lat, home.lon));
    if (this.reach) this.reach.km = km;
    else this.reach = { km, t: this.calm.matches ? 1 : 0 };
  }

  private ambient = false;
  /** Nothing but the picture, slowly turning. */
  setAmbient(on: boolean) {
    this.ambient = on;
    this.touched = on ? -Infinity : performance.now();
  }

  /** The scene as an image, centred as if no panels were open. */
  capture(): { image: HTMLCanvasElement; scale: number } {
    const { insets } = this, offset = { ...this.offset };
    this.insets = { left: 0, right: 0, top: 30, bottom: 70 };
    this.offset = { x: 0, y: 20 };
    this.moveCamera(0, 0);
    this.moveNodes(0);
    this.labelCheck = -Infinity;
    this.placeLabels(performance.now());
    this.composer.render(0);
    const from = this.renderer.domElement, image = document.createElement('canvas');
    image.width = from.width; image.height = from.height;
    image.getContext('2d')!.drawImage(from, 0, 0);
    this.insets = insets;
    this.offset = offset;
    this.labelCheck = 0;
    return { image, scale: from.width / this.box.clientWidth };
  }

  setHover(id: string | null) { this.hover = id; }

  /** Space covered by panels, so the subject stays centred in what's left. */
  setInsets(i: { left: number; right: number; bottom: number; top: number }) {
    if (JSON.stringify(i) === JSON.stringify(this.insets)) return;
    this.insets = i;
  }

  // --- Camera

  /** Turns the globe to a place, or to the span between two. */
  lookAt(a: { lat: number; lon: number }, b?: { lat: number; lon: number }, reach = 1, intro = false) {
    if (this.view !== 'world') return;
    const va = new THREE.Vector3(...direction(a.lat, a.lon)), v = va.clone();
    let distance = 16.5 + Math.min(1, reach) * (CAMERA.world.distance - 16.5);
    if (b) {
      const vb = new THREE.Vector3(...direction(b.lat, b.lon)), w = va.angleTo(vb);
      v.add(vb);
      if (v.lengthSq() < 0.05) v.copy(va);
      distance = 10 + Math.min(1, w / 1.5) * 10;
    }
    // A little from the south or north, so arcs rise off the surface.
    v.normalize();
    v.y += (v.y > 0 ? -1 : 1) * (b ? 0.08 : 0.36 - 0.1 * Math.min(1, reach));
    const to = new THREE.Spherical().setFromVector3(v);
    to.radius = this.fit(distance);
    to.phi = THREE.MathUtils.clamp(to.phi, 0.25, Math.PI - 0.25);
    if (intro) {
      this.camera.position.setFromSpherical(new THREE.Spherical(this.fit(30), to.phi, to.theta - 1.5));
      this.controls.target.set(0, 0, 0);
    }
    this.fly(to, CAMERA.world.target, intro ? 2.6 : 1.4);
  }

  reset() {
    const c = CAMERA[this.view], s = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    s.radius = this.fit(c.distance);
    this.fly(s, c.target, 1);
  }

  zoom(factor: number) {
    const s = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target)), c = CAMERA[this.view];
    s.radius = THREE.MathUtils.clamp(s.radius * factor, c.min, c.max);
    this.fly(s, this.controls.target.toArray() as Vec, 0.35);
  }

  /** Backs the camera off when the free area is narrow. */
  private fit(distance: number) {
    const w = this.box.clientWidth - this.insets.left - this.insets.right, h = this.box.clientHeight - this.insets.bottom - this.insets.top;
    return distance * Math.max(1, Math.min(2.6, (h / Math.max(w, 1)) * (this.view === 'lan' ? 1.3 : 1.08)), Math.min(1.5, (this.box.clientHeight / Math.max(h, 1)) * 0.86));
  }

  private fly(to: THREE.Spherical, target: Vec, s: number) {
    const from = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    // Take the short way round.
    to.theta = from.theta + THREE.MathUtils.euclideanModulo(to.theta - from.theta + Math.PI, 2 * Math.PI) - Math.PI;
    this.flightCam = { from, to, fromT: this.controls.target.clone(), toT: new THREE.Vector3(...target), t: this.calm.matches ? 1 : 0, s };
    this.touched = performance.now();
  }

  private moveCamera(dt: number, now: number) {
    const f = this.flightCam, c = CAMERA[this.view];
    if (f) {
      f.t = Math.min(1, f.t + dt / f.s);
      const k = ease(f.t), m = THREE.MathUtils.lerp;
      this.controls.target.lerpVectors(f.fromT, f.toT, k);
      this.camera.position.setFromSpherical(new THREE.Spherical(m(f.from.radius, f.to.radius, k), m(f.from.phi, f.to.phi, k), m(f.from.theta, f.to.theta, k))).add(this.controls.target);
      if (f.t === 1) this.flightCam = null;
    } else {
      this.controls.minDistance = c.min;
      this.controls.maxDistance = c.max * 1.6;
      const altitude = this.camera.position.distanceTo(this.controls.target);
      this.controls.rotateSpeed = this.view === 'world' ? THREE.MathUtils.clamp((altitude - GLOBE_R) / 13, 0.05, 0.8) : 0.7;
      this.controls.autoRotate = !this.calm.matches && !this.focus && !this.hover && !this.pickingPlace && now - this.touched > (this.ambient ? 2000 : 12_000);
    }
    this.controls.update(dt);
    const i = this.insets, w = this.box.clientWidth, h = this.box.clientHeight;
    this.offset.x = approach(this.offset.x, (i.right - i.left) / 2, dt, 5);
    this.offset.y = approach(this.offset.y, (i.bottom - i.top) / 2, dt, 5);
    this.camera.setViewOffset(w, h, this.offset.x, this.offset.y, w, h);
  }
  private offset = { x: 0, y: 0 };

  // --- Every frame

  private frame = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    const now = performance.now(), raw = (now - this.last) / 1000, dt = Math.min(0.05, raw);
    this.last = now;
    if (!this.box.clientWidth) return;
    this.time.value += dt;
    this.moveCamera(dt, now);
    this.moveGlobe(dt);
    this.moveNodes(dt);
    this.moveEdges(dt);
    this.placeLabels(now);
    this.composer.render(dt);
    this.adapt(raw);
  };

  /** Gives up resolution, then glow, when the graphics card can't keep up. */
  private adapt(raw: number) {
    if (raw > 0.25) return;
    this.slow = raw > 0.026 ? this.slow + 1 : Math.max(0, this.slow - 0.5);
    if (this.slow < 90) return;
    this.slow = 0;
    const pr = this.renderer.getPixelRatio();
    if (pr > 1) { this.renderer.setPixelRatio(Math.max(1, pr * 0.75)); this.resize(); }
    else this.bloom.enabled = false;
  }

  private moveGlobe(dt: number) {
    const g = GLOBE[this.view];
    this.globeMove = this.calm.matches ? 1 : Math.min(1, this.globeMove + dt / MORPH_S);
    const k = ease(this.globeMove);
    this.globeAt.r = THREE.MathUtils.lerp(this.globeFrom.r, g.r, k);
    this.globeAt.y = THREE.MathUtils.lerp(this.globeFrom.y, g.y, k);
    for (const m of [this.globe, this.air]) {
      m.scale.setScalar(this.globeAt.r);
      m.position.y = this.globeAt.y;
      m.visible = this.globeAt.r > 0.01;
    }
    const u = this.globe.material.uniforms, reach = this.view === 'world' ? this.reach : null;
    if (reach) {
      reach.t = Math.min(1, reach.t + dt / 1.6);
      u.uReach.value = reach.km * (1 - (1 - reach.t) ** 3);
    }
    u.uReachOn.value = approach(u.uReachOn.value, reach ? 1 : 0, dt, 5);
    this.globe.material.uniforms.uSun.value.set(...sunDirection(this.now));
    this.floorAlpha = approach(this.floorAlpha, this.view === 'lan' ? 1 : 0, dt, 3);
    this.floor.material.uniforms.uOpacity.value = this.floorAlpha;
    this.floor.visible = this.floorAlpha > 0.01;
  }

  private spot(d: SceneNode, out: THREE.Vector3) {
    if (d.spot.on === 'space') return out.set(...d.spot.at);
    const r = GLOBE_R * this.globeAt.r * (1.003 + (d.spot.alt ?? 0));
    return out.set(d.spot.dir[0] * r, d.spot.dir[1] * r + this.globeAt.y, d.spot.dir[2] * r);
  }

  private v = new THREE.Vector3();
  private moveNodes(dt: number) {
    const v = this.v, cam = this.camera, w = this.box.clientWidth, h = this.box.clientHeight;
    const down = color(COLOR.down), up = color(COLOR.up), chalk = color(COLOR.chalk), deep = color('#1b478c'), idle = color('#7fa3d9'), tint = new THREE.Color();
    const pr = this.renderer.getPixelRatio();
    cam.updateMatrixWorld();
    let i = 0;
    for (const [id, n] of this.nodes) {
      const d = n.data;
      n.move = Math.min(1, n.move + dt / MORPH_S);
      this.spot(d, v);
      if (n.move < 1) n.pos.lerpVectors(n.from, v, ease(n.move)); else n.pos.copy(v);
      const on = d.visible && !n.gone;
      const lit = !this.focus || this.focus.nodes.has(id);
      n.alpha = approach(n.alpha, on ? (lit ? (d.dim ? 0.4 : 1) : 0.16) : 0, dt, on ? 6 : 4);
      n.pulse = Math.max(0, n.pulse - dt * 1.3);
      if (n.gone && n.alpha < 0.01) { this.nodes.delete(id); continue; }
      n.hidden = n.alpha < 0.02 || this.behindGlobe(n.pos);
      v.copy(n.pos).project(cam);
      n.sx = (v.x * 0.5 + 0.5) * w; n.sy = (0.5 - v.y * 0.5) * h;
      if (v.z > 1) n.hidden = true;
      let r = 0, shape = 0;
      switch (d.kind) {
        case 'self': r = this.view === 'apps' ? 17 : this.view === 'lan' ? 17 : 8; shape = this.view === 'lan' ? 2 : 1; tint.copy(this.view === 'lan' ? deep : chalk); break;
        case 'app': r = 14 + 6 * d.weight; shape = 2; tint.copy(deep); break;
        case 'gateway': r = 22; shape = 2; tint.copy(deep); break;
        case 'device': r = 17; shape = 2; tint.copy(deep); break;
        case 'hop': r = 4.5; shape = 3; tint.copy(chalk); break;
        case 'host': r = 2.2 + 3.6 * d.weight; tint.copy(idle).lerp(n.sending ? up : down, Math.min(1, n.pulse * 1.4)); break;
        case 'group': break;
      }
      if (id === this.hover || (this.focus && d.select && lit && d.kind === 'host' && this.focus.nodes.size < 4)) r *= 1.25;
      n.r = r;
      if (i >= MAX_NODES) continue;
      this.place.setXYZ(i, n.pos.x, n.pos.y, n.pos.z);
      this.look.setXYZW(i, r * pr, n.hidden || !r ? 0 : n.alpha, d.kind === 'host' ? n.pulse : n.pulse * 0.35, shape);
      this.tint.setXYZ(i, tint.r, tint.g, tint.b);
      i++;
    }
    this.nodeMesh.geometry.instanceCount = i;
    this.place.needsUpdate = this.look.needsUpdate = this.tint.needsUpdate = true;
  }

  private behindGlobe(p: THREE.Vector3): boolean {
    const r = GLOBE_R * this.globeAt.r;
    if (r < 0.1) return false;
    const c = this.camera.position, dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z, len = Math.hypot(dx, dy, dz);
    const ox = c.x, oy = c.y - this.globeAt.y, oz = c.z;
    const b = (ox * dx + oy * dy + oz * dz) / len, disc = b * b - (ox * ox + oy * oy + oz * oz - r * r * 0.985);
    return disc > 0 && -b - Math.sqrt(disc) < len - r * 0.02 && -b + Math.sqrt(disc) > 0;
  }

  private moveEdges(dt: number) {
    const D = this.edgeData, a = new THREE.Vector3(), b = new THREE.Vector3(), c1 = new THREE.Vector3(), c2 = new THREE.Vector3(), t1 = new THREE.Vector3(), t2 = new THREE.Vector3();
    const centre = new THREE.Vector3(0, this.globeAt.y, 0), R = GLOBE_R * this.globeAt.r;
    const quiet = color('#8fb4ea'), hot = color(COLOR.chalk), tint = new THREE.Color();
    for (const [id, e] of this.edges) {
      const from = this.nodes.get(e.data.from), to = e.data.to === 'globe' ? null : this.nodes.get(e.data.to);
      const o = e.slot * EDGE_TEXELS * 4;
      const on = e.data.visible && !e.gone;
      const lit = !this.focus || this.focus.edges.has(id);
      e.glow = Math.max(0, e.glow - dt * 0.8);
      const rate = Math.min(1, Math.log10(e.rate + 1) / 6.5);
      const base = e.data.style === 'route' ? 0.95 : e.data.style === 'spoke' ? 0.16 : e.data.style === 'trunk' ? 0.34 : 0.17;
      const want = on ? (lit ? base + (e.data.style === 'route' ? 0 : rate * 0.38 + (this.focus ? 0.3 : 0)) : 0.03) : 0;
      e.alpha = approach(e.alpha, want, dt, 5);
      if (e.data.visible) e.reveal = Math.min(1.001, e.reveal + dt / (e.data.style === 'route' ? 0.5 : 0.9));
      if (!from || (!to && e.data.to !== 'globe') || (e.gone && e.alpha < 0.005)) {
        D[o + 19] = 0;
        this.edges.delete(id);
        this.freeSlots.push(e.slot);
        continue;
      }
      a.copy(from.pos);
      if (to) b.copy(to.pos); else b.set(0, this.globeAt.y - R, 0);
      const ground = (n: Node | null | undefined) => n?.data.spot.on === 'globe' && !n.data.spot.alt;
      const onGlobe = ground(from) && ground(to) && R > 1;
      e.arc = approach(e.arc, onGlobe ? 1 : 0, dt, 5);

      const span = a.distanceTo(b), bow = this.view === 'lan' && to ? 0.24 : e.data.style === 'link' ? 0.07 : 0;
      c1.lerpVectors(a, b, 1 / 3); c1.y += span * bow;
      c2.lerpVectors(a, b, 2 / 3); c2.y += span * bow;
      if (e.arc > 0.01) {
        t1.copy(a).sub(centre).normalize(); t2.copy(b).sub(centre).normalize();
        const w = Math.max(1e-4, t1.angleTo(t2)), sin = Math.sin(w) || 1e-4;
        const lift = R * (0.012 + (e.data.style === 'route' ? 0.1 : 0.2) * (w / Math.PI));
        // Control radius that puts the middle of the curve exactly `lift` above the ground
        const cr = (R + lift - 0.25 * R * Math.cos(w / 2)) / (0.75 * Math.cos(w / 6));
        const s1 = Math.sin((w * 2) / 3) / sin, s2 = Math.sin(w / 3) / sin;
        const p1 = new THREE.Vector3().addScaledVector(t1, s1).addScaledVector(t2, s2).multiplyScalar(cr).add(centre);
        const p2 = new THREE.Vector3().addScaledVector(t1, s2).addScaledVector(t2, s1).multiplyScalar(cr).add(centre);
        c1.lerp(p1, e.arc); c2.lerp(p2, e.arc);
      }
      e.length = span;
      a.toArray(D, o); c1.toArray(D, o + 4); c2.toArray(D, o + 8); b.toArray(D, o + 12);
      tint.copy(quiet).lerp(hot, e.data.style === 'route' ? 1 : e.glow * 0.4);
      D[o + 16] = tint.r; D[o + 17] = tint.g; D[o + 18] = tint.b; D[o + 19] = e.alpha;
      D[o + 20] = (e.data.style === 'route' ? 1.5 : 0.75 + rate * 1.1) * this.renderer.getPixelRatio();
      D[o + 21] = 1 / Math.max(0.6, span); D[o + 22] = e.reveal; D[o + 23] = on ? (lit ? 1 : 0.02) : 0;
    }
    this.edgeTexture.needsUpdate = true;
  }

  private shown = new Set<string>();
  private placeLabels(now: number) {
    if (now - this.labelCheck > 160) {
      this.labelCheck = now;
      const taken: [number, number, number, number][] = [], next = new Set<string>();
      const plain = (n: Node) => n.data.kind === 'host' || n.data.kind === 'hop' || n.data.kind === 'group';
      const { left, right, bottom, top } = this.insets, w = this.box.clientWidth, h = this.box.clientHeight;
      const score = (id: string, n: Node) =>
        (id === this.hover ? 100 : 0) + (this.focus?.nodes.has(id) ? 20 : 0) + (n.data.kind === 'self' ? 30 : n.data.kind === 'group' ? 28 : n.data.kind === 'hop' ? 25 : n.data.kind === 'host' ? 0 : 10)
        + (this.shown.has(id) ? 0.35 : 0) + n.pulse * 0.4 + n.data.weight * 2;
      const all = [...this.labels.keys()].flatMap((id) => { const n = this.nodes.get(id); return n ? [{ id, n, s: score(id, n) }] : []; }).sort((a, b) => b.s - a.s);
      // Icons always show, so they claim their space first.
      for (const { n } of all) if (!n.hidden && !plain(n)) taken.push([n.sx - n.r, n.sy - n.r, n.sx + n.r, n.sy + n.r]);
      let hosts = 0;
      for (const { id, n } of all) {
        const el = this.labels.get(id)!, text = el.lastElementChild as HTMLElement;
        const under = !plain(n) && !(n.data.kind === 'self' && this.view === 'world');
        const tw = text.offsetWidth, th = text.offsetHeight;
        const free = (x: number, y: number) => x > left - 10 && x + tw < w - right + 10 && y > top - 30 && y + th < h - bottom + 6
          && !taken.some((t) => x < t[2] && x + tw > t[0] && y < t[3] && y + th > t[1]);
        // To the right if there's room, else left, below or above.
        const spots = under ? [[-tw / 2, n.r + 3]] : [[n.r + 5, -th / 2], [-n.r - 5 - tw, -th / 2], [-tw / 2, n.r + 4], [-tw / 2, -n.r - 4 - th]];
        const inFocus = !this.focus || this.focus.nodes.has(id) || id === this.hover;
        const room = n.data.kind !== 'host' || id === this.hover || (this.view !== 'lan' && hosts < (this.focus ? 24 : 16));
        if (n.hidden || !inFocus || !room) continue;
        const spot = spots.find(([dx, dy]) => free(n.sx + dx, n.sy + dy)) ?? (id === this.hover || (n.data.kind === 'host' && this.focus && this.focus.nodes.size < 6) ? spots[0] : undefined);
        if (spot) {
          const x = n.sx + spot[0], y = n.sy + spot[1];
          text.style.left = `${spot[0]}px`;
          text.style.top = `${spot[1]}px`; taken.push([x - 3, y - 1, x + tw + 3, y + th + 1]); next.add(id); if (n.data.kind === 'host') hosts++; }
      }
      this.shown = next;
    }
    for (const [id, el] of this.labels) {
      const n = this.nodes.get(id);
      if (!n) { el.style.visibility = 'hidden'; continue; }
      el.style.visibility = n.hidden ? 'hidden' : 'visible';
      el.style.opacity = String(Math.min(1, n.alpha * 1.05));
      el.style.transform = `translate(${n.sx.toFixed(1)}px, ${n.sy.toFixed(1)}px)`;
      el.style.setProperty('--r', `${n.r}px`);
      el.toggleAttribute('data-shown', this.shown.has(id));
    }
  }

  // --- Pointer

  private pressed: { x: number; y: number } | null = null;

  private hit(e: PointerEvent): Node | null {
    const box = this.box.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
    let best: Node | null = null, bestD = Infinity;
    for (const n of this.nodes.values()) {
      if (n.hidden || !n.data.select || !n.data.visible) continue;
      const d = Math.hypot(n.sx - x, n.sy - y) - n.r;
      if (d < (e.pointerType === 'touch' ? 18 : 9) && d < bestD) { best = n; bestD = d; }
    }
    return best;
  }

  private onMove = (e: PointerEvent) => {
    if (this.pressed && Math.hypot(e.clientX - this.pressed.x, e.clientY - this.pressed.y) > 5) return;
    const n = this.pickingPlace ? null : this.hit(e);
    this.renderer.domElement.style.cursor = this.pickingPlace ? 'crosshair' : n ? 'pointer' : 'grab';
    if ((n?.data.id ?? null) !== this.hover) this.events.onHover(n?.data ?? null);
  };
  private onLeave = () => this.events.onHover(null);
  private onDown = (e: PointerEvent) => { this.pressed = { x: e.clientX, y: e.clientY }; };
  private onUp = (e: PointerEvent) => {
    const p = this.pressed;
    this.pressed = null;
    if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5) return;
    if (!this.pickingPlace) return this.events.onPick(this.hit(e)?.data ?? null);
    const box = this.box.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2), this.camera);
    const q = ray.intersectObject(this.globe)[0]?.point.normalize();
    if (q) this.events.onGlobe((Math.asin(q.y) * 180) / Math.PI, (Math.atan2(-q.z, q.x) * 180) / Math.PI);
  };

  private resize() {
    const w = Math.max(1, this.box.clientWidth), h = Math.max(1, this.box.clientHeight), pr = this.renderer.getPixelRatio();
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.viewport.set(w * pr, h * pr);
    this.pixelScale.value = pr;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}

function sameSpot(a: SceneNode['spot'], b: SceneNode['spot']): boolean {
  const p = a.on === 'globe' ? a.dir : a.at, q = b.on === 'globe' ? b.dir : b.at;
  return a.on === b.on && Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) < 1e-4;
}
