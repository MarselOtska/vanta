import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

// Read at build time from the committed manifests, so the page can only show numbers that an evaluation run wrote.
async function manifests() {
  const dir = path.join(process.cwd(), "../../models/manifests");
  const names = (await readdir(dir)).filter((n) => n.endsWith(".json") && !n.endsWith(".split.json")).sort();
  const all = await Promise.all(names.map(async (n) => JSON.parse(await readFile(path.join(dir, n), "utf8"))));
  return all.sort((a, b) => b.status.localeCompare(a.status)); // supported before experimental
}
const f = (v: number | null | undefined, d = 3, unit = "") => v == null ? "Not measured" : v.toFixed(d) + unit;

export default async function Page() {
  const models = await manifests();
  return (
    <>
      <h1>Model lab</h1>
      <p className="lead">Every number comes from the evaluation run stored with the model. Thresholds were set on validation images, then the held-out test images were scored once.</p>
      {models.length === 0 && <p>No model has been evaluated yet.</p>}
      {models.map((m) => {
        const e = m.evaluation, t = e.test, p = m.performance;
        const groups = Object.entries(Object.groupBy(e.testScores as [number, string, string][], (s) => s[1]));
        groups.sort(([a], [b]) => (a === "good" ? -1 : b === "good" ? 1 : a.localeCompare(b)));
        const max = Math.max(...e.testScores.map((s: [number]) => s[0]), m.threshold) * 1.05;
        return (
          <section key={m.modelVersion} className="model">
            <h2 className="mono">{m.modelVersion}</h2>
            <p className="muted">{m.status === "supported" ? "Used for inspections" : "Experimental, not used for inspections"}</p>
            <figure>
              <figcaption>Each mark is one test image. Marks right of the line are flagged.</figcaption>
              <div className="strips" role="img" aria-label={`Test scores by group. Threshold ${f(m.threshold, 1)}. ${t.fp} normal images wrongly flagged, ${t.fn} anomalous images missed.`}>
                {groups.map(([name, scores]) => <div key={name}><span>{name === "good" ? "normal" : name} ({scores!.length})</span>
                  <div className="strip"><i className="tick" style={{ left: `${(m.threshold / max) * 100}%` }} />
                    {scores!.map((s) => <i key={s[2]} className={(s[0] > m.threshold) === (name !== "good") ? "dot" : "dot wrong"} style={{ left: `${(s[0] / max) * 100}%` }} />)}</div></div>)}
              </div>
              <p className="legend"><span><i className="dot" /> Correct</span><span><i className="dot wrong" /> Wrong side of the threshold</span><span>Threshold {f(m.threshold, 1)}</span></p>
            </figure>
            <table><tbody>
              <tr><th>Missed anomalies</th><td>{t.fn} of {t.fn + t.tp}</td><th>Model time, median</th><td>{f(p.inferenceMsP50, 0, " ms")}</td></tr>
              <tr><th>False alarms</th><td>{t.fp} of {t.fp + t.tn}</td><th>Model time, 95th percentile</th><td>{f(p.inferenceMsP95, 0, " ms")}</td></tr>
              <tr><th>Image AUROC</th><td>{f(e.imageAuroc)}</td><th>Peak memory</th><td>{f(p.peakMemoryMb, 0, " MB")}</td></tr>
              <tr><th>Pixel AUROC</th><td>{f(e.pixelAuroc)}</td><th>Time on a phone</th><td>{f(p.mobileInferenceMs, 0, " ms")}</td></tr>
            </tbody></table>
            <p className="muted">{p.device}, {p.runtime}, {p.hardware}</p>
          </section>);
      })}
    </>
  );
}
