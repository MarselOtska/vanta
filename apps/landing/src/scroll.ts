export const segment = (v: number, from: number, to: number) => Math.min(1, Math.max(0, (v - from) / (to - from)));
export const smoothstep = (v: number, from: number, to: number) => { const t = segment(v, from, to); return t * t * (3 - 2 * t); };
const band = (v: number, a: number, b: number, c: number, d: number) => smoothstep(v, a, b) * (1 - smoothstep(v, c, d));

/** Chapters: 0 precision, 1 scan, 2 detection, 3 understanding, 4 action, 5 proof. The fraction is the way through that chapter. */
export function scene(s: number) {
  const open = smoothstep(s, 2.8, 3.3);
  return {
    yaw: -0.55 + s * 0.28, distance: 0.74 + 0.1 * smoothstep(s, 0, 1) + 0.1 * open, shift: -0.3 * open, explode: open,
    machine: Math.max(1 - smoothstep(s, 1.55, 1.8), band(s, 2.6, 2.85, 3.6, 3.85)),
    beam: segment(s, 0.8, 1.45), beamOn: band(s, 0.78, 0.84, 1.4, 1.46),
    evidence: band(s, 1.7, 1.95, 2.5, 2.7), heat: smoothstep(s, 1.95, 2.3),
    labels: band(s, 3.15, 3.3, 3.5, 3.65), step: Math.floor(segment(s, 3.9, 4.4) * 3.999),
  };
}
/** The still picture of each chapter, for reduced motion and weak devices. */
export const still = (s: number) => [0, 1.47, 2.4, 3.4, 4.45, 5][Math.min(5, Math.max(0, Math.round(s)))]!;
