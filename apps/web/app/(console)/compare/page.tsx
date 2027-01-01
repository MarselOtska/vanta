"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { call, decisionLabel, type Detail, num, type Summary, time } from "@/lib/api";
import { Failure, Photo, ScoreRule, Source, StateTag } from "@/lib/ui";

function Side({ x, heat }: { x: Detail; heat: boolean }) {
  return <div className="stack fill"><Photo of={x} alt={`Capture ${x.code}`} />{heat && x.heatmapUrl && <img className="heat" src={x.heatmapUrl} alt="" />}</div>;
}
function Compare() {
  const params = useSearchParams(), router = useRouter(), path = usePathname();
  const list = useQuery({ queryKey: ["compare"], queryFn: () => call<{ items: Summary[] }>("/inspections?pageSize=50") });
  const usable = list.data?.items.filter((x) => x.imageUrl && x.anomalyScore != null) ?? [];
  const a = params.get("a") ?? usable[1]?.id, b = params.get("b") ?? usable[0]?.id;
  const one = useQuery({ queryKey: ["inspection", a], enabled: !!a, queryFn: () => call<Detail>(`/inspections/${a}`) });
  const two = useQuery({ queryKey: ["inspection", b], enabled: !!b, queryFn: () => call<Detail>(`/inspections/${b}`) });
  const [heat, setHeat] = useState(true);
  const [wipe, setWipe] = useState(false);
  const [at, setAt] = useState(50);
  const error = list.error ?? one.error ?? two.error;
  const pick = (k: "a" | "b", v: string) => router.replace(`${path}?${new URLSearchParams({ ...(a && { a }), ...(b && { b }), [k]: v })}`);
  if (error) return <Failure error={error} retry={() => { list.refetch(); one.refetch(); two.refetch(); }} />;
  if (!list.data) return <p className="muted" role="status">Loading inspections</p>;
  if (!a || !b) return <><h1>Compare</h1><p className="lead">Two scored inspections are needed. Capture another part first.</p></>;
  const options = (current?: Detail) => <>{current && !usable.some((x) => x.id === current.id) && <option value={current.id}>{current.code}</option>}{usable.map((x) => <option key={x.id} value={x.id}>{x.code}, score {num(x.anomalyScore)}</option>)}</>;
  const l = one.data, r = two.data;
  return (
    <>
      <h1>Compare</h1>
      <div className="controls bar2">
        <label>First <select value={a} onChange={(e) => pick("a", e.target.value)}>{options(l)}</select></label>
        <label>Second <select value={b} onChange={(e) => pick("b", e.target.value)}>{options(r)}</select></label>
        <label className="check"><input type="checkbox" checked={heat} onChange={(e) => setHeat(e.target.checked)} /> Heatmaps</label>
        <label className="check"><input type="checkbox" checked={wipe} onChange={(e) => setWipe(e.target.checked)} /> Wipe between them</label>
      </div>
      {l && r && <>
        {wipe ? <><div className="wipe"><Side x={l} heat={heat} /><div style={{ clipPath: `inset(0 0 0 ${at}%)` }}><Side x={r} heat={heat} /></div><i style={{ left: `${at}%` }} /></div>
            <label className="wiper">First <input aria-label="Wipe position" type="range" min={0} max={100} value={at} onChange={(e) => setAt(+e.target.value)} /> Second</label></>
          : <div className="pair"><Side x={l} heat={heat} /><Side x={r} heat={heat} /></div>}
        {l.modelVersion !== r.modelVersion && <p className="notice warn">Different models scored these two, so the scores are on different scales. Compare each one with its own threshold.</p>}
        <div className="pair text">{[l, r].map((x, i) => (
          <section key={i} aria-label={i ? "Second inspection" : "First inspection"}>
            <h2><Link href={`/inspections/${x.id}`} className="mono">{x.code}</Link></h2>
            <p>{x.decision ? decisionLabel[x.decision] : "No result"}</p><ScoreRule score={x.anomalyScore} threshold={x.threshold} />
            <dl className="facts"><dt>Score</dt><dd className="mono">{num(x.anomalyScore)}</dd><dt>Regions</dt><dd>{x.regions.length}</dd><dt>State</dt><dd><StateTag state={x.state} /></dd>
              <dt>Captured</dt><dd>{time(x.capturedAt)}</dd><dt>Source</dt><dd><Source of={x.source} /></dd><dt>Model</dt><dd className="mono">{x.modelVersion}</dd></dl>
          </section>))}</div></>}
    </>
  );
}
export default function Page() { return <Suspense><Compare /></Suspense>; }
