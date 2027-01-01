import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { active, AR, type Capture, type Db, estimatePose, inspect, install, type Manifest, type ModelFiles, type Outcome, outcome, type Pose, project, Queue, rotate, Tracker, type Vec } from "../src/index.ts";

const manifest = (version: string, over: Partial<Manifest> = {}): Manifest => ({ modelId: "m", modelVersion: version, category: "metal_nut", status: "experimental", sha256: "good-" + version, sizeBytes: 3, inputSize: 256, threshold: 1, pixelThreshold: 1, heatmapRange: [1, 2], quality: { minSharpness: 0, maxDark: 1, maxBright: 1 }, ...over });

describe("inference", () => {
  const gray = { width: 256, height: 256, channels: 3 as const, data: new Uint8Array(256 * 256 * 3).fill(120) };
  it("passes a network failure on instead of returning a result", async () => {
    await expect(inspect(gray, manifest("1"), async () => { throw new Error("no runtime"); })).rejects.toThrow("no runtime");
    await expect(inspect(gray, manifest("1"), async () => ({ score: NaN, map: new Float32Array(65536) }))).rejects.toThrow("unusable");
  });
  it("does not score a rejected photo", async () => {
    let ran = false;
    const r = await inspect(gray, manifest("1", { quality: { minSharpness: 5, maxDark: 1, maxBright: 1 } }), async () => { ran = true; return { score: 0, map: new Float32Array(65536) }; });
    expect(r).toMatchObject({ decision: "retake_required", quality: "blurred", score: null, inferenceMs: null });
    expect(ran).toBe(false);
  });
  it("refuses a photo that is too small", async () => { await expect(inspect({ ...gray, width: 100 }, manifest("1"), async () => ({ score: 0, map: new Float32Array() }))).rejects.toThrow(RangeError); });
});

describe("model versions", () => {
  function phone() {
    const disk = new Map<string, string>(), list: Manifest[] = [];
    const files: ModelFiles & { serve: (v: string) => string; downloads: number } = {
      downloads: 0, serve: (v) => "good-" + v,
      installed: async () => [...list], sizeAndHash: async (v) => disk.has(v) ? { size: 3, sha256: disk.get(v)! } : null,
      download: async (m) => { files.downloads++; disk.set(m.modelVersion, files.serve(m.modelVersion)); },
      record: async (m) => { const i = list.findIndex((x) => x.modelVersion === m.modelVersion); if (i >= 0) list.splice(i, 1); list.unshift(m); },
      remove: async (v) => { disk.delete(v); },
    };
    return { files, disk };
  }
  it("keeps the previous version when a download is damaged", async () => {
    const { files, disk } = phone();
    await install(files, manifest("1"));
    files.serve = () => "damaged";
    await expect(install(files, manifest("2"))).rejects.toThrow("does not match");
    expect(disk.has("2")).toBe(false);
    expect((await active(files, "metal_nut"))?.modelVersion).toBe("1");
  });
  it("rolls back, does not download again, and skips a file damaged later", async () => {
    const { files, disk } = phone();
    await install(files, manifest("1")); await install(files, manifest("2"));
    expect((await active(files, "metal_nut"))?.modelVersion).toBe("2");
    expect((await active(files, "metal_nut", ["2"]))?.modelVersion).toBe("1");
    await install(files, manifest("1")); // the server offers version 1 again
    expect(files.downloads).toBe(2);
    expect((await active(files, "metal_nut"))?.modelVersion).toBe("1");
    disk.set("1", "damaged");
    expect((await active(files, "metal_nut"))?.modelVersion).toBe("2");
  });
  it("has no model for an unsupported category", async () => { const { files } = phone(); await install(files, manifest("1")); expect(await active(files, "bearing")).toBeNull(); });
});

