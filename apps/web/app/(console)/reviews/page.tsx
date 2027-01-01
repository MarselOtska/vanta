"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { call, can, type State, type Summary } from "@/lib/api";
import { Failure, Rows } from "@/lib/ui";

type Listing = { total: number; items: Summary[] };
const tabs: [State, string][] = [["ReviewRequired", "Waiting"], ["WorkOrderCreated", "Confirmed"], ["Reviewed", "No action"], ["Rejected", "Rejected"]];

export default function Page() {
  const [state, setState] = useState<State>("ReviewRequired");
  const q = useQuery({ queryKey: ["reviews", state], queryFn: () => call<Listing>(`/inspections?state=${state}&pageSize=50`) });
  const total = q.data?.total ?? 0;
  // The list is newest first, so the last page of one item holds the oldest.
  const oldest = useQuery({ queryKey: ["reviews", "oldest", total], enabled: state === "ReviewRequired" && total > 0, queryFn: () => call<Listing>(`/inspections?state=ReviewRequired&pageSize=1&page=${total}`) });
  const first = oldest.data?.items[0];
  return (
    <>
      <div className="head"><h1>Reviews</h1>
        {state === "ReviewRequired" && first && can("review") && <Link className="button primary" href={`/inspections/${first.id}`}>Start with the oldest, {first.code}</Link>}</div>
      <div className="tabs" role="group" aria-label="Show">{tabs.map(([s, label]) => <button key={s} aria-pressed={s === state} onClick={() => setState(s)}>{label}</button>)}</div>
      {q.error ? <Failure error={q.error} retry={() => q.refetch()} /> : !q.data ? <p className="muted" role="status">Loading reviews</p>
        : total === 0 ? <p className="lead">{state === "ReviewRequired" ? "Every result has a decision." : "No decisions of this kind yet."}</p>
        : <><Rows items={q.data.items} />{total > 50 && <p className="muted note">Showing the newest 50 of {total}. <Link href={`/inspections?state=${state}`}>See all</Link></p>}</>}
    </>
  );
}
