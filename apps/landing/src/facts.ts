type Manifest = {
  modelVersion: string; sizeBytes: number; threshold: number;
  quality: { minSharpness: number; maxDark: number; maxBright: number };
  evaluation: {
    counts: { test: { normal: number; anomalous: number } }; imageAuroc: number; pixelAuroc: number;
    test: { tp: number; fp: number; fn: number; tn: number }; testScores: [number, string | number, string][];
  };
  performance: { runtime: string; hardware: string; inferenceMsP50: number; inferenceMsP95: number; mobileInferenceMs: number | null };
};
export type Recorded = { file: string; label: string; score: number; threshold: number; modelVersion: string };

const ms = (v: number | null) => v === null ? "Not measured" : `${Math.round(v)} ms`;
const clean = (label: string | number) => label === "good" || label === 0;

/** Every test photo as one tick: undamaged parts above the line, damaged parts below it, the threshold through both. */
export function strip(m: Manifest, name: string) {
  const scores = m.evaluation.testScores.map(([s]) => s), all = [...scores, m.threshold];
  const low = Math.min(...all), high = Math.max(...all), pad = (high - low) * 0.03;
  const x = (v: number) => (((v - low + pad) / (high - low + pad * 2)) * 1000).toFixed(1);
  const ticks = m.evaluation.testScores.map(([s, label]) => {
    const good = clean(label), wrong = good === (s >= m.threshold);
    return `<line class="${good ? "good" : "bad"}${wrong ? " wrong" : ""}" x1="${x(s)}" x2="${x(s)}" y1="${good ? 8 : 52}" y2="${good ? 48 : 92}"/>`;
  }).join("");
  const { test: t, counts: { test: c } } = m.evaluation;
  return `<svg class="strip" viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label="${name}: scores of ${scores.length} test photos. ${t.tp} of ${c.anomalous} damaged parts are above the threshold and ${t.fp} of ${c.normal} undamaged parts are above it.">
    <line class="base" x1="0" x2="1000" y1="50" y2="50"/>${ticks}<line class="limit" x1="${x(m.threshold)}" x2="${x(m.threshold)}" y1="0" y2="100"/></svg>`;
}

export function facts(server: Manifest, phone: Manifest, recorded: Recorded | null, demo: string): Record<string, string> {
  const example = recorded ?? (() => {
    const row = server.evaluation.testScores.find(([, label, file]) => label === "scratch" && file === "007.png");
    if (!row) throw new Error("The manifest has no score for scratch/007.png");
    return { file: "scratch/007.png", label: "scratch", score: row[0], threshold: server.threshold, modelVersion: server.modelVersion };
  })();
  const values = [...server.evaluation.testScores.map(([s]) => s), example.threshold], low = Math.min(...values), high = Math.max(...values);
  const at = (v: number) => `${(((v - low) / (high - low)) * 100).toFixed(1)}%`;
  const of = (m: Manifest) => m.evaluation.test, count = server.evaluation.counts.test;
  return {
    demo,
    sharpness: server.quality.minSharpness.toFixed(1), dark: `${Math.round(server.quality.maxDark * 100)}%`, bright: `${Math.round(server.quality.maxBright * 100)}%`,
    score: example.score.toFixed(1), threshold: example.threshold.toFixed(1), scoreAt: at(example.score), thresholdAt: at(example.threshold),
    low: low.toFixed(1), high: high.toFixed(1), exampleFile: example.file, exampleModel: example.modelVersion,
    picture: recorded
      ? `<img id="photo" src="./recorded/photo.webp" alt="A metal nut from the test set, filed there as scratched" width="700" height="700" loading="lazy"><img id="heat" src="./recorded/heatmap.webp" alt="Heatmap over the same nut. Two areas stand out, at the upper right and the lower left." width="700" height="700" loading="lazy">`
      : `<p class="missing">The photo is not part of this copy. Its licence does not allow commercial use, so it is added only after the dataset is downloaded. The score beside it is the one in the evaluation file.</p>`,
    normal: `${count.normal}`, damaged: `${count.anomalous}`, total: `${count.normal + count.anomalous}`,
    found: `${of(server).tp} of ${count.anomalous}`, foundPhone: `${of(phone).tp} of ${count.anomalous}`,
    alarms: `${of(server).fp} of ${count.normal}`, alarmsPhone: `${of(phone).fp} of ${count.normal}`,
    missed: `${of(server).fn}`, auroc: server.evaluation.imageAuroc.toFixed(3), aurocPhone: phone.evaluation.imageAuroc.toFixed(3),
    pixel: server.evaluation.pixelAuroc.toFixed(3), pixelPhone: phone.evaluation.pixelAuroc.toFixed(3),
    time: `${ms(server.performance.inferenceMsP50)} / ${ms(server.performance.inferenceMsP95)}`, timePhone: `${ms(phone.performance.inferenceMsP50)} / ${ms(phone.performance.inferenceMsP95)}`,
    onPhone: ms(server.performance.mobileInferenceMs), onPhonePhone: ms(phone.performance.mobileInferenceMs),
    size: `${Math.round(server.sizeBytes / 1e6)} MB`, sizePhone: `${Math.round(phone.sizeBytes / 1e6)} MB`,
    runtime: server.performance.runtime.replace("onnxruntime", "ONNX Runtime"),
    strip: strip(server, "Server model"), stripPhone: strip(phone, "Phone model"),
  };
}