describe("offline queue", () => {
  const capture = (key: string): Capture => ({ key, image: key + ".jpg", assetId: "a", component: null, source: "live", capturedAt: "2027-01-01T00:00:00Z", edge: null });
  async function setup() {
    const sqlite = new DatabaseSync(":memory:"), clock = { now: 1000 };
    const db: Db = { run: async (q, ...a) => { sqlite.prepare(q).run(...a); }, all: async (q, ...a) => sqlite.prepare(q).all(...a) as never };
    const queue = new Queue(db, () => clock.now);
    await queue.open();
    return { db, queue, clock };
  }
  const stored = (id: string): Outcome => ({ kind: "stored", id });

  it("waits while offline and sends each photo once when the connection returns", async () => {
    const { queue } = await setup(), sent: string[] = [];
    await queue.add(capture("one")); await queue.add(capture("two")); await queue.add(capture("one"));
    expect(await queue.sync(async () => { throw new Error("network"); })).toBe(0);
    expect((await queue.list()).map((i) => i.state)).toEqual(["waiting", "waiting"]);
    const send = async (i: { key: string }) => { sent.push(i.key); return stored("id-" + i.key); };
    const [a, b] = await Promise.all([queue.sync(send, true), queue.sync(send, true)]); // two events at once
    expect([a, b]).toEqual([2, 2]); expect(sent.sort()).toEqual(["one", "two"]);
    expect(await queue.sync(send, true)).toBe(0);
  });
  it("sends again with the same key after the app was closed while sending", async () => {
    const { db, queue, clock } = await setup();
    await queue.add(capture("one"));
    await db.run("update captures set state = ?", "sending");
    const restarted = new Queue(db, () => clock.now);
    await restarted.open();
    expect(await restarted.sync(async (i) => stored(i.key))).toBe(1);
  });
  it("waits longer after each failure", async () => {
    const { queue, clock } = await setup();
    let calls = 0;
    const fail = async (): Promise<Outcome> => { calls++; return { kind: "offline" }; };
    await queue.add(capture("one"));
    await queue.sync(fail); await queue.sync(fail); expect(calls).toBe(1);
    clock.now += 5_000; await queue.sync(fail); expect(calls).toBe(2);
    clock.now += 5_000; await queue.sync(fail); expect(calls).toBe(2);
  });
  it("keeps a refused photo with the reason and goes on with the next", async () => {
    const { queue, clock } = await setup();
    await queue.add(capture("bad")); clock.now++; await queue.add(capture("good"));
    expect(await queue.sync(async (i) => i.key === "bad" ? { kind: "refused", message: "Not an image" } : stored("x"))).toBe(1);
    expect((await queue.list()).find((i) => i.key === "bad")).toMatchObject({ state: "refused", message: "Not an image" });
  });
  it("reads server answers", () => {
    expect(outcome(202, { id: "x" })).toEqual(stored("x")); expect(outcome(200, { id: "x" })).toEqual(stored("x"));
    expect(outcome(401, null).kind).toBe("signedOut"); expect(outcome(503, null).kind).toBe("offline"); expect(outcome(200, null).kind).toBe("offline");
    expect(outcome(422, { detail: "Too small" })).toEqual({ kind: "refused", message: "Too small" });
  });
});

describe("marker", () => {
  const camera = { fx: 900, fy: 900, cx: 320, cy: 240 }, size = 0.05, id = 7;
  /** Draws the printable marker as the camera would see it. */
  function photograph(pose: Pose | null) {
    const width = 640, height = 480, data = new Uint8ClampedArray(width * height * 4).fill(200);
    if (!pose) return { width, height, data };
    const svg = new AR.Dictionary("ARUCO_MIP_36h12").generateSVG(id);
    const rects = [...svg.matchAll(/<rect ([^>]*)\/?>/g)].map((m) => { const a = (n: string, d = 0) => Number(m[1].match(new RegExp(`(?:^|\\s)${n}="([\\d.]+)"`))?.[1] ?? d); return { x: a("x"), y: a("y"), w: a("width"), h: a("height"), white: /white|#fff/i.test(m[1]) }; });
    const units = rects[0].w, unit = size / (units - 2);
    const n = rotate(pose.q, [0, 0, 1]), ax = rotate(pose.q, [1, 0, 0]), ay = rotate(pose.q, [0, 1, 0]), dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const ray: Vec = [(x - camera.cx) / camera.fx, (y - camera.cy) / camera.fy, 1], k = dot(n, pose.t) / dot(n, ray);
      const at = ray.map((v, i) => v * k - pose.t[i]) as Vec, u = dot(at, ax) / unit + units / 2, v = units / 2 - dot(at, ay) / unit;
      const hit = rects.filter((r) => u >= r.x && u < r.x + r.w && v >= r.y && v < r.y + r.h).at(-1);
      if (hit) data.set([0, 1, 2].map(() => hit.white ? 255 : 0), (y * width + x) * 4);
    }
    return { width, height, data };
  }
  const tilted: Pose = { q: [0.0, 0.966, 0.2588, 0], t: [0.01, -0.01, 0.25], error: 0 };
  const see = (pose: Pose | null) => {
    const found = new AR.Detector({ dictionaryName: "ARUCO_MIP_36h12", maxHammingDistance: 3 }).detect(photograph(pose)).find((m) => m.id === id);
    return found ? estimatePose(found.corners, size, camera) : null;
  };
  it("is found in the picture, with the label where the marker is", () => {
    const pose = see(tilted)!;
    expect(pose).not.toBeNull();
    expect(Math.abs(pose.t[2] - 0.25)).toBeLessThan(0.006);
    const a = project(pose, camera, [0.03, 0.03, 0])!, b = project(tilted, camera, [0.03, 0.03, 0])!;
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(5);
  });
  it("fades the label when the marker is lost and starts fresh when it returns", () => {
    const tracker = new Tracker(), step = (at: number, pose: Pose | null) => { tracker.observe(pose, at); return tracker.update(at); };
    expect(step(0, see(null)).status).toBe("searching");
    expect(step(0.1, see(tilted))).toMatchObject({ status: "tracking", opacity: 1 });
    const fading = step(0.45, see(null));
    expect(fading.status).toBe("lost"); expect(fading.opacity).toBeLessThan(1);
    expect(step(0.8, null)).toMatchObject({ status: "searching", pose: null, opacity: 0 });
    const moved = { ...tilted, t: [0.05, 0, 0.3] as Vec };
    expect(step(1, moved).pose!.t).toEqual(moved.t);
  });
  it("ignores a pose that does not fit the corners", () => { const t = new Tracker(); t.observe({ ...tilted, error: 9 }, 0); expect(t.update(0).status).toBe("searching"); });
});
