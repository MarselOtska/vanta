"use client";
import { useQuery } from "@tanstack/react-query";
import { partLabel } from "@vanta/motor/parts";
import Link from "next/link";
import { use } from "react";
import { type AssetDetail, call, time } from "@/lib/api";
import { useTelemetry } from "@/lib/live";
import { Trends } from "@/lib/trend";
import { Failure, ScoreRule, StateTag } from "@/lib/ui";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const q = useQuery({ queryKey: ["asset", id], queryFn: () => call<AssetDetail>(`/assets/${id}`) });
  const feed = useTelemetry(id, 15);
  if (q.error) return <Failure error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <p className="muted" role="status">Loading the asset</p>;
  const a = q.data;
  return (
    <>
      <div className="head"><div><p className="mono muted"><Link href="/assets">Assets</Link> / {a.tag}</p><h1>{a.name}</h1><p className="muted">{a.location}</p></div>
        <Link className="button" href={`/digital-twin?asset=${a.id}`}>Open the digital twin</Link></div>
      <div className="split">
        <section><h2>Inspection history</h2>
          {a.history.length === 0 ? <p className="muted">This asset has not been inspected.</p> : <table className="grid"><thead><tr><th>Inspection</th><th>Component</th><th>Score</th><th>State</th></tr></thead>
            <tbody>{a.history.map((h) => <tr key={h.id}><td><Link href={`/inspections/${h.id}`} className="mono">{h.code}</Link><br /><span className="muted">{time(h.capturedAt)}</span></td>
              <td>{h.component ? partLabel[h.component] : "Not linked"}</td><td><ScoreRule compact score={h.anomalyScore} threshold={h.threshold} /></td>
              <td><StateTag state={h.state} />{h.workOrder && <><br /><span className="mono muted">{h.workOrder}</span></>}</td></tr>)}</tbody></table>}
        </section>
        <section><h2>Last 15 minutes</h2>{feed.data ? <Trends data={feed.data} latest={feed.latest} until={feed.until} /> : feed.error ? <Failure error={feed.error} /> : null}</section>
      </div>
    </>
  );
}
