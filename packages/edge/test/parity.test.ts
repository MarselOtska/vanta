import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assess, estimatePose, findRegions, inspect, type Manifest, measure, type Point, project, type Region, resize, type Run, type Vec } from "../src/index.ts";

// fixtures.json holds the answers of the Python service and of OpenCV. See fixtures.py.
type Case = { kind: string; width: number; height: number; sha256: string; resized: string; metrics: { sharpness: number; dark: number; bright: number }; quality: string; score?: number; regions?: Region[] };
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const fixtures = JSON.parse(read("./fixtures.json")) as { images: Case[]; map: { width: number; height: number; threshold: number; values: number[]; regions: Region[] }; poses: { corners: number[][]; t: number[]; truth: number[]; probe: Vec; probeAt: number[] }[] };
const manifest = JSON.parse(read("../../../models/manifests/metal_nut-patchcore-lite.json")) as Manifest & { file: string };

function picture({ kind, width, height }: Case) {
  const data = new Uint8Array(width * height * 3), div = (a: number, b: number) => Math.floor(a / b);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const ring = div((x - div(width, 2)) ** 2 + (y - div(height, 2)) ** 2, 400);
    let rgb = [(x * 7 + y * 3 + ring * 11) % 256, (div(x * y, 16) + ring * 5) % 256, (x * 2 + y * 5) % 256];
    if (kind === "dark") rgb = rgb.map((v) => div(v, 40));
    if (kind === "bright") rgb = rgb.map((v) => 255 - div(v, 40));
    if (kind === "flat") rgb = Array(3).fill(div(x * 100, width) + 60);
    data.set(rgb, (y * width + x) * 3);
  }
  return { width, height, data, channels: 3 as const };
}
const near = (a: Region[], b: Region[], digits: number) => {
  expect(a.length).toBe(b.length);
  a.forEach((r, i) => { for (const k of ["x", "y", "width", "height"] as const) expect(r[k]).toBeCloseTo(b[i][k], 6); expect(r.peak).toBeCloseTo(b[i].peak, digits); });
};

describe.each(fixtures.images)("$kind $width x $height", (c) => {
  const image = picture(c);
  it("prepares the photo as the Python service does", () => {
    expect(createHash("sha256").update(image.data).digest("hex")).toBe(c.sha256); // same input first
    const small = resize(image), expected = Buffer.from(c.resized, "base64");
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) for (let k = 0; k < 3; k++)
      expect(Math.abs(small[(y * 16 * 256 + x * 16) * 3 + k] - expected[(y * 16 + x) * 3 + k])).toBeLessThanOrEqual(1);
    const m = measure(small);
    expect(Math.abs(m.sharpness - c.metrics.sharpness)).toBeLessThanOrEqual(0.01 * c.metrics.sharpness + 0.05);
    expect(m.dark).toBeCloseTo(c.metrics.dark, 2); expect(m.bright).toBeCloseTo(c.metrics.bright, 2);
    expect(assess(small, manifest.quality)).toBe(c.quality);
  });
  // The network file is not in git, because it is made from a restricted dataset. Without it this check is reported as skipped.
  const model = fileURLToPath(new URL(`../../../models/artifacts/${manifest.file}`, import.meta.url));
  it.skipIf(!existsSync(model) || c.score === undefined)("scores the photo as the Python service does", async () => {
    const ort = await import("onnxruntime-node");
    const session = await ort.InferenceSession.create(model);
    const run: Run = async (input, dims) => {
      const out = Object.values(await session.run({ image: new ort.Tensor("float32", input, dims) })).map((t) => t.data as Float32Array);
      return { score: out.find((d) => d.length === 1)![0], map: out.find((d) => d.length > 1)! };
    };
    const got = await inspect(image, { ...manifest, quality: { minSharpness: 0, maxDark: 1, maxBright: 1 } }, run);
    expect(Math.abs(got.score! - c.score!)).toBeLessThan(0.05);
    expect(got.decision).toBe(c.score! > manifest.threshold ? "review_required" : "no_anomaly_flagged");
    expect(got.regions.length).toBe(c.regions!.length);
  }, 60_000);
});

it("finds the same regions", () => { const m = fixtures.map; near(findRegions(m.values, m.width, m.height, m.threshold), m.regions, 6); });

it.each(fixtures.poses)("agrees with OpenCV solvePnP at $truth", (p) => {
  const camera = { fx: 1000, fy: 1000, cx: 640, cy: 360 }, corners = p.corners.map(([x, y]): Point => ({ x, y }));
  const pose = estimatePose(corners, 0.05, camera)!;
  p.t.forEach((v, i) => expect(Math.abs(pose.t[i] - v)).toBeLessThan(0.002 * p.t[2]));
  const at = project(pose, camera, p.probe)!;
  expect(Math.hypot(at.x - p.probeAt[0], at.y - p.probeAt[1])).toBeLessThan(0.5);
});
