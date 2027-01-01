import type { ReactNode } from "react";
import Link from "next/link";
import { decisionLabel, type State, type Summary, stateLabel, type Telemetry, time } from "./api";

const tone: Partial<Record<State, string>> = {
  ReviewRequired: "warning", NeedsRetake: "warning", Failed: "critical", Captured: "info", Processing: "info",
};
// Shape carries the state as well as colour: triangle asks for a person, cross failed, ring is running, square is closed.
const shape: Record<string, ReactNode> = {
  warning: <path d="M6 1.5 11 10.5H1Z" />, critical: <path d="m2 2 8 8m0-8-8 8" stroke="currentColor" strokeWidth="2" />,
  info: <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="2" />, done: <rect x="2.5" y="2.5" width="7" height="7" />,
};

export function StateTag({ state }: { state: State }) {
  const t = tone[state] ?? "done";
  return <span className={`state ${t}`}><svg viewBox="0 0 12 12" fill="currentColor" aria-hidden>{shape[t]}</svg>{stateLabel[state]}</span>;
}

/** Distance from the threshold on a ruler. Deliberately not a percentage: the score is not a probability. */
export function ScoreRule({ score, threshold, compact }: { score: number | null; threshold: number | null; compact?: boolean }) {
  if (score == null || threshold == null) return compact ? <span className="muted">Not scored</span> : null;
  const max = Math.max(threshold * 2, score * 1.1);
  const at = (v: number) => `${(v / max) * 100}%`;
  return (
    <div className={compact ? "rule compact" : "rule"} role="img"
      aria-label={`Anomaly score ${score.toFixed(1)}, threshold ${threshold.toFixed(1)}, ${score > threshold ? "above" : "not above"} threshold`}>
      <div className="track"><i className="past" style={{ left: at(threshold) }} /><i className="tick" style={{ left: at(threshold) }} />
        <i className="mark" style={{ left: at(score) }} /></div>
      {compact ? <span className="mono">{score.toFixed(1)}</span>
        : <div className="ends"><span>0</span><span style={{ left: at(threshold) }} className="at">threshold {threshold.toFixed(1)}</span></div>}
    </div>
  );
}

export function Failure({ error, retry }: { error: Error; retry?: () => void }) {
  return <div className="notice critical" role="alert"><p>{error.message}</p>{retry && <button onClick={retry}>Try again</button>}</div>;
}

export const Source = ({ of }: { of: Summary["source"] }) =>
  <span className="source">{of === "live" ? "Live capture" : of === "recorded" ? "Recorded image" : "Synthetic image"}</span>;

/** A capture, or a plain statement that it no longer exists. */
export const Photo = ({ of, alt, small }: { of: Pick<Summary, "imageUrl">; alt: string; small?: boolean }) =>
  of.imageUrl ? <img src={of.imageUrl} alt={alt} {...(small && { width: 64, height: 64, loading: "lazy" as const })} />
    : <span className={small ? "gone small" : "gone"}>{small ? "Deleted" : "The images of this inspection were deleted. The record remains."}</span>;

export function Rows({ items }: { items: Summary[] }) {
  return (
    <ul className="rows">{items.map((x) => (
      <li key={x.id}><Link href={`/inspections/${x.id}`}>
        <Photo of={x} alt="" small />
        <span className="id"><b className="mono">{x.code}</b><span className="muted">{x.asset}, {time(x.capturedAt)}</span></span>
        <span>{x.decision ? decisionLabel[x.decision] : "No result"}<br /><Source of={x.source} /></span>
        <ScoreRule compact score={x.anomalyScore} threshold={x.threshold} />
        <StateTag state={x.state} />
      </Link></li>))}</ul>
  );
}

const feed: Record<Telemetry["status"], [string, string]> = {
  online: ["info", "Receiving, simulated"], stale: ["warning", "No recent readings"], offline: ["critical", "Sensor offline"], never: ["done", "No sensor data yet"],
};
export const FeedTag = ({ status }: { status: Telemetry["status"] }) =>
  <span className={`state ${feed[status][0]}`}><svg viewBox="0 0 12 12" fill="currentColor" aria-hidden>{shape[feed[status][0]]}</svg>{feed[status][1]}</span>;
