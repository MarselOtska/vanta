import { assess, findRegions, type Limits, type Pixels, type Quality, type Region, resize, SIZE, toTensor } from "./image.ts";

export type Manifest = { modelId: string; modelVersion: string; category: string; status: string; sha256: string; sizeBytes: number; inputSize: number; threshold: number; pixelThreshold: number; heatmapRange: [number, number]; quality: Limits };
export type Decision = "review_required" | "no_anomaly_flagged" | "retake_required";
export type Result = { modelVersion: string; quality: Quality; decision: Decision; score: number | null; inferenceMs: number | null; regions: Region[]; map: Float32Array | null };
/** Runs the network. The app gives the native ONNX Runtime, the tests give the Node one. */
export type Run = (input: Float32Array, dims: number[]) => Promise<{ score: number; map: Float32Array }>;

/** A rejected photo is never scored, and a network that throws never becomes a result: the error goes to the caller. */
export async function inspect(image: Pixels, model: Manifest, run: Run, now: () => number = () => performance.now()): Promise<Result> {
  if (model.inputSize !== SIZE) throw new Error(`Model ${model.modelVersion} expects ${model.inputSize}px images`);
  const rgb = resize(image), quality = assess(rgb, model.quality);
  if (quality !== "acceptable") return { modelVersion: model.modelVersion, quality, decision: "retake_required", score: null, inferenceMs: null, regions: [], map: null };
  const input = toTensor(rgb), start = now();
  const { score, map } = await run(input, [1, 3, SIZE, SIZE]);
  const inferenceMs = now() - start;
  if (!Number.isFinite(score) || map.length !== SIZE * SIZE) throw new Error("The model returned an unusable result");
  return { modelVersion: model.modelVersion, quality, decision: score > model.threshold ? "review_required" : "no_anomaly_flagged", score, inferenceMs, regions: findRegions(map, SIZE, SIZE, model.pixelThreshold), map };
}

export type ModelFiles = {
  /** Every downloaded manifest, newest first. */
  installed(): Promise<Manifest[]>;
  sizeAndHash(version: string): Promise<{ size: number; sha256: string } | null>;
  download(manifest: Manifest): Promise<void>;
  record(manifest: Manifest): Promise<void>;
  remove(version: string): Promise<void>;
};
async function intact(files: ModelFiles, m: Manifest) {
  const f = await files.sizeAndHash(m.modelVersion);
  return !!f && f.size === m.sizeBytes && f.sha256 === m.sha256;
}
/** Downloads a version and records it only when size and hash match. A bad file is removed and the previous version stays in use. */
export async function install(files: ModelFiles, m: Manifest) {
  if (!(await intact(files, m))) {
    await files.download(m);
    if (!(await intact(files, m))) { await files.remove(m.modelVersion); throw new Error("The downloaded model does not match its published hash. The previous version stays in use."); }
  }
  await files.record(m);
}
/** The version to run: the newest intact one, or the newest intact one that is not blocked after a rollback. */
export async function active(files: ModelFiles, category: string, blocked: readonly string[] = []) {
  for (const m of await files.installed()) if (m.category === category && !blocked.includes(m.modelVersion) && (await intact(files, m))) return m;
  return null;
}
