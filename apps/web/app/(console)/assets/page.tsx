"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { type Asset, call } from "@/lib/api";
import { useTelemetry } from "@/lib/live";
import { Failure, FeedTag } from "@/lib/ui";

function Row({ a }: { a: Asset }) {
  const { data, latest } = useTelemetry(a.id);
  const on = data?.status === "online";
  return <tr><td><Link href={`/assets/${a.id}`} className="mono">{a.tag}</Link></td><td>{a.name}<br /><span className="muted">{a.location}</span></td>
    <td>{data && <FeedTag status={data.status} />}</td>
    <td>{on && latest ? `${latest.temperature.toFixed(1)} °C` : "No data"}</td><td>{on && latest ? `${latest.vibration.toFixed(2)} mm/s` : "No data"}</td></tr>;
}
export default function Page() {
  const q = useQuery({ queryKey: ["assets"], queryFn: () => call<Asset[]>("/assets") });
  if (q.error) return <Failure error={q.error} retry={() => q.refetch()} />;
  return (
    <>
      <h1>Assets</h1>
      {!q.data ? <p className="muted" role="status">Loading assets</p> : q.data.length === 0 ? <p className="lead">No assets are registered.</p>
        : <table className="grid"><thead><tr><th>Tag</th><th>Asset</th><th>Sensor feed</th><th>Temperature</th><th>Vibration</th></tr></thead><tbody>{q.data.map((a) => <Row key={a.id} a={a} />)}</tbody></table>}
    </>
  );
}
