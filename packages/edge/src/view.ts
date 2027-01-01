// Where things are: camera buffer, upright image, camera sensor and screen are four different coordinate systems.
import type { Point } from "./pose.ts";

/** How the buffer is turned relative to the upright picture. "right" means the buffer content is turned 90 degrees clockwise. */
export type Orientation = "up" | "down" | "left" | "right";
export const uprightSize = (o: Orientation, width: number, height: number) => o === "left" || o === "right" ? { width: height, height: width } : { width, height };
export function uprightToFrame(p: Point, o: Orientation, width: number, height: number): Point {
  if (o === "right") return { x: width - p.y, y: p.x };
  if (o === "left") return { x: p.y, y: height - p.x };
  if (o === "down") return { x: width - p.x, y: height - p.y };
  return p;
}
/** A picture scaled to fill a box, centred, with the overflow cut off. Gives the scale and the offset of the picture in the box. */
export function cover(width: number, height: number, box: { width: number; height: number }) {
  const scale = Math.max(box.width / width, box.height / height);
  return { scale, x: (box.width - width * scale) / 2, y: (box.height - height * scale) / 2 };
}
/** The part of the photo inside the four corners on the screen. The corners are centred and the preview fills the screen. */
export function framed(photo: { width: number; height: number }, screen: { width: number; height: number }, side: number) {
  const s = Math.floor(Math.min(side / cover(photo.width, photo.height, screen).scale, photo.width, photo.height));
  return { x: Math.floor((photo.width - s) / 2), y: Math.floor((photo.height - s) / 2), side: s };
}
/** An affine map known from where it sends (0,0), (1,0) and (0,1). */
export type Affine = { o: Point; x: Point; y: Point };
export const apply = (a: Affine, p: Point): Point => ({ x: a.o.x + (a.x.x - a.o.x) * p.x + (a.y.x - a.o.x) * p.y, y: a.o.y + (a.x.y - a.o.y) * p.x + (a.y.y - a.o.y) * p.y });
