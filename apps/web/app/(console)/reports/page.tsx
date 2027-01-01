"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { call, can, date, type Daily, type ModelCheck, num, type Report, type State, stateLabel, time } from "@/lib/api";
import { Failure } from "@/lib/ui";

const share = (v: number | null) => v == null ? "Not measured" : `${(v * 100).toFixed(0)}%`;

function DailyView({ c }: { c: Daily }) {
  const states = Object.entries(c.states) as [State, number][];
  const max = Math.max(1, ...states.map(([, n]) => n));
  return <>
    <dl className="ledger"><div><dt>Received</dt><dd>{c.received}</dd></div><div><dt>Flagged by the model</dt><dd>{c.flagged}</dd></div><div><dt>Confirmed by a person</dt><dd>{c.confirmed}</dd></div>
      <div><dt>Median time to review</dt><dd>{num(c.medianReviewMinutes, 1, " min")}</dd></div><div><dt>Model time, median</dt><dd>{num(c.inferenceP50Ms, 0, " ms")}</dd></div><div><dt>Model time, 95th percentile</dt><dd>{num(c.inferenceP95Ms, 0, " ms")}</dd></div></dl>
    {states.length === 0 ? <p className="muted">No inspections were received that day.</p> : <><h3>State now of the inspections received that day</h3>
      <ul className="bars">{states.map(([s, n]) => <li key={s}><span>{stateLabel[s]}</span><i style={{ width: `${(n / max) * 100}%` }} /><b>{n}</b></li>)}</ul></>}
    <p className="muted note">Sources: {Object.entries(c.sources).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}.</p></>;
}
function ModelView({ c }: { c: ModelCheck }) {
  return <><p className="muted">Last {c.days} days. An alert needs at least {c.minReviewed} reviewed results, so that a few decisions cannot raise one.</p>
    {c.models.length === 0 && <p>No model scored anything in this period.</p>}
    {c.models.map((m) => <section key={m.modelVersion} className="checked"><h3 className="mono">{m.modelVersion}</h3>
      {m.alerts.length ? m.alerts.map((a) => <p className="notice warn" key={a}>{a}</p>) : <p>{m.reviewed < c.minReviewed ? `Too early to judge: ${m.reviewed} of ${c.minReviewed} reviewed.` : "No alerts."}</p>}
      <dl className="facts"><dt>Inspections</dt><dd>{m.inspections}</dd><dt>Flagged</dt><dd>{m.flagged}</dd><dt>Reviewed</dt><dd>{m.reviewed}</dd><dt>Rejected by reviewers</dt><dd>{m.reviewed ? share(m.rejectedShare) : "Not measured"}</dd>
        <dt>Retakes</dt><dd>{share(m.retakeShare)}</dd><dt>Model time, median</dt><dd>{num(m.inferenceP50Ms, 0, " ms")}</dd><dt>95th percentile</dt><dd>{num(m.inferenceP95Ms, 0, " ms")}</dd></dl></section>)}</>;
}

export default function Page() {
  const client = useQueryClient();
  const [asked, setAsked] = useState<number>();
  const q = useQuery({ queryKey: ["reports"], refetchInterval: asked ? 2000 : 30_000, queryFn: () => call<Report[]>("/reports") });
  const [id, setId] = useState<string>();
  const make = useMutation({ mutationFn: (kind: string) => call(`/reports/${kind}`, { method: "POST" }), onSuccess: () => { setAsked(Date.now()); setId(undefined); client.invalidateQueries({ queryKey: ["reports"] }); } });
  const newest = q.data?.length ? Math.max(...q.data.map((r) => Date.parse(r.generatedAt))) : 0;
  const waiting = !!asked && newest < asked;
  if (q.error) return <Failure error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <p className="muted" role="status">Loading reports</p>;
  const r = q.data.find((x) => x.id === id) ?? q.data[0];
  return (
    <>
      <div className="head"><h1>Reports</h1>{can("report") && <div className="controls"><button onClick={() => make.mutate("daily")} disabled={make.isPending}>Compile the daily report</button><button onClick={() => make.mutate("model")} disabled={make.isPending}>Check the models</button></div>}</div>
      {make.error && <Failure error={make.error} />}{waiting && <p className="muted" role="status">Requested. The report appears here when the workflow finishes.</p>}
      {!r ? <p className="lead">No reports yet. One is compiled every day.</p> : <div className="reader">
        <ul className="index" aria-label="Reports">{q.data.map((x) => <li key={x.id}><button aria-pressed={x.id === r.id} onClick={() => setId(x.id)}>{x.kind === "daily" ? "Daily report" : "Model check"}<span>{date(x.day)}</span></button></li>)}</ul>
        <article><h2>{r.kind === "daily" ? "Daily report" : "Model check"}, {date(r.day)}</h2><p className="source">Compiled {time(r.generatedAt)} from stored inspections</p>
          {r.kind === "daily" ? <DailyView c={r.content} /> : <ModelView c={r.content} />}</article></div>}
    </>
  );
}
