// The same steps as services/vision-service/vanta_vision/imaging.py. test/parity.test.ts holds the two together.
export const SIZE = 256;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

export type Pixels = { width: number; height: number; data: ArrayLike<number>; channels: 3 | 4 };
export type Limits = { minSharpness: number; maxDark: number; maxBright: number };
export type Quality = "acceptable" | "underexposed" | "overexposed" | "blurred";
export type Region = { x: number; y: number; width: number; height: number; peak: number };

/** Weight of every source pixel that a target pixel covers, as OpenCV does for INTER_AREA when shrinking. */
function cover(from: number, to: number) {
  const scale = from / to;
  return Array.from({ length: to }, (_, i) => {
    const start = i * scale, end = Math.min(start + scale, from), first = Math.floor(start), weights: number[] = [];
    for (let s = first; s < end - 1e-6; s++) weights.push((Math.min(s + 1, end) - Math.max(s, start)) / (end - start));
    return { first, weights };
  });
}

/** Shrinks to 256 x 256 RGB. The aspect ratio is not kept, because the model was trained that way. */
export function resize(image: Pixels): Uint8Array {
  const { width, height, data, channels } = image;
  if (Math.min(width, height) < SIZE) throw new RangeError(`Shortest side must be at least ${SIZE}px`);
  const across = cover(width, SIZE), down = cover(height, SIZE);
  const out = new Uint8Array(SIZE * SIZE * 3), row = new Float64Array(SIZE * 3);
  for (let y = 0; y < SIZE; y++) {
    row.fill(0);
    const { first: top, weights: tall } = down[y];
    for (let j = 0; j < tall.length; j++) for (let x = 0; x < SIZE; x++) {
      const { first: left, weights: wide } = across[x];
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < wide.length; i++) {
        const p = ((top + j) * width + left + i) * channels, w = wide[i];
        r += data[p] * w; g += data[p + 1] * w; b += data[p + 2] * w;
      }
      row[x * 3] += r * tall[j]; row[x * 3 + 1] += g * tall[j]; row[x * 3 + 2] += b * tall[j];
    }
    for (let i = 0; i < row.length; i++) out[y * SIZE * 3 + i] = Math.round(row[i]);
  }
  return out;
}

/** 256 x 256 RGB to the normalised 1 x 3 x 256 x 256 input of the model. */
export function toTensor(rgb: Uint8Array): Float32Array {
  const plane = SIZE * SIZE, out = new Float32Array(plane * 3);
  for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) out[c * plane + i] = (rgb[i * 3 + c] / 255 - MEAN[c]) / STD[c];
  return out;
}

export function measure(rgb: Uint8Array) {
  const n = SIZE * SIZE, gray = new Uint8Array(n);
  let dark = 0, bright = 0;
  for (let i = 0; i < n; i++) {
    const v = gray[i] = (rgb[i * 3] * 9798 + rgb[i * 3 + 1] * 19235 + rgb[i * 3 + 2] * 3735 + 16384) >> 15;
    if (v < 10) dark++; if (v > 245) bright++;
  }
  const at = (x: number, y: number) => gray[mirror(y) * SIZE + mirror(x)];
  let sum = 0, squares = 0;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const edge = at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1) - 4 * at(x, y);
    sum += edge; squares += edge * edge;
  }
  return { sharpness: squares / n - (sum / n) ** 2, dark: dark / n, bright: bright / n };
}
const mirror = (i: number) => i < 0 ? -i : i >= SIZE ? 2 * SIZE - 2 - i : i;

export function assess(rgb: Uint8Array, limits: Limits): Quality {
  const m = measure(rgb);
  return m.dark > limits.maxDark ? "underexposed" : m.bright > limits.maxBright ? "overexposed" : m.sharpness < limits.minSharpness ? "blurred" : "acceptable";
}

/** Connected areas above the pixel threshold, in 0..1 image coordinates, strongest first. */
export function findRegions(map: ArrayLike<number>, width: number, height: number, threshold: number, limit = 5): Region[] {
  const seen = new Uint8Array(width * height), found: Region[] = [];
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || !(map[start] > threshold)) continue;
    const stack = [start];
    seen[start] = 1;
    let area = 0, peak = -Infinity, x0 = width, x1 = 0, y0 = height, y1 = 0;
    while (stack.length) {
      const i = stack.pop()!, x = i % width, y = (i - x) / width;
      area++; peak = Math.max(peak, map[i]); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
        const j = ny * width + nx;
        if (!seen[j] && map[j] > threshold) { seen[j] = 1; stack.push(j); }
      }
    }
    if (area >= 16) found.push({ x: x0 / width, y: y0 / height, width: (x1 - x0 + 1) / width, height: (y1 - y0 + 1) / height, peak });
  }
  return found.sort((a, b) => b.peak - a.peak).slice(0, limit);
}

// Eight points of the inferno colour map from index 90 up, enough to match the server overlay by eye.
const RAMP = [[106, 23, 110], [135, 33, 107], [165, 44, 96], [194, 58, 79], [219, 80, 59], [239, 108, 35], [250, 146, 7], [251, 187, 31], [242, 230, 98], [252, 255, 164]];
/** RGBA overlay on the fixed scale of the model, so two inspections are comparable. */
export function heatmap(map: ArrayLike<number>, [low, high]: readonly [number, number]): Uint8Array {
  const out = new Uint8Array(map.length * 4);
  for (let i = 0; i < map.length; i++) {
    const t = Math.min(1, Math.max(0, (map[i] - low) / Math.max(high - low, 1e-6))), p = t * (RAMP.length - 1), k = Math.min(RAMP.length - 2, Math.floor(p));
    for (let c = 0; c < 3; c++) out[i * 4 + c] = RAMP[k][c] + (RAMP[k + 1][c] - RAMP[k][c]) * (p - k);
    out[i * 4 + 3] = Math.sqrt(t) * 255;
  }
  return out;
}
