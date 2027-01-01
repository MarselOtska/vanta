import { multiply, normalise, type Pose, type Quat, type Vec } from "./pose.ts";

export const damp = (current: number, target: number, lambda: number, delta: number) => current + (target - current) * (1 - Math.exp(-lambda * delta));
export function slerp(a: Quat, b: Quat, t: number): Quat {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const to = dot < 0 ? b.map((v) => -v) as Quat : b;
  dot = Math.abs(dot);
  if (dot > 0.9995) return normalise(a.map((v, i) => v + (to[i] - v) * t) as Quat);
  const angle = Math.acos(dot), s = Math.sin(angle), p = Math.sin((1 - t) * angle) / s, q = Math.sin(t * angle) / s;
  return a.map((v, i) => v * p + to[i] * q) as Quat;
}
const angleBetween = (a: Quat, b: Quat) => { const d = multiply([a[0], -a[1], -a[2], -a[3]], b); return 2 * Math.acos(Math.min(1, Math.abs(d[0]))); };

export type Track = { status: "searching" | "tracking" | "lost"; pose: { q: Quat; t: Vec } | null; opacity: number };
const LAMBDA = 14, HOLD = 0.15, FADE = 0.35, MAX_ERROR = 4;

/** Smooths the pose, fades the label when the marker is lost, and starts fresh when it comes back. Times are in seconds. */
export class Tracker {
  private pose: { q: Quat; t: Vec } | null = null;
  private target: Pose | null = null;
  private seen = -Infinity;
  private last = 0;

  /** A new detection, or null for a frame without the marker. */
  observe(pose: Pose | null, at: number) {
    if (!pose || pose.error > MAX_ERROR) return;
    // After a loss, or a jump no hand movement explains, sliding from the old place would show a false position.
    const jump = this.pose && (Math.hypot(...pose.t.map((v, i) => v - this.pose!.t[i])) > 0.5 * pose.t[2] || angleBetween(this.pose.q, pose.q) > 1);
    if (!this.pose || jump || at - this.seen > HOLD + FADE) this.pose = { q: pose.q, t: pose.t };
    this.target = pose; this.seen = at;
  }

  update(at: number): Track {
    const delta = Math.min(0.1, Math.max(0, at - this.last)), missing = at - this.seen;
    this.last = at;
    if (!this.pose || !this.target) return { status: "searching", pose: null, opacity: 0 };
    if (missing > HOLD + FADE) { this.pose = this.target = null; return { status: "searching", pose: null, opacity: 0 }; }
    const t = this.target.t;
    this.pose = { q: slerp(this.pose.q, this.target.q, 1 - Math.exp(-LAMBDA * delta)), t: this.pose.t.map((v, i) => damp(v, t[i], LAMBDA, delta)) as Vec };
    return missing <= HOLD ? { status: "tracking", pose: this.pose, opacity: 1 } : { status: "lost", pose: this.pose, opacity: 1 - (missing - HOLD) / FADE };
  }
}
