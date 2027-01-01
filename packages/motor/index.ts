import {
  ACESFilmicToneMapping, Box3, BoxGeometry, type BufferGeometry, CylinderGeometry, DirectionalLight, ExtrudeGeometry, Group, LatheGeometry,
  Mesh, MeshStandardMaterial, Object3D, Path, PCFShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Raycaster, Scene, ShadowMaterial,
  Shape, SphereGeometry, TorusGeometry, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

import { type Part, parts } from "./parts";

export { type Part, partLabel, parts } from "./parts";

/** Frame-rate independent smoothing. */
export const damp = (current: number, target: number, lambda: number, delta: number) => current + (target - current) * (1 - Math.exp(-lambda * delta));

const TAU = Math.PI * 2;
// Where each part travels in the exploded view, along the motor axis.
const travel: Record<Part, [number, number, number]> = {
  fan: [-2.35, 0, 0], housing: [-0.95, 0, 0], "terminal-box": [-0.95, 0.55, 0], stator: [0.6, 0, 0], rotor: [1.75, 0, 0], bearings: [2.1, 0, 0], shaft: [3.2, 0, 0],
};

const steel = () => new MeshStandardMaterial({ color: "#687079", metalness: 0.75, roughness: 0.36 });
const bright = () => new MeshStandardMaterial({ color: "#BAC2C9", metalness: 0.95, roughness: 0.21 });
const copper = () => new MeshStandardMaterial({ color: "#B87347", metalness: 0.9, roughness: 0.28 });
const dark = () => new MeshStandardMaterial({ color: "#2B3138", metalness: 0.5, roughness: 0.55 });

/** A ring whose edge can carry teeth, extruded along the motor axis and centred on it. */
function ring(outer: (a: number) => number, inner: (a: number) => number, length: number, steps: number) {
  const trace = <T extends Path>(path: T, r: (a: number) => number) => {
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * TAU, d = r(a);
      if (i) path.lineTo(Math.cos(a) * d, Math.sin(a) * d); else path.moveTo(d, 0);
    }
    return path;
  };
  const shape = trace(new Shape(), outer);
  shape.holes.push(trace(new Path(), inner));
  return new ExtrudeGeometry(shape, { depth: length, bevelEnabled: false, curveSegments: 1 }).translate(0, 0, -length / 2).rotateY(Math.PI / 2);
}
const teeth = (count: number, low: number, high: number, duty: number) => (a: number) => ((a / TAU) * count) % 1 < duty ? high : low;
const axial = (r: number, length: number, segments = 48) => new CylinderGeometry(r, r, length, segments).rotateZ(Math.PI / 2);

