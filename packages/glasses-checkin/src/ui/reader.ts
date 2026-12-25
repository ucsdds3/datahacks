/**
 * Reads QR codes in the live view's frames, like the check-in desk's scanner:
 * the phone's own BarcodeDetector where the WebView has one (Android), and
 * otherwise (iPhone) ZXing and jsQR taking turns. jsQR reads one view of the
 * frame per call, in turn: a zoomed-in center for passes at arm's length, the
 * middle at full detail, and the whole frame for passes held close or off to
 * the side. ZXing reads the whole frame and the middle enlarged, in turn.
 */

import jsQR from "jsqr";

/** One view of the frame: the source rectangle, the size it's drawn at, and whether to sharpen it. */
export type View = { name: string; sx: number; sy: number; sw: number; sh: number; dw: number; dh: number; sharpen?: boolean; washed?: boolean };

/**
 * Grayscale, contrast stretched (ignoring the darkest and brightest 1%), then
 * sharpened. Brings back QR edges the video compression softened. RGBA in and out.
 */
export function enhance(px: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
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
      // Unsharp mask: push each pixel away from its 4 neighbours' average.
      if (x > 0 && y > 0 && x < w - 1 && y < h - 1) v += 0.8 * (4 * v - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]);
      v = ((v - lo) * 255) / span;
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}

/**
 * For a phone screen the camera overexposed: the QR's dark squares come out light gray against clipped white,
 * too little contrast for jsQR. A steep curve on the highlights (gamma 5) pulls them apart again. In a test with
 * a 640x360 frame it read codes whose dark squares were lifted to 215 of 255, where the plain frame failed from
 * 190. A fully blown-out screen (white on white) can't be brought back. RGBA in and out.
 */
const WASHED = new Uint8ClampedArray(256).map((_, v) => 255 * Math.pow(v / 255, 5));
export function unwash(px: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(px.length);
  for (let i = 0; i < px.length; i += 4) {
    const v = WASHED[(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) | 0];
    out[i] = out[i + 1] = out[i + 2] = v;
    out[i + 3] = 255;
  }
  return out;
}

/**
 * The views jsQR takes in turn. A pass at arm's length is a small square in the
 * glasses' wide frame, too few pixels per module for jsQR; the zoomed view
 * gives it twice as many. Each view is a third to a half of a full frame's pixels.
 */
export function views(vw: number, vh: number): View[] {
  const center = (part: number, zoom: number, name: string): View => {
    const sw = Math.round(vw * part);
    const sh = Math.round(vh * part);
    // A 1080p frame already has the pixels: zoom only as far as 800 wide, never below 1×.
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

export type QrReader = { engine: "native" | "jsqr" | "zxing"; read: (video: HTMLVideoElement) => Promise<string | null> };

type Detector = { detect: (source: HTMLVideoElement) => Promise<{ rawValue?: string }[]> };
type DetectorClass = {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats: () => Promise<string[]>;
};

async function nativeReader(): Promise<QrReader | null> {
  const Detector = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (!Detector) return null;
  try {
    if (!(await Detector.getSupportedFormats()).includes("qr_code")) return null;
    const detector = new Detector({ formats: ["qr_code"] });
    return {
      engine: "native",
      read: async video => (await detector.detect(video)).find(c => c.rawValue)?.rawValue ?? null,
    };
  } catch {
    return null;
  }
}

export function jsqrReader(): QrReader {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let turn = 0;
  return {
    engine: "jsqr",
    read: async video => {
      if (!ctx || !video.videoWidth) return null;
      const all = views(video.videoWidth, video.videoHeight);
      const v = all[turn++ % all.length];
      if (canvas.width !== v.dw || canvas.height !== v.dh) {
        canvas.width = v.dw;
        canvas.height = v.dh;
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(video, v.sx, v.sy, v.sw, v.sh, 0, 0, v.dw, v.dh);
      const { data } = ctx.getImageData(0, 0, v.dw, v.dh);
      return jsQR(v.sharpen ? enhance(data, v.dw, v.dh) : v.washed ? unwash(data) : data, v.dw, v.dh, { inversionAttempts: "dontInvert" })?.data || null;
    },
  };
}

/**
 * ZXing and jsQR taking turns frame by frame, ZXing on three views with jsQR's next view between each: the whole
 * frame, the middle enlarged 2×, and the middle enlarged and darkened by the unwash curve. The darkened view is for
 * screens at full brightness, where light bleeds into the dark squares: in a test with simulated overexposure it took
 * ZXing from 6 to 9 reads of 9 at moderate glow and from 0 to 3 at strong glow (2026-12-21). It loses passes at normal
 * brightness, so it is a view of its own, not a replacement.
 */
function pairedReader(zxing: (image: ImageData) => Promise<string | null>): QrReader {
  const js = jsqrReader();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let turn = 0;
  return {
    engine: "zxing",
    read: async video => {
      const t = turn++ % 6;
      if (t % 2 === 1 || !ctx || !video.videoWidth) return js.read(video);
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const [sx, sy, sw, sh] = t === 0 ? [0, 0, vw, vh] : [vw / 4, vh / 4, vw / 2, vh / 2];
      if (canvas.width !== vw || canvas.height !== vh) {
        canvas.width = vw;
        canvas.height = vh;
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, vw, vh);
      const image = ctx.getImageData(0, 0, vw, vh);
      if (t === 4) image.data.set(unwash(image.data));
      return zxing(image);
    },
  };
}

const ZXING_LOAD_MS = 8_000;

/** The phone's detector if it reads QR codes; otherwise ZXing with jsQR, or jsQR alone if ZXing doesn't load. */
export async function makeReader(): Promise<QrReader> {
  const native = await nativeReader();
  if (native) return native;
  try {
    const { loadZxing } = await import("./zxing");
    const zxing = await Promise.race([loadZxing(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), ZXING_LOAD_MS))]);
    console.log("[dh] ui: reader zxing + jsqr");
    return pairedReader(zxing);
  } catch (e) {
    console.log("[dh] ui: reader jsqr (zxing didn't load:", String((e as Error)?.message ?? e).slice(0, 80) + ")");
    return jsqrReader();
  }
}
