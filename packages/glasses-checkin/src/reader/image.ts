/**
 * Grayscale picture helpers for the reader. No DOM, so `bun test` and the offline benchmark (tools/bench) run the
 * same code the phone does. Everything works on 8-bit gray, one byte a pixel.
 *
 * These are textbook operations (bilinear/bicubic resampling, a 4-point homography, percentile stretch, gamma,
 * Sauvola's adaptive threshold with integral images). The decoders themselves are libraries (zxing-cpp through
 * zxing-wasm, and jsQR); these only prepare the pixels they get.
 */

export type Gray = { data: Uint8Array; width: number; height: number };
export type Point = { x: number; y: number };
/** Corners in order: top left, top right, bottom right, bottom left. */
export type Quad = [Point, Point, Point, Point];

export const gray = (width: number, height: number, data = new Uint8Array(width * height)): Gray => ({ data, width, height });

/** RGBA to gray with ZXing's own weights (BT.601, integer), so a picture reads the same once converted back. */
export function toGray(rgba: ArrayLike<number>, width: number, height: number): Gray {
  const n = width * height;
  const out = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) out[i] = (306 * rgba[j] + 601 * rgba[j + 1] + 117 * rgba[j + 2] + 512) >> 10;
  return gray(width, height, out);
}

/** Gray to RGBA, for decoders that take RGBA (jsQR, zxing-wasm's ImageData path). */
export function toRgba(g: Gray): Uint8ClampedArray<ArrayBuffer> {
  const n = g.width * g.height;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const v = g.data[i];
    out[j] = out[j + 1] = out[j + 2] = v;
    out[j + 3] = 255;
  }
  return out;
}

/** Half the size, each pixel the average of a 2x2 block. */
export function halve(g: Gray): Gray {
  const w = g.width >> 1;
  const h = g.height >> 1;
  const out = new Uint8Array(w * h);
  const s = g.data;
  const W = g.width;
  for (let y = 0; y < h; y++) {
    const a = 2 * y * W;
    for (let x = 0; x < w; x++) {
      const i = a + 2 * x;
      out[y * w + x] = (s[i] + s[i + 1] + s[i + W] + s[i + W + 1] + 2) >> 2;
    }
  }
  return gray(w, h, out);
}

/** The value at fraction `p` (0..1) of the histogram of a region (whole picture by default). */
export function percentile(g: Gray, p: number, rect?: { x: number; y: number; w: number; h: number }): number {
  const hist = new Uint32Array(256);
  const x0 = rect ? Math.max(0, rect.x | 0) : 0;
  const y0 = rect ? Math.max(0, rect.y | 0) : 0;
  const x1 = rect ? Math.min(g.width, (rect.x + rect.w) | 0) : g.width;
  const y1 = rect ? Math.min(g.height, (rect.y + rect.h) | 0) : g.height;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * g.width;
    for (let x = x0; x < x1; x++) hist[g.data[row + x]]++;
    n += Math.max(0, x1 - x0);
  }
  const target = p * n;
  let c = 0;
  for (let v = 0; v < 256; v++) {
    c += hist[v];
    if (c >= target && c > 0) return v;
  }
  return 255;
}

/** Spreads the levels from the `lo` to the `hi` percentile over 0..255. A washed-out code (gray on white) gets full contrast. */
export function stretch(g: Gray, lo = 0.02, hi = 0.98): Gray {
  const a = percentile(g, lo);
  const b = Math.max(a + 8, percentile(g, hi));
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round(((v - a) * 255) / (b - a))));
  return applyLut(g, lut);
}

/** out = 255 * (v / 255) ^ gamma. Gamma above 1 pulls light grays down away from clipped white. */
export function gamma(g: Gray, power: number): Gray {
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.round(255 * Math.pow(v / 255, power));
  return applyLut(g, lut);
}

export function applyLut(g: Gray, lut: Uint8Array): Gray {
  const out = new Uint8Array(g.data.length);
  for (let i = 0; i < out.length; i++) out[i] = lut[g.data[i]];
  return gray(g.width, g.height, out);
}

