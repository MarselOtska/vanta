"use client";
import { useState } from "react";
import { clock, type Latest, type Telemetry } from "./api";
import { FeedTag } from "./ui";

const signals = [
  { key: "temperature", label: "Winding temperature", unit: "°C", digits: 1 }, { key: "vibration", label: "Vibration", unit: "mm/s", digits: 2 },
  { key: "rpm", label: "Speed", unit: "rpm", digits: 0 }, { key: "powerKw", label: "Power", unit: "kW", digits: 2 },
] as const;
const H = 72;

/** Four signals on one time axis. A missing reading is a gap in the line, never a guess. */
export function Trends({ data, latest, until }: { data: Telemetry; latest: Latest | null; until: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const span = data.minutes * 60_000, from = until - span;
  const x = (at: string) => ((Date.parse(at) - from) / span) * 1000;
  const near = hover == null ? null : data.points.reduce<(typeof data.points)[number] | null>((a, b) => !a || Math.abs(x(b.at) - hover) < Math.abs(x(a.at) - hover) ? b : a, null);
  const seen = near && hover != null && Math.abs(x(near.at) - hover) < 20 ? near : null;
  return (
    <div className="trends">
      <p className="trendhead"><FeedTag status={data.status} />
        <span className="muted">{hover != null ? seen ? clock(seen.at) : "No reading at this time" : latest ? `Last reading ${clock(latest.at)}` : ""}</span></p>
      {signals.map(({ key, label, unit, digits }) => {
        const values = data.points.map((p) => p[key]);
        const low = Math.min(...values), high = Math.max(...values), pad = Math.max((high - low) * 0.15, Math.abs(high) * 0.01, 0.01);
        const y = (v: number) => H - ((v - low + pad) / (high - low + 2 * pad)) * H;
        let path = "", before = -Infinity;
        for (const p of data.points) { const at = Date.parse(p.at); path += `${at - before > data.bucketSeconds * 2500 ? "M" : "L"}${x(p.at).toFixed(1)} ${y(p[key]).toFixed(1)}`; before = at; }
        const value = hover == null ? latest?.[key] : seen?.[key];
        return (
          <div className="trend" key={key}>
            <div><span className="muted">{label}</span><b>{value == null ? "No data" : value.toFixed(digits)}{value != null && <small> {unit}</small>}</b></div>
            {values.length === 0 ? <p className="muted empty">No readings in the last {data.minutes} minutes</p> : <>
              <svg viewBox={`0 0 1000 ${H}`} preserveAspectRatio="none" role="img"
                aria-label={`${label}, last ${data.minutes} minutes, from ${low.toFixed(digits)} to ${high.toFixed(digits)} ${unit}, simulated`}
                onPointerMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); setHover(((e.clientX - b.left) / b.width) * 1000); }} onPointerLeave={() => setHover(null)}>
                <path d={path} vectorEffect="non-scaling-stroke" />
                {seen && <line x1={x(seen.at)} x2={x(seen.at)} y1={0} y2={H} vectorEffect="non-scaling-stroke" />}
              </svg>
              <span className="range mono"><span>{high.toFixed(digits)}</span><span>{low.toFixed(digits)}</span></span></>}
          </div>);
      })}
      <p className="axis mono"><span>{data.minutes} min ago</span><span>now</span></p>
    </div>
  );
}
