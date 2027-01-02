/**
 * Finds the white barcode box of a wallet pass in a frame. Wallets put the code in a white box on a coloured card,
 * and at full brightness that box is the brightest thing the glasses see: blown out, but still a bright, roughly
 * square patch with the code's dark modules inside it. Bright pixels are grouped into connected patches (on a
 * half-size copy), and patches that are box-shaped, mostly filled and textured inside are kept, best first. Each
 * comes back as a quadrilateral in full-frame pixels, so the reader can crop it, correct its perspective and
 * enlarge it before decoding.
 */
import { halve, percentile, type Gray, type Quad } from "./image";

export type Box = {
  quad: Quad;
  score: number;
  /** Box side in frame pixels (longer side). */
  side: number;
  /** "box": the white barcode box itself. "dense": the darkest-textured square inside a bright card or screen. */
  kind?: "box" | "dense";
};

type Blob = { id: number; n: number; minX: number; maxX: number; minY: number; maxY: number; tl: number[]; tr: number[]; br: number[]; bl: number[] };

const area = (q: number[][]) => {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = q[i];
    const [x2, y2] = q[(i + 1) % 4];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
};
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Connected patches of pixels at or above `t` (4-connected), with each one's extreme points, and each pixel's patch id. */
function blobs(s: Gray, t: number, minPixels: number): { list: Blob[]; label: Int32Array } {
  const { width: w, height: h, data } = s;
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const out: Blob[] = [];
  let next = 0;
  for (let start = 0; start < w * h; start++) {
    if (label[start] || data[start] < t) continue;
    next++;
    let sp = 0;
    stack[sp++] = start;
    label[start] = next;
    const b: Blob = { id: next, n: 0, minX: w, maxX: 0, minY: h, maxY: 0, tl: [0, 0], tr: [0, 0], br: [0, 0], bl: [0, 0] };
    let sMin = Infinity, sMax = -Infinity, dMin = Infinity, dMax = -Infinity;
    while (sp) {
      const i = stack[--sp];
      const x = i % w;
      const y = (i - x) / w;
      b.n++;
      if (x < b.minX) b.minX = x;
      if (x > b.maxX) b.maxX = x;
      if (y < b.minY) b.minY = y;
      if (y > b.maxY) b.maxY = y;
      const sum = x + y;
      const diff = x - y;
      if (sum < sMin) { sMin = sum; b.tl = [x, y]; }
      if (sum > sMax) { sMax = sum; b.br = [x + 1, y + 1]; }
      if (diff > dMax) { dMax = diff; b.tr = [x + 1, y]; }
      if (diff < dMin) { dMin = diff; b.bl = [x, y + 1]; }
      if (x > 0 && !label[i - 1] && data[i - 1] >= t) { label[i - 1] = next; stack[sp++] = i - 1; }
      if (x < w - 1 && !label[i + 1] && data[i + 1] >= t) { label[i + 1] = next; stack[sp++] = i + 1; }
      if (y > 0 && !label[i - w] && data[i - w] >= t) { label[i - w] = next; stack[sp++] = i - w; }
      if (y < h - 1 && !label[i + w] && data[i + w] >= t) { label[i + w] = next; stack[sp++] = i + w; }
    }
    if (b.n >= minPixels) out.push(b);
  }
  return { list: out, label };
}

/** 3x3 maximum: bridges the thin white rim of a box that the code's dark modules break up at low resolution. */
function brighten(s: Gray): Gray {
  const { width: w, height: h, data } = s;
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      tmp[i] = Math.max(data[i], x > 0 ? data[i - 1] : 0, x < w - 1 ? data[i + 1] : 0);
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      out[i] = Math.max(tmp[i], y > 0 ? tmp[i - w] : 0, y < h - 1 ? tmp[i + w] : 0);
    }
  return { width: w, height: h, data: out };
}