/** Sum table with one extra row and column of zeros: sum of [x0,x1) x [y0,y1) = S[y1][x1] - S[y0][x1] - S[y1][x0] + S[y0][x0]. */
function integrals(g: Gray): { sum: Float64Array; sq: Float64Array } {
  const W = g.width + 1;
  const sum = new Float64Array(W * (g.height + 1));
  const sq = new Float64Array(W * (g.height + 1));
  for (let y = 0; y < g.height; y++) {
    let rs = 0;
    let rq = 0;
    for (let x = 0; x < g.width; x++) {
      const v = g.data[y * g.width + x];
      rs += v;
      rq += v * v;
      sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + rs;
      sq[(y + 1) * W + x + 1] = sq[y * W + x + 1] + rq;
    }
  }
  return { sum, sq };
}

/**
 * Sauvola's adaptive threshold (Sauvola & Pietikäinen 2000): a pixel is dark when it's below
 * mean * (1 + k * (std / R - 1)) over a `win` x `win` window. Follows uneven light (glare falling off across the
 * code) where one threshold for the whole picture can't. Out: 0 or 255.
 */
export function sauvola(g: Gray, win: number, k = 0.2, R = 128): Gray {
  const { sum, sq } = integrals(g);
  const W = g.width + 1;
  const r = Math.max(1, win >> 1);
  const out = new Uint8Array(g.data.length);
  for (let y = 0; y < g.height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(g.height, y + r + 1);
    for (let x = 0; x < g.width; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(g.width, x + r + 1);
      const n = (x1 - x0) * (y1 - y0);
      const s = sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0];
      const q = sq[y1 * W + x1] - sq[y0 * W + x1] - sq[y1 * W + x0] + sq[y0 * W + x0];
      const mean = s / n;
      const std = Math.sqrt(Math.max(0, q / n - mean * mean));
      out[y * g.width + x] = g.data[y * g.width + x] > mean * (1 + k * (std / R - 1)) ? 255 : 0;
    }
  }
  return gray(g.width, g.height, out);
}

/**
 * Local contrast: each pixel scaled between the darkest and brightest levels around it (a `win` window, found on a
 * blurred copy so one noisy pixel doesn't set the range). Light falling off across the code (glare at one corner)
 * is evened out before a decoder's own binarizer sees it.
 */
export function localNormalize(g: Gray, win: number): Gray {
  const { sum, sq } = integrals(g);
  const W = g.width + 1;
  const r = Math.max(1, win >> 1);
  const out = new Uint8Array(g.data.length);
  for (let y = 0; y < g.height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(g.height, y + r + 1);
    for (let x = 0; x < g.width; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(g.width, x + r + 1);
      const n = (x1 - x0) * (y1 - y0);
      const s = sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0];
      const q = sq[y1 * W + x1] - sq[y0 * W + x1] - sq[y1 * W + x0] + sq[y0 * W + x0];
      const mean = s / n;
      const std = Math.sqrt(Math.max(0, q / n - mean * mean));
      // Mean +- 2 std covers a two-level (dark/light) window; below 6 levels of spread it's flat, left mid-gray.
      const v = std < 6 ? 128 : 128 + ((g.data[y * g.width + x] - mean) * 64) / std;
      out[y * g.width + x] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return gray(g.width, g.height, out);
}

/**
 * The 3x3 homography taking `from` corners to `to` corners (row-major, h[8] = 1), by solving the standard 8x8
 * system with Gaussian elimination.
 */
export function homography(from: Quad, to: Quad): number[] {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i];
    const { x: u, y: v } = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c];
    if (Math.abs(d) < 1e-12) throw new Error("degenerate quad");
    for (let k = c; k < 9; k++) A[c][k] /= d;
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c];
      if (f) for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return [A[0][8], A[1][8], A[2][8], A[3][8], A[4][8], A[5][8], A[6][8], A[7][8], 1];
}

