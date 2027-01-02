/**
 * The reader as it was before the pipeline (src/ui/reader.ts at commit 4946601), frozen here so the benchmark can
 * compare against it: ZXing and jsQR taking turns frame by frame, ZXing on the whole frame, the middle enlarged 2x
 * and the middle enlarged and darkened (gamma 5), jsQR on its six views in turn. The browser drew each view with
 * canvas drawImage (smoothing "high"); bilinear stands in for that here.
 */
import jsQR from "jsqr";

export type Rgba = { data: Uint8ClampedArray; width: number; height: number };
export type ZxingRead = (image: Rgba) => Promise<string | null>;

type View = { name: string; sx: number; sy: number; sw: number; sh: number; dw: number; dh: number; sharpen?: boolean; washed?: boolean };

function enhance(px: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const n = w * h;
  const g = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const v = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    g[i] = v;
    hist[v | 0]++;
  }
  const cut = n * 0.01;
  let lo = 0;
  for (let c = 0; lo < 255 && c + hist[lo] <= cut; lo++) c += hist[lo];
  let hi = 255;
  for (let c = 0; hi > 0 && c + hist[hi] <= cut; hi--) c += hist[hi];
  const span = Math.max(16, hi - lo);
  const out = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = g[i];
      if (x > 0 && y > 0 && x < w - 1 && y < h - 1) v += 0.8 * (4 * v - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]);
      v = ((v - lo) * 255) / span;
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}

const WASHED = new Uint8ClampedArray(256).map((_, v) => 255 * Math.pow(v / 255, 5));
function unwash(px: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(px.length);
  for (let i = 0; i < px.length; i += 4) {
    const v = WASHED[(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) | 0];
    out[i] = out[i + 1] = out[i + 2] = v;
    out[i + 3] = 255;
  }
  return out;
}

function views(vw: number, vh: number): View[] {
  const center = (part: number, zoom: number, name: string): View => {
    const sw = Math.round(vw * part);
    const sh = Math.round(vh * part);
    const z = Math.max(1, Math.min(zoom, 800 / Math.max(sw, sh)));
    return { name, sx: Math.round((vw - sw) / 2), sy: Math.round((vh - sh) / 2), sw, sh, dw: Math.round(sw * z), dh: Math.round(sh * z) };
  };
  const fit = Math.min(1, 800 / Math.max(vw, vh));
  return [
    center(0.3, 2, "zoom"),
    { ...center(0.3, 2, "zoom sharpened"), sharpen: true },
    { ...center(0.3, 2, "zoom washed"), washed: true },
    center(0.5, 1, "middle"),
    { ...center(0.5, 1, "middle washed"), washed: true },
    { name: "whole", sx: 0, sy: 0, sw: vw, sh: vh, dw: Math.round(vw * fit), dh: Math.round(vh * fit) },
  ];
}

/** canvas drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh) with smoothing, as bilinear. */
export function drawScaled(src: Rgba, sx: number, sy: number, sw: number, sh: number, dw: number, dh: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dw * dh * 4);
  const fx = sw / dw, fy = sh / dh;
  const W = src.width, H = src.height, S = src.data;
  for (let y = 0; y < dh; y++) {
    const py = sy + (y + 0.5) * fy - 0.5;
    const y0 = Math.max(0, Math.min(H - 1, Math.floor(py))), y1 = Math.min(H - 1, y0 + 1), ty = Math.min(1, Math.max(0, py - y0));
    for (let x = 0; x < dw; x++) {
      const px = sx + (x + 0.5) * fx - 0.5;
      const x0 = Math.max(0, Math.min(W - 1, Math.floor(px))), x1 = Math.min(W - 1, x0 + 1), tx = Math.min(1, Math.max(0, px - x0));
      const o = (y * dw + x) * 4;
      for (let c = 0; c < 3; c++) {
        const a = S[(y0 * W + x0) * 4 + c] * (1 - tx) + S[(y0 * W + x1) * 4 + c] * tx;
        const b = S[(y1 * W + x0) * 4 + c] * (1 - tx) + S[(y1 * W + x1) * 4 + c] * tx;
        out[o + c] = a * (1 - ty) + b * ty;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

/** One reader instance: call `read` once per frame, in order (it takes turns like the phone did). */
export function oldReader(zxing: ZxingRead) {
  let jsTurn = 0;
  let turn = 0;
  const js = (f: Rgba) => {
    const all = views(f.width, f.height);
    const v = all[jsTurn++ % all.length];
    const data = drawScaled(f, v.sx, v.sy, v.sw, v.sh, v.dw, v.dh);
    return jsQR(v.sharpen ? enhance(data, v.dw, v.dh) : v.washed ? unwash(data) : data, v.dw, v.dh, { inversionAttempts: "dontInvert" })?.data || null;
  };
  return {
    read: async (f: Rgba): Promise<string | null> => {
      const t = turn++ % 6;
      if (t % 2 === 1) return js(f);
      const vw = f.width, vh = f.height;
      const [sx, sy, sw, sh] = t === 0 ? [0, 0, vw, vh] : [vw / 4, vh / 4, vw / 2, vh / 2];
      const data = t === 0 ? new Uint8ClampedArray(f.data) : drawScaled(f, sx, sy, sw, sh, vw, vh);
      if (t === 4) data.set(unwash(data));
      return zxing({ data, width: vw, height: vh });
    },
  };
}
