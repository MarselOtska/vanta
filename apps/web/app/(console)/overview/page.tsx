"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { call, can, decisionLabel, num, type Overview, type Summary, time } from "@/lib/api";
import { Failure, Photo, ScoreRule, Source } from "@/lib/ui";

export default function Page() {
  const stats = useQuery({ queryKey: ["overview"], queryFn: () => call<Overview>("/overview") });
  const queue = useQuery({ queryKey: ["queue"], queryFn: () => call<{ total: number; items: Summary[] }>("/inspections?state=ReviewRequired&pageSize=6") });
  const error = stats.error ?? queue.error;
  if (error) return <Failure error={error} retry={() => { stats.refetch(); queue.refetch(); }} />;
  if (!stats.data || !queue.data) return <p className="muted" role="status">Loading the queue</p>;
  const { total, items } = queue.data;
  const [next, ...rest] = items;
  const s = stats.data;
  return (
    <>
      <h1>{total === 0 ? "Nothing is waiting for review" : `${total} ${total === 1 ? "inspection needs" : "inspections need"} a decision`}</h1>
      {next ? (
        <section className="next" aria-label="Next in queue">
          <Link href={`/inspections/${next.id}`} className="frame"><Photo of={next} alt={`Capture ${next.code} of ${next.asset}`} /></Link>
          <div>
            <p className="mono muted">{next.code}</p>
            <h2>{next.decision && decisionLabel[next.decision]}</h2>
            <p className="muted">{next.asset}, {next.location}. Captured {time(next.capturedAt)}. <Source of={next.source} /></p>
            <ScoreRule score={next.anomalyScore} threshold={next.threshold} />
            <Link className="button primary" href={`/inspections/${next.id}`}>{can("review") ? "Review this inspection" : "Open this inspection"}</Link>
            {rest.length > 0 && <ol className="upnext">{rest.map((x) => (
              <li key={x.id}><Link href={`/inspections/${x.id}`}><span className="mono">{x.code}</span><span>{x.decision && decisionLabel[x.decision]}</span>
                <ScoreRule compact score={x.anomalyScore} threshold={x.threshold} /></Link></li>))}</ol>}
          </div>
        </section>
      ) : <p className="lead">New captures appear here as soon as they are analysed. {can("capture") && <Link href="/capture">Capture a part</Link>}</p>}
      <dl className="ledger">
        <div><dt>Inspections</dt><dd>{s.total}</dd></div>
        <div><dt>Flagged by the model</dt><dd>{s.flagged}</dd></div>
        <div><dt>Work orders, simulated</dt><dd>{s.workOrders}</dd></div>
        <div><dt>Failed analyses</dt><dd>{s.states.Failed ?? 0}</dd></div>
        <div><dt>Mean model time</dt><dd>{num(s.meanInferenceMs, 0, " ms")}</dd></div>
      </dl>
    </>
  );
}
