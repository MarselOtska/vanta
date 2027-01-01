import { describe, expect, it } from "vitest";
import { apply, cover, framed, type Orientation, uprightSize, uprightToFrame } from "../src/index.ts";

describe("coordinates", () => {
  it("turns an upright point into the buffer for every orientation", () => {
    const upright = [[1, 2, 3], [4, 5, 6]]; // 3 wide, 2 high
    const clockwise = [[4, 1], [5, 2], [6, 3]], counter = [[3, 6], [2, 5], [1, 4]], half = [[6, 5, 4], [3, 2, 1]];
    for (const [o, buffer] of [["up", upright], ["right", clockwise], ["left", counter], ["down", half]] as [Orientation, number[][]][]) {
      const w = buffer[0].length, h = buffer.length;
      expect(uprightSize(o, w, h)).toEqual({ width: 3, height: 2 });
      upright.forEach((row, y) => row.forEach((value, x) => {
        const p = uprightToFrame({ x: x + 0.5, y: y + 0.5 }, o, w, h);
        expect(buffer[Math.floor(p.y)][Math.floor(p.x)]).toBe(value);
      }));
    }
  });
  it("fills a tall screen with a 3:4 photo", () => {
    const c = cover(300, 400, { width: 390, height: 844 });
    expect(c.scale).toBeCloseTo(2.11); expect(c.y).toBeCloseTo(0); expect(c.x).toBeCloseTo((390 - 633) / 2);
  });
  it("cuts out what the corners show and never more than the photo", () => {
    expect(framed({ width: 1440, height: 1920 }, { width: 390, height: 844 }, 330)).toEqual({ side: 750, x: 345, y: 585 });
    expect(framed({ width: 400, height: 900 }, { width: 390, height: 844 }, 9999).side).toBe(400);
  });
  it("applies an affine map from three points", () => {
    expect(apply({ o: { x: 10, y: 20 }, x: { x: 10, y: 120 }, y: { x: 60, y: 20 } }, { x: 0.5, y: 0.5 })).toEqual({ x: 35, y: 70 });
  });
});