/** The demo motor, about 3 units wide, axis on X, Y up. Every part is a named group. An illustration, not a survey of a real machine. */
export function buildMotor(detail: "full" | "light" = "full") {
  const s = detail === "full" ? 1 : 0.5;
  const motor = new Group();
  const group = {} as Record<Part, Group>;
  for (const name of parts) { group[name] = new Group(); group[name].name = name; motor.add(group[name]); }
  const add = (part: Part, geometry: BufferGeometry, material: MeshStandardMaterial, x = 0, y = 0, z = 0) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true;
    group[part].add(mesh);
    return mesh;
  };

  const shell = steel();
  add("housing", ring(teeth(40, 0.8, 0.91, 0.42), () => 0.74, 1.7, 480 * s), shell);
  for (const x of [-0.88, 0.88]) add("housing", ring(() => 0.9, () => (x > 0 ? 0.24 : 0.7), 0.1, 96 * s), shell, x);
  for (const x of [-0.6, 0.6]) for (const z of [-0.62, 0.62]) add("housing", new BoxGeometry(0.34, 0.12, 0.36), shell, x, -0.92, z);
  for (let i = 0; i < 6; i++) add("housing", axial(0.035, 0.06, 6), bright(), 0.95, Math.sin((i / 6) * TAU) * 0.76, Math.cos((i / 6) * TAU) * 0.76);

  add("stator", ring(() => 0.735, teeth(24, 0.66, 0.5, 0.55), 1.15, 384 * s), dark());
  const wire = copper();
  for (const x of [-0.64, 0.64]) for (let i = 0; i < 24; i++) {
    const a = ((i + 0.5) / 24) * TAU;
    add("stator", new TorusGeometry(0.075, 0.03, 8, 18 * s), wire, x, Math.cos(a) * 0.59, Math.sin(a) * 0.59).rotation.set(-a, 0, 0);
  }

  add("rotor", ring(teeth(28, 0.45, 0.475, 0.7), () => 0.135, 1.1, 336 * s), steel());
  const cage = copper();
  for (const x of [-0.59, 0.59]) add("rotor", ring(() => 0.44, () => 0.27, 0.08, 64 * s), cage, x);

  const race = bright(), balls = bright();
  for (const x of [-0.76, 0.76]) {
    add("bearings", ring(() => 0.24, () => 0.2, 0.13, 64 * s), race, x);
    add("bearings", ring(() => 0.155, () => 0.125, 0.13, 64 * s), race, x);
    for (let i = 0; i < 9; i++) add("bearings", new SphereGeometry(0.034, 18 * s, 12 * s), balls, x, Math.cos((i / 9) * TAU) * 0.178, Math.sin((i / 9) * TAU) * 0.178);
  }

  const blade = dark();
  add("fan", axial(0.17, 0.16, 48 * s), blade, -1.12);
  add("fan", ring(() => 0.72, () => 0.68, 0.05, 96 * s), blade, -1.12);
  for (let i = 0; i < 9; i++) {
    const pivot = new Group();
    const vane = new Mesh(new BoxGeometry(0.13, 0.54, 0.018), blade);
    vane.position.y = 0.43; vane.rotation.y = 0.62; vane.castShadow = true;
    pivot.position.x = -1.12; pivot.rotation.x = (i / 9) * TAU; pivot.add(vane); group.fan.add(pivot);
  }

  const profile = [[0, -1.24], [0.08, -1.24], [0.095, -1.2], [0.095, -0.86], [0.122, -0.84], [0.122, 0.84], [0.1, 0.86], [0.1, 1.52], [0.085, 1.56], [0, 1.56]];
  add("shaft", new LatheGeometry(profile.map(([x, y]) => new Vector2(x, y)), 64 * s).rotateZ(-Math.PI / 2), bright());
  add("shaft", new BoxGeometry(0.4, 0.03, 0.05), dark(), 1.28, 0.1, 0);

  const box = steel();
  add("terminal-box", new BoxGeometry(0.62, 0.24, 0.46), box, 0.1, 1.0, 0);
  add("terminal-box", new BoxGeometry(0.68, 0.05, 0.52), dark(), 0.1, 1.145, 0);
  for (const z of [-0.1, 0.1]) add("terminal-box", axial(0.055, 0.14, 20), bright(), 0.47, 0.98, z);

  return { motor, group };
}

export type View = {
  /** 0 assembled, 1 exploded. */
  explode?: number; selected?: Part | null; isolate?: boolean;
  /** Turns per second of rotor, shaft and fan. */
  spin?: number; yaw?: number; distance?: number; shift?: number;
};
type Options = {
  view?: View; interactive?: boolean; light?: boolean; reducedMotion?: boolean;
  onSelect?: (part: Part | null) => void;
  /** Screen position of each part's centre, in CSS pixels, after every drawn frame. */
  onLabels?: (at: Record<Part, { x: number; y: number }>) => void;
};

