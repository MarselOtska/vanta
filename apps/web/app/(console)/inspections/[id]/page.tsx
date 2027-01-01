"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { partLabel, parts } from "@vanta/motor/parts";
import Link from "next/link";
import { use, useState } from "react";
import { call, can, decisionLabel, type Detail, num, stateLabel, type Summary, time } from "@/lib/api";
import { Failure, Photo, ScoreRule, Source, StateTag } from "@/lib/ui";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["inspection", id], queryFn: () => call<Detail>(`/inspections/${id}`), refetchInterval: 240_000 });
  const [heat, setHeat] = useState(70);
  const [boxes, setBoxes] = useState(true);
  const [note, setNote] = useState("");
  const done = (d: Detail) => { client.setQueryData(["inspection", id], d); client.invalidateQueries({ queryKey: ["overview"] }); client.invalidateQueries({ queryKey: ["queue"] }); };
  const decide = useMutation({
    mutationFn: (confirm: boolean) => call<Detail>(`/inspections/${id}/decision`, { method: "POST", json: { confirm, version: q.data!.version, note } }),
    onSuccess: done, onError: () => q.refetch(),
  });
  const retry = useMutation({ mutationFn: () => call<Detail>(`/inspections/${id}/retry`, { method: "POST" }), onSuccess: done });

  const link = useMutation({ mutationFn: (component: string) => call<Detail>(`/inspections/${id}/component`, { method: "PUT", json: { component: component || null } }), onSuccess: done });
  const erase = useMutation({ mutationFn: (reason: string) => call<Detail>(`/inspections/${id}/delete-images`, { method: "POST", json: { reason } }), onSuccess: done });
  const next = useQuery({ queryKey: ["queue", "next"], enabled: can("review"), queryFn: () => call<{ items: Summary[] }>("/inspections?state=ReviewRequired&pageSize=2") });

  if (q.error) return <Failure error={q.error.message.includes("404") ? new Error("This inspection does not exist or belongs to another organisation.") : q.error} retry={() => q.refetch()} />;
  if (!q.data) return <p className="muted" role="status">Loading the inspection</p>;
  const x = q.data;
  const flagged = x.decision === "review_required";
  const reviewer = can("review");
  const closed = ["Reviewed", "Rejected", "WorkOrderCreated", "NeedsRetake", "Failed"].includes(x.state);
  const following = next.data?.items.find((i) => i.id !== id);
  return (
    <>
      <div className="head"><div><p className="mono muted"><Link href="/inspections">Inspections</Link> / {x.code}</p><h1>{x.assetName}</h1></div><StateTag state={x.state} /></div>
      <div className="bench">
        <section aria-label="Evidence">
          <div className="viewer">
            <div className="stack">
              <Photo of={x} alt={`Capture of ${x.assetName}`} />
              {x.heatmapUrl && <img className="heat" src={x.heatmapUrl} alt="" style={{ opacity: heat / 100 }} />}
              {boxes && x.imageUrl && x.regions.map((r, i) => <i key={i} className="box" style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%` }}><b>{i + 1}</b></i>)}
            </div>
          </div>
          {x.heatmapUrl && <div className="tools">
            <label>Heatmap <input type="range" min={0} max={100} value={heat} onChange={(e) => setHeat(+e.target.value)} /><output className="mono">{heat}%</output></label>
            {x.regions.length > 0 && <label><input type="checkbox" checked={boxes} onChange={(e) => setBoxes(e.target.checked)} /> Outline {x.regions.length} {x.regions.length === 1 ? "region" : "regions"}</label>}
          </div>}
        </section>
        <aside aria-label="Result and decision">
          {x.state === "Captured" || x.state === "Processing" ? <p className="lead" role="status">{stateLabel[x.state]}. The result appears here by itself.</p>
          : x.state === "Failed" ? <><h2>No result</h2><p>{x.failureReason}</p><p className="muted">The part was not inspected. Treat it as unchecked.</p>
              <button className="primary" onClick={() => retry.mutate()} disabled={retry.isPending}>Analyse again</button>{retry.error && <Failure error={retry.error} />}</>
          : x.state === "NeedsRetake" ? <><h2>Take the photo again</h2><p>The image is {x.imageQuality}, so it was not scored.</p>{can("capture") && <Link className="button primary" href="/capture">Capture again</Link>}</>
          : <><h2>{x.decision && decisionLabel[x.decision]}</h2>
              <ScoreRule score={x.anomalyScore} threshold={x.threshold} />
              <p className="score"><span className="mono">{num(x.anomalyScore)}</span> anomaly score. This is a distance from normal examples, not a probability or a defect type.</p></>}

          {x.state === "ReviewRequired" && (reviewer ? (
            <form onSubmit={(e) => e.preventDefault()}>
              <label htmlFor="note">Note for the record</label>
              <textarea id="note" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="primary" disabled={decide.isPending || link.isPending} onClick={() => decide.mutate(true)}>{flagged ? "Confirm anomaly, create work order" : "Agree, close review"}</button>
              <button disabled={decide.isPending || link.isPending} onClick={() => decide.mutate(false)}>{flagged ? "Reject, this is not an anomaly" : "Disagree with the model"}</button>
              {decide.error && <Failure error={decide.error} />}
            </form>) : <p className="muted">A supervisor or quality engineer decides on this result.</p>)}

          {reviewer && closed && following && <Link className="button" href={`/inspections/${following.id}`}>Review the next one, {following.code}</Link>}

          {x.workOrder && <div className="order"><p className="mono">{x.workOrder.number}</p><p>{x.workOrder.title}</p><p className="source">Simulated work order</p></div>}

          <dl className="facts">
            <dt>Asset</dt><dd className="mono">{x.asset}</dd>
            <dt>Location</dt><dd>{x.location}</dd>
            <dt>Captured</dt><dd>{time(x.capturedAt)}</dd>
            <dt>Source</dt><dd><Source of={x.source} /></dd>
            <dt>Image quality</dt><dd>{x.imageQuality ?? "Not measured"}</dd>
            <dt>Model</dt><dd className="mono">{x.modelVersion ?? "None"}</dd>
            <dt>Model time</dt><dd>{num(x.inferenceMs, 0, " ms")}</dd>
            <dt>Component</dt><dd>{can("capture") ? <select aria-label="Component" value={x.component ?? ""} disabled={link.isPending} onChange={(e) => link.mutate(e.target.value)}>
              <option value="">Not linked</option>{parts.map((p) => <option key={p} value={p}>{partLabel[p]}</option>)}</select> : x.component ? partLabel[x.component] : "Not linked"}</dd>
            {x.edge && <><dt>On the phone</dt><dd>{decisionLabel[x.edge.decision]}{x.edge.score != null && `, score ${x.edge.score.toFixed(1)}`}<br /><span className="mono muted">{x.edge.modelVersion}</span></dd></>}
          </dl>
          {link.error && <Failure error={link.error} />}
          {can("administer") && closed && x.imageUrl && <details className="erase"><summary>Delete the images</summary>
            <form onSubmit={(e) => { e.preventDefault(); erase.mutate(String(new FormData(e.currentTarget).get("reason"))); }}>
              <p className="muted">Removes the photo and heatmap for good. The score, decision and history stay.</p>
              <label htmlFor="reason">Reason</label><input id="reason" name="reason" required minLength={3} maxLength={500} />
              <button className="danger" disabled={erase.isPending}>Delete the images</button>{erase.error && <Failure error={erase.error} />}</form></details>}
          <h3>History</h3>
          <ol className="history">{x.events.map((e, i) => <li key={i}><b>{stateLabel[e.to]}</b><span className="muted">{e.actor === "system" ? "Automatic" : e.actor}, {time(e.at)}</span>{e.note && <span>{e.note}</span>}</li>)}</ol>
        </aside>
      </div>
    </>
  );
}