export function project(h: number[], x: number, y: number): Point {
  const w = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

/** Catmull-Rom (Keys, a = -0.5) weights for a sample at fraction t between p1 and p2. */
function cubicWeights(t: number, w: Float64Array) {
  const t2 = t * t;
  const t3 = t2 * t;
  w[0] = -0.5 * t3 + t2 - 0.5 * t;
  w[1] = 1.5 * t3 - 2.5 * t2 + 1;
  w[2] = -1.5 * t3 + 2 * t2 + 0.5 * t;
  w[3] = 0.5 * t3 - 0.5 * t2;
}

/**
 * Resamples the quadrilateral `quad` of `src` into an upright `outW` x `outH` picture (perspective corrected),
 * with bicubic interpolation (sharper than bilinear when enlarging). Outside the source reads as `fill`.
 */
export function warp(src: Gray, quad: Quad, outW: number, outH: number, fill = 255): Gray {
  const h = homography([{ x: 0, y: 0 }, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH }], quad);
  const out = new Uint8Array(outW * outH);
  const S = src.data;
  const W = src.width;
  const H = src.height;
  const wx = new Float64Array(4);
  const wy = new Float64Array(4);
  for (let oy = 0; oy < outH; oy++) {
    const cy = oy + 0.5;
    for (let ox = 0; ox < outW; ox++) {
      const cx = ox + 0.5;
      const d = h[6] * cx + h[7] * cy + h[8];
      const sx = (h[0] * cx + h[1] * cy + h[2]) / d - 0.5;
      const sy = (h[3] * cx + h[4] * cy + h[5]) / d - 0.5;
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      if (ix < 1 || iy < 1 || ix >= W - 2 || iy >= H - 2) {
        out[oy * outW + ox] = ix < -1 || iy < -1 || ix > W || iy > H ? fill : S[Math.min(H - 1, Math.max(0, iy)) * W + Math.min(W - 1, Math.max(0, ix))];
        continue;
      }
      cubicWeights(sx - ix, wx);
      cubicWeights(sy - iy, wy);
      let v = 0;
      for (let j = 0; j < 4; j++) {
        const row = (iy - 1 + j) * W + ix - 1;
        v += wy[j] * (wx[0] * S[row] + wx[1] * S[row + 1] + wx[2] * S[row + 2] + wx[3] * S[row + 3]);
      }
      out[oy * outW + ox] = v < 0 ? 0 : v > 255 ? 255 : v + 0.5;
    }
  }
  return gray(outW, outH, out);
}

/** An axis-aligned piece of the picture, enlarged `scale` times (bicubic). */
export function crop(src: Gray, x: number, y: number, w: number, h: number, scale = 1): Gray {
  return warp(src, [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], Math.round(w * scale), Math.round(h * scale));
}

/** Black where the picture is below `t`, white elsewhere. */
export function threshold(g: Gray, t: number): Gray {
  const out = new Uint8Array(g.data.length);
  for (let i = 0; i < out.length; i++) out[i] = g.data[i] < t ? 0 : 255;
  return gray(g.width, g.height, out);
}

/** Grows dark areas of a black-and-white picture by `r` pixels (a square neighbourhood): thin modules thicken back. */
export function thickenDark(g: Gray, r: number): Gray {
  const { width: w, height: h } = g;
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let m = 255;
      for (let k = -r; k <= r && m; k++) m = Math.min(m, g.data[y * w + Math.min(w - 1, Math.max(0, x + k))]);
      tmp[y * w + x] = m;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let m = 255;
      for (let k = -r; k <= r && m; k++) m = Math.min(m, tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]);
      out[y * w + x] = m;
    }
  return gray(w, h, out);
}

/** 3x3 box blur (one pass), to take JPEG speckle off before a hard threshold. */
export function soften(g: Gray): Gray {
  const { width: w, height: h } = g;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy)) * w;
        for (let dx = -1; dx <= 1; dx++) s += g.data[yy + Math.min(w - 1, Math.max(0, x + dx))];
      }
      out[y * w + x] = (s + 4) / 9;
    }
  return gray(w, h, out);
}
