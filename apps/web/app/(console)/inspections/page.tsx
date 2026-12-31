"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { call, decisionLabel, type State, type Summary, stateLabel, time } from "@/lib/api";
import { Failure, ScoreRule, Source, StateTag } from "@/lib/ui";

const filters: State[] = ["ReviewRequired", "NeedsRetake", "Failed", "WorkOrderCreated", "Reviewed", "Rejected"];
const size = 20;

function List() {
  const params = useSearchParams(), router = useRouter(), path = usePathname();
  const state = params.get("state") ?? "", page = Number(params.get("page") ?? 1);
  const go = (s: string, p = 1) => router.replace(`${path}?${new URLSearchParams({ ...(s && { state: s }), ...(p > 1 && { page: String(p) }) })}`);
  const q = useQuery({
    queryKey: ["inspections", state, page], placeholderData: keepPreviousData,
    queryFn: () => call<{ total: number; items: Summary[] }>(`/inspections?pageSize=${size}&page=${page}${state && `&state=${state}`}`),
  });
  return (
    <>
      <div className="head"><h1>Inspections</h1>
        <label>State <select value={state} onChange={(e) => go(e.target.value)}>
          <option value="">All</option>{filters.map((f) => <option key={f} value={f}>{stateLabel[f]}</option>)}</select></label></div>
      {q.error ? <Failure error={q.error} retry={() => q.refetch()} /> : !q.data ? <p className="muted" role="status">Loading inspections</p>
        : q.data.items.length === 0 ? <p className="lead">No inspections in this state.</p> : (
        <ul className="rows">{q.data.items.map((x) => (
          <li key={x.id}><Link href={`/inspections/${x.id}`}>
            <img src={x.imageUrl} alt="" width={64} height={64} loading="lazy" />
            <span className="id"><b className="mono">{x.code}</b><span className="muted">{x.asset}, {time(x.capturedAt)}</span></span>
            <span>{x.decision ? decisionLabel[x.decision] : "No result"}<br /><Source of={x.source} /></span>
            <ScoreRule compact score={x.anomalyScore} threshold={x.threshold} />
            <StateTag state={x.state} />
          </Link></li>))}</ul>)}
      {q.data && q.data.total > size && <div className="pager">
        <button disabled={page <= 1} onClick={() => go(state, page - 1)}>Newer</button>
        <span className="mono">{page} / {Math.ceil(q.data.total / size)}</span>
        <button disabled={page * size >= q.data.total} onClick={() => go(state, page + 1)}>Older</button></div>}
    </>
  );
}
export default function Page() { return <Suspense><List /></Suspense>; }