/** Draws the motor into a canvas. It renders only while something moves. Throws where WebGL is missing, so callers can show a list instead. */
export function mountMotor(canvas: HTMLCanvasElement, options: Options = {}) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFShadowMap;
  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const studio = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = studio.texture; scene.environmentIntensity = 0.55;
  const camera = new PerspectiveCamera(32, 1, 0.05, 100);
  const home = new Vector3(4.5, 2.4, 6);
  camera.position.copy(home);

  const key = new DirectionalLight("#ffffff", 2.6);
  key.position.set(3, 6, 4); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.radius = 6; key.shadow.bias = -0.0008;
  Object.assign(key.shadow.camera, { left: -6, right: 6, top: 4, bottom: -4, far: 16 });
  const rim = new DirectionalLight("#9fc4ff", 1.4); rim.position.set(-5, 2, -5);
  const floor = new Mesh(new PlaneGeometry(30, 30), new ShadowMaterial({ opacity: 0.42 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -0.99; floor.receiveShadow = true;
  const { motor, group } = buildMotor(options.light ? "light" : "full");
  const stage = new Object3D(); stage.add(motor);
  scene.add(key, rim, floor, stage);

  const centre = {} as Record<Part, Vector3>;
  const materials = {} as Record<Part, MeshStandardMaterial[]>;
  for (const p of parts) {
    centre[p] = new Box3().setFromObject(group[p]).getCenter(new Vector3());
    const set = new Set<MeshStandardMaterial>();
    group[p].traverse((o) => { if (o instanceof Mesh) set.add(o.material as MeshStandardMaterial); });
    materials[p] = [...set];
  }
  // The bearings sit at both ends, so their label follows the drive-end one.
  centre.bearings.x = 0.76;

  const target: Required<View> = { explode: 0, selected: null, isolate: false, spin: 0, yaw: 0, distance: 1, shift: 0, ...options.view };
  const now = { explode: target.explode, yaw: target.yaw, distance: target.distance * (1 + target.explode * 0.55), shift: target.shift };
  const fade = Object.fromEntries(parts.map((p) => [p, 1])) as Record<Part, number>;

  const controls = options.interactive ? new OrbitControls(camera, canvas) : null;
  if (controls) { controls.enablePan = false; controls.enableZoom = false; controls.minPolarAngle = 0.5; controls.maxPolarAngle = 1.72; controls.addEventListener("change", () => wake()); }

  let frame = 0, last = 0, disposed = false, visible = true;
  const wake = () => { if (!frame && !disposed && visible) { last = performance.now(); frame = requestAnimationFrame(draw); } };

  function draw(time: number) {
    frame = 0;
    const delta = Math.min((time - last) / 1000, 0.05); last = time;
    const still = options.reducedMotion;
    let moving = false;
    const ease = (from: number, to: number, lambda: number) => {
      const next = still ? to : damp(from, to, lambda, delta);
      if (Math.abs(next - to) < 0.0005) return to;
      moving = true; return next;
    };
    // Lambda 4 covers 99% of the way in about 1.2 seconds.
    now.explode = ease(now.explode, target.explode, 4);
    now.yaw = ease(now.yaw, target.yaw, 5);
    now.shift = ease(now.shift, target.shift, 5);
    now.distance = ease(now.distance, target.distance * (1 + target.explode * 0.55), 4);
    for (const p of parts) {
      const [x, y, z] = travel[p], e = now.explode;
      group[p].position.set((x - 0.35) * e, y * e, z * e);
      fade[p] = ease(fade[p], target.isolate && target.selected && target.selected !== p ? 0.06 : 1, 8);
      for (const m of materials[p]) {
        const see = fade[p] < 1;
        if (m.transparent !== see) { m.transparent = see; m.needsUpdate = true; }
        m.opacity = fade[p]; m.depthWrite = !see;
        m.emissive.set(target.selected === p ? "#b9f55b" : "#000000"); m.emissiveIntensity = 0.16;
      }
      group[p].traverse((o) => { o.castShadow = fade[p] > 0.5; });
    }
    if (target.spin && !still) {
      for (const p of ["rotor", "shaft", "fan"] as const) group[p].rotation.x += target.spin * TAU * delta;
      moving = true;
    }
    stage.rotation.y = now.yaw; stage.position.x = now.shift;
    camera.position.setLength(home.length() * now.distance * fit);
    camera.lookAt(0, 0, 0);
    renderer.render(scene, camera);
    if (options.onLabels) {
      const w = canvas.clientWidth, h = canvas.clientHeight, at = {} as Record<Part, { x: number; y: number }>;
      for (const p of parts) {
        const v = centre[p].clone().add(group[p].position).applyMatrix4(stage.matrixWorld).project(camera);
        at[p] = { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h };
      }
      options.onLabels(at);
    }
    if (moving) frame = requestAnimationFrame(draw);
  }

  let fit = 1;
  const resize = new ResizeObserver(() => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, options.light ? 1.5 : 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    fit = Math.max(1, 1.35 / camera.aspect); // Narrow screens step back so the axis stays in frame.
    wake();
  });
  resize.observe(canvas);
  const seen = new IntersectionObserver(([e]) => { visible = e!.isIntersecting; wake(); });
  seen.observe(canvas);

  const ray = new Raycaster();
  let down: [number, number] | null = null;
  const press = (e: PointerEvent) => { down = [e.clientX, e.clientY]; };
  const release = (e: PointerEvent) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2), camera);
    const hit = ray.intersectObject(motor, true).find((h) => { let o: Object3D | null = h.object; while (o && !(o.name in fade)) o = o.parent; return o && fade[o.name as Part] > 0.5; });
    let o: Object3D | null = hit?.object ?? null;
    while (o && !(o.name in fade)) o = o.parent;
    options.onSelect?.((o?.name as Part) ?? null);
  };
  if (options.onSelect) { canvas.addEventListener("pointerdown", press); canvas.addEventListener("pointerup", release); }

  return {
    set(view: View) { Object.assign(target, view); wake(); },
    resetView() { camera.position.copy(home); controls?.update(); wake(); },
    triangles: () => renderer.info.render.triangles,
    dispose() {
      disposed = true; cancelAnimationFrame(frame); resize.disconnect(); seen.disconnect(); controls?.dispose();
      canvas.removeEventListener("pointerdown", press); canvas.removeEventListener("pointerup", release);
      scene.traverse((o) => { if (o instanceof Mesh) { o.geometry.dispose(); (o.material as MeshStandardMaterial).dispose(); } });
      studio.dispose(); pmrem.dispose(); renderer.dispose();
    },
  };
}
export type Motor = ReturnType<typeof mountMotor>;
