"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { type Asset, call, clock, type Overview, stateLabel } from "@/lib/api";
import { useLive, useTelemetry } from "@/lib/live";
import { Trends } from "@/lib/trend";
import { Failure } from "@/lib/ui";

export default function Page() {
  const assets = useQuery({ queryKey: ["assets"], queryFn: () => call<Asset[]>("/assets") });
  const stats = useQuery({ queryKey: ["overview"], queryFn: () => call<Overview>("/overview") });
  const [chosen, setChosen] = useState("");
  const [minutes, setMinutes] = useState(5);
  const asset = assets.data?.find((a) => a.id === chosen) ?? assets.data?.[0];
  const feed = useTelemetry(asset?.id, minutes);
  const { events, link } = useLive();
  if (assets.error) return <Failure error={assets.error} retry={() => assets.refetch()} />;
  return (
    <>
      <div className="head"><h1>Live</h1><div className="controls">
        <label>Asset <select value={asset?.id ?? ""} onChange={(e) => setChosen(e.target.value)}>{assets.data?.map((a) => <option key={a.id} value={a.id}>{a.tag}</option>)}</select></label>
        <label>Period <select value={minutes} onChange={(e) => setMinutes(+e.target.value)}>{[5, 15, 60, 360].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : "6 hours"}</option>)}</select></label></div></div>
      <div className="split">
        <section aria-label="Telemetry">
          {feed.error ? <Failure error={feed.error} retry={() => feed.refetch()} /> : !feed.data ? <p className="muted" role="status">Loading readings</p>
            : <Trends data={feed.data} latest={feed.latest} until={feed.until} />}
          <p className="muted note">Readings come from a simulator. They describe the motor, not the photographs, and never change an inspection result.</p>
        </section>
        <section aria-label="Events">
          <h2>Inspections</h2>
          <dl className="facts wide">{(["Captured", "Processing", "ReviewRequired", "Failed"] as const).map((s) => <div key={s}><dt>{stateLabel[s]}</dt><dd>{stats.data ? stats.data.states[s] ?? 0 : ""}</dd></div>)}</dl>
          <h2>Since you opened the console</h2>
          {events.length === 0 ? <p className="muted">{link === "Live updates on" ? "Connected. Nothing has changed yet." : `${link}. Changes are not arriving.`}</p>
            : <ol className="feed">{events.map((e) => <li key={e.key}><span className="mono muted">{clock(e.at)}</span>{e.id ? <Link href={`/inspections/${e.id}`}>{e.text}</Link> : <span>{e.text}</span>}</li>)}</ol>}
        </section>
      </div>
    </>
  );
}
