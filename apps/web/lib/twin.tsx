"use client";
import { type Part, partLabel, parts } from "@vanta/motor/parts";
import type { Motor, View } from "@vanta/motor";
import { useEffect, useRef, useState } from "react";

/** The canvas loads three only when shown. Without WebGL the part list next to it still does everything. */
export function MotorCanvas({ view, counts, onSelect }: { view: View; counts: Partial<Record<Part, number>>; onSelect: (p: Part | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tags = useRef<Partial<Record<Part, HTMLSpanElement | null>>>({});
  const motor = useRef<Motor>(null);
  const latest = useRef({ view, onSelect }); latest.current = { view, onSelect };
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    import("@vanta/motor").then(({ mountMotor }) => {
      if (gone || !canvas.current) return;
      motor.current = mountMotor(canvas.current, {
        view: latest.current.view, interactive: true, light: matchMedia("(max-width: 900px)").matches, reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
        onSelect: (p) => latest.current.onSelect(p),
        onLabels: (at) => { for (const p of parts) { const tag = tags.current[p]; if (tag) tag.style.transform = `translate(${at[p].x.toFixed(1)}px, ${at[p].y.toFixed(1)}px)`; } },
      });
    }).catch(() => setFailed(true));
    return () => { gone = true; motor.current?.dispose(); motor.current = null; };
  }, []);
  useEffect(() => { motor.current?.set(view); }, [view]);

  if (failed) return <div className="stage"><p className="lead">This browser cannot draw the 3D view. Every part can still be chosen from the list.</p></div>;
  const named = (p: Part) => (view.isolate && view.selected ? p === view.selected : view.explode ? true : p === view.selected);
  return (
    <div className="stage">
      <canvas ref={canvas} role="img" aria-label="Three-dimensional view of the motor. Drag to turn it. Choose parts from the list." />
      {parts.map((p, i) => <span key={p} ref={(e) => { tags.current[p] = e; }} className="tag" data-on={named(p)} data-side={i % 2 ? "up" : "down"} aria-hidden>
        <span>{partLabel[p]}{counts[p] ? <b>{counts[p]}</b> : null}</span></span>)}
      <button className="turn" onClick={() => motor.current?.resetView()}>Reset the angle</button>
    </div>
  );
}
