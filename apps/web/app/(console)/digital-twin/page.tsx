"use client";
import { useQuery } from "@tanstack/react-query";
import { type Part, partLabel, parts } from "@vanta/motor/parts";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { type Asset, type AssetDetail, call, time } from "@/lib/api";
import { useTelemetry } from "@/lib/live";
import { MotorCanvas } from "@/lib/twin";
import { Failure, FeedTag, StateTag } from "@/lib/ui";

function Twin() {
  const params = useSearchParams(), router = useRouter(), path = usePathname();
  const assets = useQuery({ queryKey: ["assets"], queryFn: () => call<Asset[]>("/assets") });
  const id = params.get("asset") ?? assets.data?.[0]?.id;
  const q = useQuery({ queryKey: ["asset", id], enabled: !!id, queryFn: () => call<AssetDetail>(`/assets/${id}`) });
  const { data: feed, latest } = useTelemetry(id);
  const [part, setPart] = useState<Part | null>(null);
  const [explode, setExplode] = useState(false);
  const [isolate, setIsolate] = useState(false);
  const running = feed?.status === "online" && latest ? latest.rpm : 0;
  const speed = Math.round(running / 100) / 14.5; // Rounded, so the scene is not told about every small change.
  const view = useMemo(() => ({ explode: explode ? 1 : 0, selected: part, isolate, spin: speed * 0.4 }), [explode, part, isolate, speed]);
  const history = q.data?.history ?? [];
  const counts = useMemo(() => { const c: Partial<Record<Part, number>> = {}; for (const h of q.data?.history ?? []) if (h.component) c[h.component] = (c[h.component] ?? 0) + 1; return c; }, [q.data]);
  if (assets.error ?? q.error) return <Failure error={(assets.error ?? q.error)!} retry={() => { assets.refetch(); q.refetch(); }} />;
  const linked = history.filter((h) => h.component === part), loose = history.filter((h) => !h.component).length;
  return (
    <>
      <div className="head"><h1>Digital twin</h1>
        <label>Asset <select value={id ?? ""} onChange={(e) => router.replace(`${path}?asset=${e.target.value}`)}>{assets.data?.map((a) => <option key={a.id} value={a.id}>{a.tag}, {a.name}</option>)}</select></label></div>
      <div className="bench">
        <section aria-label="Model">
          <MotorCanvas view={view} counts={counts} onSelect={(p) => { setPart(p); if (!p) setIsolate(false); }} />
          <div className="tools">
            <button aria-pressed={explode} onClick={() => setExplode(!explode)}>{explode ? "Assemble" : "Take apart"}</button>
            <button aria-pressed={isolate} disabled={!part} onClick={() => setIsolate(!isolate)}>{isolate ? "Show every part" : "Show only this part"}</button>
          </div>
          <p className="muted note">A generic motor, not a survey of this machine. {running ? "Rotation is slowed to about one sixtieth of the reported speed." : "It stands still because no speed is being received."}</p>
        </section>
        <aside aria-label="Parts">
          <ul className="partlist">{parts.map((p) => <li key={p}><button aria-pressed={p === part} onClick={() => { setPart(p === part ? null : p); if (p === part) setIsolate(false); }}>{partLabel[p]}<span>{counts[p] ? `${counts[p]} ${counts[p] === 1 ? "inspection" : "inspections"}` : ""}</span></button></li>)}</ul>
          {part ? <><h2>{partLabel[part]}</h2>
            {linked.length === 0 ? <p className="muted">No inspection is linked to this part. Link one from its inspection page.</p>
              : <ul className="linked">{linked.map((h) => <li key={h.id}><Link href={`/inspections/${h.id}`} className="mono">{h.code}</Link><StateTag state={h.state} /><span className="muted">{time(h.capturedAt)}{h.workOrder && `, ${h.workOrder}`}</span></li>)}</ul>}
            <p className="source">Linked by a person to the part as a whole. The exact position on the part is not known.</p></>
            : <p className="muted">Choose a part to see its inspections.{loose > 0 && ` ${loose} ${loose === 1 ? "inspection is" : "inspections are"} not linked to a part.`}</p>}
          <h2>Whole motor</h2>
          {feed && <FeedTag status={feed.status} />}
          {latest && <dl className="facts">
            <dt>Temperature</dt><dd>{latest.temperature.toFixed(1)} °C</dd><dt>Vibration</dt><dd>{latest.vibration.toFixed(2)} mm/s</dd>
            <dt>Speed</dt><dd>{latest.rpm.toFixed(0)} rpm</dd><dt>Power</dt><dd>{latest.powerKw.toFixed(2)} kW</dd><dt>Running time</dt><dd>{latest.operatingHours.toFixed(0)} h</dd><dt>Last reading</dt><dd>{time(latest.at)}</dd></dl>}
        </aside>
      </div>
    </>
  );
}
export default function Page() { return <Suspense><Twin /></Suspense>; }