/** Share of pixels in the quad (shrunk to its middle) darker than `t`: the code's modules, if it's a barcode box. */
function innerDark(s: Gray, q: number[][], t: number): number {
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4;
  const cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  const k = 0.6;
  const pts = q.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]);
  const x0 = Math.max(0, Math.floor(Math.min(...pts.map(p => p[0]))));
  const x1 = Math.min(s.width, Math.ceil(Math.max(...pts.map(p => p[0]))));
  const y0 = Math.max(0, Math.floor(Math.min(...pts.map(p => p[1]))));
  const y1 = Math.min(s.height, Math.ceil(Math.max(...pts.map(p => p[1]))));
  let dark = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++, n++) if (s.data[y * s.width + x] < t) dark++;
  return n ? dark / n : 0;
}

/**
 * On a light pass the barcode box doesn't stand out: card and box clip to the same white. The code is still the
 * densest dark texture on that white. So find the square window (0.3 of the bright patch's shorter side, a little
 * under the share Apple's 150 pt code takes of a 361 pt card or 393 pt screen) with the most dark pixels on the
 * patch, then fit the square to the dark pixels around it.
 */
function denseSquare(s: Gray, b: Blob, label: Int32Array, t: number): { x: number; y: number; side: number; density: number } | null {
  const bw = b.maxX - b.minX + 1;
  const bh = b.maxY - b.minY + 1;
  const side = Math.round(0.3 * Math.min(bw, bh));
  if (side < 7) return null;
  const W = bw + 1;
  // Dark pixels on the patch (the patch was found on the 3x3-brightened frame, so a code's small dark modules are
  // part of it), and pixels off it: the dark scene around a card or screen isn't texture.
  const isDark = new Uint8Array(bw * bh);
  const sum = new Int32Array(W * (bh + 1));
  const off = new Int32Array(W * (bh + 1));
  const dark = t - 25;
  for (let y = 0; y < bh; y++) {
    let row = 0, rowOff = 0;
    for (let x = 0; x < bw; x++) {
      const i = (b.minY + y) * s.width + b.minX + x;
      if (label[i] !== b.id) rowOff++;
      else if (s.data[i] < dark) {
        row++;
        isDark[y * bw + x] = 1;
      }
      sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row;
      off[(y + 1) * W + x + 1] = off[y * W + x + 1] + rowOff;
    }
  }
  const rect = (a: Int32Array, x: number, y: number) => a[(y + side) * W + x + side] - a[y * W + x + side] - a[(y + side) * W + x] + a[y * W + x];
  let best = -1, bx = 0, by = 0;
  const step = Math.max(1, side >> 3);
  const maxOff = side * side * 0.1;
  for (let y = 0; y + side <= bh; y += step) {
    for (let x = 0; x + side <= bw; x += step) {
      if (rect(off, x, y) > maxOff) continue;
      const n = rect(sum, x, y);
      if (n > best) { best = n; bx = x; by = y; }
    }
  }
  const density = best / (side * side);
  if (best < 0 || density < 0.08) return null;
  // Fit: the middle 96% of the dark pixels within half a window around the best one.
  const x0 = Math.max(0, bx - (side >> 1)), x1 = Math.min(bw, bx + side + (side >> 1));
  const y0 = Math.max(0, by - (side >> 1)), y1 = Math.min(bh, by + side + (side >> 1));
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (isDark[y * bw + x]) { xs.push(x); ys.push(y); }
  xs.sort((a, c) => a - c);
  ys.sort((a, c) => a - c);
  const at = (a: number[], p: number) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  const fx0 = at(xs, 0.02), fx1 = at(xs, 0.98) + 1, fy0 = at(ys, 0.02), fy1 = at(ys, 0.98) + 1;
  const fit = Math.max(fx1 - fx0, fy1 - fy0, 7);
  const cx = (fx0 + fx1) / 2, cy = (fy0 + fy1) / 2;
  return { x: b.minX + cx - fit / 2, y: b.minY + cy - fit / 2, side: fit, density };
}

/**
 * Candidate barcode boxes in a frame, best first (at most `max`). Two brightness cuts are tried: the brightest
 * levels alone separate a blown-out box from a bright card around it; a lower cut finds a box that isn't clipped.
 */
