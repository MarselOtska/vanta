import Lenis from "lenis";
import "lenis/dist/lenis.css";
import type { Motor } from "@vanta/motor";
import { type Part, partLabel, parts } from "@vanta/motor/parts";
import { scene, still } from "./scroll";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const root = document.documentElement, machine = $("machine"), canvas = $<HTMLCanvasElement>("motor"), beam = $("beam"), labels = $("labels"), evidence = $("evidence");
const poster = $<HTMLImageElement>("poster"), posterOpen = $("poster-open"), heat = document.getElementById("heat"), steps = [...$("steps").children];
const chapters = [...document.querySelectorAll<HTMLElement>("main > section")];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const device = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
const weak = (device.deviceMemory ?? 8) <= 2 || device.hardwareConcurrency <= 2 || device.connection?.saveData === true;

let motor: Motor | null = null, tops: number[] = [], lenis: Lenis | null = null, queued = false;

const names = Object.fromEntries(parts.map((p): [Part, HTMLElement] => {
  const li = document.createElement("li"); const text = document.createElement("span"); text.textContent = partLabel[p]; li.append(text); labels.append(li);
  // Neighbours alternate above and below the axis, so their names never collide.
  li.className = p === "terminal-box" ? "near" : p === "housing" ? "below far" : p === "rotor" || p === "shaft" ? "below" : ""; return [p, li];
})) as Record<Part, HTMLElement>;

/** How far the reader is, in chapters. Depends on the scroll position and nothing else. */
function position() {
  const y = scrollY;
  let i = tops.findLastIndex((t) => y >= t - 1);
  if (i < 0) i = 0;
  const top = tops[i]!, next = tops[i + 1];
  return next === undefined ? i : i + Math.min(1, (y - top) / (next - top));
}
function draw() {
  queued = false;
  const at = position(), v = scene(calm.matches || weak ? still(at) : at);
  motor?.set({ yaw: v.yaw, distance: v.distance, explode: v.explode, shift: v.shift });
  machine.style.opacity = `${v.machine}`;
  labels.style.opacity = motor ? `${v.labels}` : "0";
  beam.style.opacity = `${v.beamOn}`; beam.style.left = `${8 + v.beam * 84}%`;
  evidence.style.opacity = `${v.evidence}`; evidence.style.visibility = v.evidence ? "visible" : "hidden";
  if (heat) heat.style.clipPath = `inset(0 ${(1 - v.heat) * 100}% 0 0)`;
  if (!motor) { poster.style.opacity = `${1 - v.explode}`; posterOpen.style.opacity = `${v.explode}`; }
  steps.forEach((li, i) => li.classList.toggle("on", i <= v.step));
}
const request = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
const measure = () => { tops = chapters.map((c) => c.getBoundingClientRect().top + scrollY); request(); };

function pace() {
  root.classList.toggle("calm", calm.matches || weak);
  if (calm.matches || weak) { lenis?.destroy(); lenis = null; }
  else lenis ??= new Lenis({ autoRaf: true, anchors: true, lerp: 0.14 });
  request();
}

async function start() {
  if (weak) return;
  const { mountMotor } = await import("@vanta/motor");
  try {
    // The scroll position is the animation, so the motor itself must not add easing of its own.
    motor = mountMotor(canvas, { reducedMotion: true, light: innerWidth < 900, view: scene(0), onLabels(at) {
      for (const p of parts) names[p].style.transform = `translate(${at[p].x.toFixed(1)}px, ${at[p].y.toFixed(1)}px)`;
    } });
    root.classList.add("live");
    request();
  } catch { /* No WebGL: the posters stay. */ }
}

new ResizeObserver(measure).observe(document.body);
addEventListener("scroll", request, { passive: true });
calm.addEventListener("change", pace);
measure(); pace();
// Starting WebGL blocks the page for a moment, so the words and the still motor are painted first.
const painted = () => new Promise<void>((done) => { const wait = setTimeout(done, 1000); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(wait); done(); })); });
void poster.decode().catch(() => {}).then(painted).then(start);

// scripts/posters.mjs renders the still pictures through this.
Object.assign(window, { __vanta: { scene, motor: () => motor } });
