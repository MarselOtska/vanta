// Pose of a flat square marker of known size. Camera axes as in OpenCV: x right, y down, z forward.
export type Vec = [number, number, number];
export type Quat = [number, number, number, number]; // w, x, y, z
export type Point = { x: number; y: number };
export type Camera = { fx: number; fy: number; cx: number; cy: number };
export type Pose = { q: Quat; t: Vec; error: number };

export function rotate(q: Quat, v: Vec): Vec {
  const [w, x, y, z] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
}
export const multiply = (a: Quat, b: Quat): Quat => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
export function normalise(q: Quat): Quat { const n = Math.hypot(...q) || 1; return q.map((v) => v / n) as Quat; }

/** Pixel position of a point given in marker coordinates, in metres. Null when it is behind the camera. */
export function project(pose: { q: Quat; t: Vec }, camera: Camera, v: Vec): Point | null {
  const r = rotate(pose.q, v), z = r[2] + pose.t[2];
  return z <= 1e-6 ? null : { x: camera.fx * (r[0] + pose.t[0]) / z + camera.cx, y: camera.fy * (r[1] + pose.t[1]) / z + camera.cy };
}

/** Corners as the marker is read: top left, top right, bottom right, bottom left. The marker z axis points out of the paper. */
export function markerCorners(size: number): Vec[] { const h = size / 2; return [[-h, h, 0], [h, h, 0], [h, -h, 0], [-h, -h, 0]]; }

function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length, m = a.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-14) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = m[r][c] / m[c][c]; for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k]; }
  }
  return m.map((r, i) => r[n] / r[i]);
}
function fromMatrix(a: Vec, b: Vec, c: Vec): Quat { // columns
  const t = a[0] + b[1] + c[2];
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; return normalise([s / 4, (b[2] - c[1]) / s, (c[0] - a[2]) / s, (a[1] - b[0]) / s]); }
  if (a[0] > b[1] && a[0] > c[2]) { const s = Math.sqrt(1 + a[0] - b[1] - c[2]) * 2; return normalise([(b[2] - c[1]) / s, s / 4, (b[0] + a[1]) / s, (c[0] + a[2]) / s]); }
  if (b[1] > c[2]) { const s = Math.sqrt(1 + b[1] - a[0] - c[2]) * 2; return normalise([(c[0] - a[2]) / s, (b[0] + a[1]) / s, s / 4, (c[1] + b[2]) / s]); }
  const s = Math.sqrt(1 + c[2] - a[0] - b[1]) * 2; return normalise([(a[1] - b[0]) / s, (c[0] + a[2]) / s, (c[1] + b[2]) / s, s / 4]);
}
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s];

function residuals(pose: { q: Quat; t: Vec }, camera: Camera, object: Vec[], corners: Point[]) {
  return object.flatMap((v, i) => { const p = project(pose, camera, v); return p ? [p.x - corners[i].x, p.y - corners[i].y] : [1e3, 1e3]; });
}
const nudge = (p: { q: Quat; t: Vec }, d: number[]) => ({ q: normalise(multiply(normalise([1, d[0] / 2, d[1] / 2, d[2] / 2]), p.q)), t: [p.t[0] + d[3], p.t[1] + d[4], p.t[2] + d[5]] as Vec });

/** Levenberg-Marquardt on the reprojection error from one starting pose. */
function refine(start: { q: Quat; t: Vec }, camera: Camera, object: Vec[], corners: Point[]): Pose {
  let pose = start, r = residuals(pose, camera, object, corners), cost = r.reduce((s, v) => s + v * v, 0), damping = 1e-3;
  for (let k = 0; k < 30; k++) {
    const step = 1e-6, columns = [0, 1, 2, 3, 4, 5].map((i) => { const d = [0, 0, 0, 0, 0, 0]; d[i] = step; return residuals(nudge(pose, d), camera, object, corners).map((v, j) => (v - r[j]) / step); });
    const normal = columns.map((a, i) => columns.map((b, j) => a.reduce((s, v, n) => s + v * b[n], 0) * (i === j ? 1 + damping : 1)));
    const d = solve(normal, columns.map((a) => -a.reduce((s, v, n) => s + v * r[n], 0)));
    if (!d) break;
    const next = nudge(pose, d), nr = residuals(next, camera, object, corners), nc = nr.reduce((s, v) => s + v * v, 0);
    if (nc < cost) { const gain = cost - nc; pose = next; r = nr; cost = nc; damping /= 5; if (gain < 1e-12) break; } else { damping *= 5; if (damping > 1e8) break; }
  }
  return { ...pose, error: Math.sqrt(cost / object.length) };
}

/**
 * Four corners give an exact homography, which gives a first pose. A flat square seen from far away also fits a mirrored tilt almost as well,
 * so both are refined and the one with the smaller reprojection error wins.
 */
export function estimatePose(corners: Point[], size: number, camera: Camera): Pose | null {
  const object = markerCorners(size), a: number[][] = [], b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [X, Y] = object[i], u = (corners[i].x - camera.cx) / camera.fx, v = (corners[i].y - camera.cy) / camera.fy;
    a.push([X, Y, 1, 0, 0, 0, -u * X, -u * Y], [0, 0, 0, X, Y, 1, -v * X, -v * Y]); b.push(u, v);
  }
  const h = solve(a, b);
  if (!h) return null;
  const h1: Vec = [h[0], h[3], h[6]], h2: Vec = [h[1], h[4], h[7]], s = 2 / (Math.hypot(...h1) + Math.hypot(...h2));
  const x = scale(h1, 1 / Math.hypot(...h1));
  let y: Vec = scale(h2, 1 / Math.hypot(...h2));
  const z0 = cross(x, y), z = scale(z0, 1 / Math.hypot(...z0)); y = cross(z, x);
  const first = refine({ q: fromMatrix(x, y, z), t: [h[2] * s, h[5] * s, s] }, camera, object, corners);
  // The other candidate has the marker normal mirrored about the line of sight.
  const n = rotate(first.q, [0, 0, 1]), sight = scale(first.t, 1 / Math.hypot(...first.t)), dot = n[0] * sight[0] + n[1] * sight[1] + n[2] * sight[2];
  const m: Vec = [2 * dot * sight[0] - n[0], 2 * dot * sight[1] - n[1], 2 * dot * sight[2] - n[2]];
  const turn = normalise([1 + n[0] * m[0] + n[1] * m[1] + n[2] * m[2], ...cross(n, m)]);
  const second = refine({ q: multiply(turn, first.q), t: first.t }, camera, object, corners);
  const best = second.error < first.error ? second : first;
  return Number.isFinite(best.error) && best.t[2] > 0 ? best : null;
}

/** Without a calibration profile the focal length follows from the field of view the camera reports. */
export const cameraFromFov = (width: number, height: number, horizontalDegrees: number): Camera => {
  const f = width / 2 / Math.tan(horizontalDegrees * Math.PI / 360);
  return { fx: f, fy: f, cx: width / 2, cy: height / 2 };
};
/** Calibration with one photo of the marker, held flat to the lens at a measured distance. */
export function calibrate(corners: Point[], size: number, distance: number, width: number, height: number): Camera {
  const side = [0, 1, 2, 3].reduce((s, i) => s + Math.hypot(corners[i].x - corners[(i + 1) % 4].x, corners[i].y - corners[(i + 1) % 4].y), 0) / 4;
  const f = side * distance / size;
  return { fx: f, fy: f, cx: width / 2, cy: height / 2 };
}
