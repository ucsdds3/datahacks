/**
 * The frame reader: locate the white barcode box, rectify and enlarge it, then hand a few deterministic
 * enhancements of it to the decoders (ZXing first, jsQR as a second opinion) until one reads or the frame's time
 * budget runs out. Attempts that didn't fit carry over to the next frame, so over a few frames every attempt runs.
 * When no box is found (a light pass, where the box doesn't stand out from the card), the whole frame and its
 * enlarged middle are read instead, as before.
 *
 * DOM-free: the phone (src/ui/reader.ts) and the offline benchmark (tools/bench) pass in frames and decoders.
 */
import { applyLut, crop, gamma, percentile, sauvola, soften, stretch, threshold, warp, type Gray } from "./image";
import { findBoxes, grow, type Box } from "./locate";

export type Binarizer = "LocalAverage" | "GlobalHistogram" | "FixedThreshold" | "BoolCast";
export type ZxingOptions = { binarizer?: Binarizer; tryDenoise?: boolean; whole?: boolean };
export type Decoders = {
  /** zxing-cpp (zxing-wasm) on a gray picture. */
  zxing: (img: Gray, opts: ZxingOptions) => Promise<string | null>;
  /** jsQR on a gray picture. */
  jsqr?: (img: Gray) => string | null;
};

/** Long side of the rectified box, in pixels: about 8 per module for a 21x21 code in Apple's box. */
export const BOX_PX = 200;

/** The box's middle (mostly the code), for setting contrast levels from the code alone. */
function innerLevels(g: Gray, lo: number, hi: number): [number, number] {
  const r = { x: g.width * 0.15, y: g.height * 0.12, w: g.width * 0.7, h: g.height * 0.6 };
  const a = percentile(g, lo, r);
  return [a, Math.max(a + 8, percentile(g, hi, r))];
}

/** Contrast stretched between the code's own darkest and brightest levels (2nd and 98th percentile). */
export function stretchCode(g: Gray): Gray {
  const [a, b] = innerLevels(g, 0.02, 0.98);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round(((v - a) * 255) / (b - a))));
  return applyLut(g, lut);
}

/** Rectifies a found box: grown a little (so the code's edge is inside), perspective corrected, enlarged. */
export function rectify(frame: Gray, box: Box, longSide = BOX_PX): Gray {
  const q = grow(box.quad, 0.06);
  const w = Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y) + Math.hypot(q[2].x - q[3].x, q[2].y - q[3].y);
  const h = Math.hypot(q[3].x - q[0].x, q[3].y - q[0].y) + Math.hypot(q[2].x - q[1].x, q[2].y - q[1].y);
  // Never shrink: a box held close is already big enough.
  const k = Math.max(longSide / Math.max(w / 2, h / 2), 1);
  return warp(frame, q, Math.round((w / 2) * k), Math.round((h / 2) * k));
}

export type Attempt = { name: string; run: (img: Gray, d: Decoders) => Promise<string | null> | string | null };

/**
 * Black for anything a little darker than the code's white, after a slight blur. On an overexposed screen the dark
 * modules aren't dark any more, only a few levels under the clipped white; this keeps them.
 */
export function nearWhite(g: Gray, k = 0.12): Gray {
  const s = soften(g);
  const [lo, hi] = innerLevels(s, 0.02, 0.98);
  return threshold(s, hi - Math.max(4, k * (hi - lo)));
}

/**
 * What to try on a rectified box, in order. Chosen with the benchmark (tools/bench/README.md): from 15 candidates,
 * the ones that read frames the others missed, the most-reading first. Each costs about 0.3 to 2 ms on a laptop for
 * a 200 px box, so a frame usually gets through all of them.
 */