export function findBoxes(frame: Gray, max = 2): Box[] {
  // Work at about 640 wide: a box at 2 ft is still 20+ pixels there.
  let s = frame;
  let f = 1;
  while (s.width > 800) {
    s = halve(s);
    f *= 2;
  }
  const top = percentile(s, 0.999);
  if (top < 90) return [];
  const minSide = 9; // work pixels; a box smaller than this has under ~1 px per module in the frame
  const found: Box[] = [];
  // The same box found at both cuts: keep the better-scored one.
  const add = (box: Box) => {
    const dup = found.findIndex(o => Math.abs(o.quad[0].x - box.quad[0].x) + Math.abs(o.quad[2].y - box.quad[2].y) < box.side * 0.3);
    if (dup < 0) found.push(box);
    else if (found[dup].score < box.score) found[dup] = box;
  };
  const bright = brighten(s);
  for (const t of [Math.max(150, top - 12), Math.max(110, Math.round(top * 0.8))]) {
    const { list, label } = blobs(bright, t, minSide * minSide * 0.4);
    for (const b of list) {
      const bw = b.maxX - b.minX + 1;
      const bh = b.maxY - b.minY + 1;
      if (bw < minSide || bh < minSide) continue;
      if (bw > s.width * 0.7 || bh > s.height * 0.95) continue;
      const q = [b.tl, b.tr, b.br, b.bl];
      const a = area(q);
      if (a < minSide * minSide) continue;
      const fill = b.n / a;
      const top = dist(q[0], q[1]), right = dist(q[1], q[2]), bottom = dist(q[2], q[3]), left = dist(q[3], q[0]);
      const aspect = (top + bottom) / Math.max(1, left + right);
      // Opposite sides of a box seen at an angle stay within about 2:1 of each other.
      const skew = Math.max(top, bottom) / Math.max(1, Math.min(top, bottom)) + Math.max(left, right) / Math.max(1, Math.min(left, right)) - 2;
      if (aspect < 0.55 || aspect > 1.8 || skew > 1.5 || fill < 0.4) {
        // Not box-shaped: maybe a whole light card or screen with the code somewhere on it.
        const d = bw >= 24 && bh >= 24 && fill >= 0.4 ? denseSquare(s, b, label, t) : null;
        if (d) {
          const m = d.side * 0.15;
          const quad = [
            { x: (d.x - m) * f, y: (d.y - m) * f },
            { x: (d.x + d.side + m) * f, y: (d.y - m) * f },
            { x: (d.x + d.side + m) * f, y: (d.y + d.side + m) * f },
            { x: (d.x - m) * f, y: (d.y + d.side + m) * f },
          ] as Quad;
          add({ quad, score: 0.25 * Math.min(1, d.density * 2), side: (d.side + 2 * m) * f, kind: "dense" });
        }
        continue;
      }
      const dark = innerDark(s, q, t);
      // A plain white patch (a lamp, a white card) has nothing dark inside; a code's box has its modules.
      if (dark < 0.02) continue;
      const cx = (b.minX + b.maxX) / 2 / s.width - 0.5;
      const cy = (b.minY + b.maxY) / 2 / s.height - 0.5;
      const central = 1 - Math.min(0.6, Math.hypot(cx, cy));
      const squareness = 1 - Math.min(0.5, Math.abs(Math.log(aspect)));
      const score = Math.min(1, fill) * squareness * central * Math.min(1, dark * 5) * Math.min(1, Math.sqrt(a) / 20) / (1 + skew);
      const quad = q.map(([x, y]) => ({ x: x * f, y: y * f })) as Quad;
      add({ quad, score, side: Math.max(top, right, bottom, left) * f, kind: "box" });
    }
  }
  return found.sort((a, b) => b.score - a.score).slice(0, max);
}

/** A quad grown by `k` of its size on every side, about its centre. */
export function grow(q: Quad, k: number): Quad {
  const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
  const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
  return q.map(p => ({ x: cx + (p.x - cx) * (1 + 2 * k), y: cy + (p.y - cy) * (1 + 2 * k) })) as Quad;
}
