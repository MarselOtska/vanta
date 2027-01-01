"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { call, can, clock, type Run, time, type Workflows } from "@/lib/api";
import { Failure } from "@/lib/ui";

const title: Record<string, string> = {
  "inspection.received": "Inspection received", "review.requested": "Anomaly review", "inspection.approved": "Supervisor approval", "work-order.requested": "Work order",
  "offline.synced": "Offline sync", "report.daily": "Daily report", "model.check": "Model monitoring", "workflow.failed": "Error recovery",
};
// The order in which one inspection passes through. The others run beside it.
const chain = ["inspection.received", "review.requested", "inspection.approved", "work-order.requested"];
const words = (s: string) => s[0].toUpperCase() + s.slice(1).replaceAll("-", " ");
const status: Record<Run["status"], string> = { done: "Finished", failed: "Failed", retrying: "Waiting to retry", running: "Running" };

export default function Page() {
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["workflows"], refetchInterval: 5000, queryFn: () => call<Workflows>("/workflows") });
  const [type, setType] = useState(chain[0]);
  const [runId, setRun] = useState<string>();
  const retry = useMutation({ mutationFn: (id: string) => call(`/workflows/runs/${id}/retry`, { method: "POST" }), onSuccess: () => client.invalidateQueries({ queryKey: ["workflows"] }) });
  if (q.error) return <Failure error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <p className="muted" role="status">Loading workflows</p>;
  const { definitions, runs, engine } = q.data;
  const mine = runs.filter((r) => r.type === type), run = mine.find((r) => r.id === runId) ?? mine[0];
  const current = definitions.find((d) => d.type === type)!;
  const node = (d: Workflows["definitions"][number]) => (
    <button key={d.type} className="node" aria-pressed={d.type === type} onClick={() => { setType(d.type); setRun(undefined); }}>
      <b>{title[d.type] ?? d.type}</b><span>{d.trigger}</span>
      <span className={d.counts?.failed ? "bad" : ""}>{d.counts ? `${d.counts.total} runs, ${d.counts.failed} failed` : "Has not run yet"}</span></button>);
  return (
    <>
      <div className="head"><h1>Automation</h1><p className="muted">{engine === "n8n" ? "n8n runs the steps. The API takes over when n8n does not answer." : "The API runs the steps itself. No n8n address is configured."}</p></div>
      <section aria-label="Path of an inspection"><h2>Path of an inspection</h2><div className="chain">{chain.map((t) => definitions.find((d) => d.type === t)).filter((d) => !!d).map(node)}</div></section>
      <section aria-label="Beside it"><h2>Beside it</h2><div className="beside">{definitions.filter((d) => !chain.includes(d.type)).map(node)}</div></section>
      <section className="execution" aria-label="Execution">
        <div className="head"><h2>{title[type] ?? type}</h2>
          {mine.length > 0 && <label>Run <select value={run?.id} onChange={(e) => setRun(e.target.value)}>{mine.map((r) => <option key={r.id} value={r.id}>{time(r.createdAt)}, {status[r.status].toLowerCase()}</option>)}</select></label>}</div>
        <ol className="steps"><li data-done={!!run}><b>Trigger</b><span>{current.trigger}</span>{run && <span className="mono muted">{clock(run.createdAt)}</span>}</li>
          {current.steps.map((s) => { const done = run?.steps.find((x) => x.name === s); return (
            <li key={s} data-done={!!done}><b>{words(s)}</b><span>{done ? done.result ?? "Finished" : run ? run.status === "failed" ? "Not reached" : "Waiting" : "Has not run"}</span>
              {done && <span className="mono muted">{clock(done.at)}, {done.engine}</span>}</li>); })}</ol>
        {run && <p className="muted">{status[run.status]}. {run.attempts > 0 && `${run.attempts} failed ${run.attempts === 1 ? "attempt" : "attempts"}. `}{run.externalId && `n8n execution ${run.externalId}. `}
          {run.inspectionId && <Link href={`/inspections/${run.inspectionId}`}>Open the inspection</Link>}</p>}
        {run?.lastError && <div className="notice"><p>{run.lastError}</p>{run.status === "failed" && can("retryRun") && <button onClick={() => retry.mutate(run.id)} disabled={retry.isPending}>Run again</button>}</div>}
        {retry.error && <Failure error={retry.error} />}
      </section>
    </>
  );
}