export const BOX_ATTEMPTS: Attempt[] = [
  { name: "gamma 3", run: (g, d) => d.zxing(stretchCode(gamma(g, 3)), {}) },
  { name: "stretch", run: (g, d) => d.zxing(stretchCode(g), {}) },
  { name: "near white", run: (g, d) => d.zxing(nearWhite(g), { binarizer: "FixedThreshold" }) },
  { name: "plain", run: (g, d) => d.zxing(g, {}) },
  { name: "gamma 6", run: (g, d) => d.zxing(stretchCode(gamma(g, 6)), {}) },
  { name: "gamma 3 histogram", run: (g, d) => d.zxing(stretchCode(gamma(g, 3)), { binarizer: "GlobalHistogram" }) },
  { name: "jsqr gamma 3", run: (g, d) => d.jsqr?.(stretchCode(gamma(g, 3))) ?? null },
  { name: "sauvola", run: (g, d) => d.zxing(sauvola(g, Math.max(15, Math.round(g.width / 4)) | 1, 0.1), { binarizer: "FixedThreshold" }) },
];

const middle = (g: Gray, z: number) => crop(g, g.width / 4, g.height / 4, g.width / 2, g.height / 2, z);

/**
 * When no box is found, or there's time left: the whole frame, and its middle enlarged, stretched or darkened (the
 * old reader's views, which still catch a light pass the box search misses).
 */
export const FRAME_ATTEMPTS: Attempt[] = [
  { name: "whole", run: (g, d) => d.zxing(g, { whole: true }) },
  { name: "middle 2x gamma 5", run: (g, d) => d.zxing(gamma(middle(g, 2), 5), { whole: true }) },
  { name: "middle 2x", run: (g, d) => d.zxing(middle(g, 2), { whole: true }) },
  { name: "middle 2x jsqr", run: (g, d) => d.jsqr?.(stretch(middle(g, 1.5))) ?? null },
];

export type FrameResult = { text: string | null; by: string | null; tried: string[]; boxes: Box[]; ms: number };

export type PipelineOptions = {
  /** Stop starting new attempts after this long on one frame (the one running finishes). */
  budgetMs?: number;
  now?: () => number;
  boxAttempts?: Attempt[];
  frameAttempts?: Attempt[];
};

/**
 * Reads one frame at a time. Keeps a little state between frames: where in the attempt list it stopped, and which
 * attempt read last (tried first next time, so the second read the agreement check wants comes quickly).
 */
export class Pipeline {
  private next = 0;
  private nextFrame = 0;
  private lastWin: string | null = null;
  private readonly budget: number;
  private readonly now: () => number;
  private readonly boxAttempts: Attempt[];
  private readonly frameAttempts: Attempt[];

  constructor(private readonly decoders: Decoders, o: PipelineOptions = {}) {
    this.budget = o.budgetMs ?? 60;
    this.now = o.now ?? (() => performance.now());
    this.boxAttempts = o.boxAttempts ?? BOX_ATTEMPTS;
    this.frameAttempts = o.frameAttempts ?? FRAME_ATTEMPTS;
  }

  async read(frame: Gray): Promise<FrameResult> {
    const start = this.now();
    const tried: string[] = [];
    const over = () => this.now() - start > this.budget;
    const boxes = findBoxes(frame, 2);
    const done = (text: string | null, by: string | null): FrameResult => {
      if (text) this.lastWin = by;
      return { text, by, tried, boxes, ms: this.now() - start };
    };
    const crops = boxes.map(b => rectify(frame, b));
    if (crops.length) {
      // The attempt that read last time first, then on down the list from where the last frame stopped.
      const order: Attempt[] = [];
      const win = this.boxAttempts.find(a => a.name === this.lastWin);
      if (win) order.push(win);
      for (let i = 0; i < this.boxAttempts.length; i++) {
        const a = this.boxAttempts[(this.next + i) % this.boxAttempts.length];
        if (a !== win) order.push(a);
      }
      let ran = 0;
      for (const a of order) {
        if (ran > 0 && over()) break;
        for (const [i, g] of crops.entries()) {
          tried.push(i ? `${a.name} (box ${i + 1})` : a.name);
          const text = await a.run(g, this.decoders);
          if (text) return done(text, a.name);
        }
        ran++;
        if (a !== win) this.next = (this.boxAttempts.indexOf(a) + 1) % this.boxAttempts.length;
      }
      if (over()) return done(null, null);
    }
    // No box, or time left: one frame-wide attempt per frame, in turn.
    const a = this.frameAttempts[this.nextFrame++ % this.frameAttempts.length];
    tried.push(a.name);
    const text = await a.run(frame, this.decoders);
    return done(text, text ? a.name : null);
  }
}
