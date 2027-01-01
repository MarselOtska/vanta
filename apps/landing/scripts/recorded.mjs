// Puts one test photo and the real answer of the running vision service into public/recorded, which git ignores.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const name = process.argv[2] ?? "scratch/007.png";
const source = new URL(`../../../data/mvtec/metal_nut/test/${name}`, import.meta.url), out = new URL("../public/recorded/", import.meta.url);
const form = new FormData();
form.set("image", new Blob([readFileSync(source)], { type: "image/png" }), "photo.png");
form.set("category", "metal_nut");
form.set("inspectionId", randomUUID());
const answer = await fetch(`${process.env.VISION_URL ?? "http://127.0.0.1:8090"}/v1/inspect`, { method: "POST", body: form, headers: { "x-vanta-key": process.env.VISION_SERVICE_KEY ?? "local-development-vision-key" } });
if (!answer.ok) throw new Error(`The vision service answered ${answer.status}: ${await answer.text()}`);
const result = await answer.json();
if (!result.heatmapPngBase64) throw new Error(`No heatmap: ${result.decision}`);
mkdirSync(out, { recursive: true });
writeFileSync(new URL("heatmap.png", out), Buffer.from(result.heatmapPngBase64, "base64"));
for (const [from, to] of [[source, "photo.webp"], [new URL("heatmap.png", out), "heatmap.webp"]])
  execFileSync("cwebp", ["-quiet", "-q", "84", from.pathname, "-o", new URL(to, out).pathname]);
rmSync(new URL("heatmap.png", out));
writeFileSync(new URL("result.json", out), JSON.stringify({ file: name, label: name.split("/")[0], score: result.anomalyScore, threshold: result.threshold, modelVersion: result.modelVersion }, null, 2));
console.log(`${name}: ${result.anomalyScore.toFixed(2)} against ${result.threshold.toFixed(2)} (${result.decision})`);
