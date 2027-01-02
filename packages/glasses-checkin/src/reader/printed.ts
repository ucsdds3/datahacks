/**
 * The OCR fallback: when no barcode has read for a while with a pass in view, read the code and name printed on
 * the pass instead. Wallets print the code under the QR (barcodeAltText) and both on the card, in the NAME and CODE
 * fields above the barcode box. A printed read is only a candidate: the phone sends code and name together, and the
 * server checks in only if both belong to the same person on the roster (supabase/functions/glasses-checkin,
 * nameMatches). A misread code then can't check in someone else, because their name won't match what's printed.
 *
 * DOM-free. The OCR engine (Tesseract.js on the phone and in the benchmark) is passed in.
 */
import { applyLut, gray, homography, percentile, project, warp, type Gray, type Quad } from "./image";
import type { Box } from "./locate";

/** A word the OCR engine found, with its box in the picture it was given. */
export type Word = { text: string; x0: number; y0: number; x1: number; y1: number; conf: number };
export type Line = { words: Word[] };
/** "fields": the NAME / CODE rows (any letters). "code": the line under the QR (code alphabet only). */
export type Ocr = (img: Gray, mode: "fields" | "code") => Promise<Line[]>;

export type Printed = { code: string; name: string };

/** DH27-H012 and the mentor and judge forms, as printed. */
export const PRINTED_CODE = /^DH27-[HMJ]\d{3}$/;

/** Fixes the usual OCR mix-ups in a code-shaped word (O for 0 in the digits and so on), or null if it isn't one. */
export function readCode(raw: string): string | null {
  const t = raw.toUpperCase().replace(/[\s.,:;'"`]/g, "").replace(/[‐-―−]/g, "-");
  const m = /^D[H][2Z][7T]-?([HMJ])([0-9OQDILISZB]{3})$/.exec(t);
  if (!m) return null;
  const digits = m[2].replace(/[OQD]/g, "0").replace(/[IL|]/g, "1").replace(/S/g, "5").replace(/Z/g, "2").replace(/B/g, "8");
  const code = `DH27-${m[1]}${digits}`;
  return PRINTED_CODE.test(code) ? code : null;
}

const near = (a: string, b: string) => {
  // Label words: exact, or one letter off ("NAMF").
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
};
const isLabel = (w: Word, label: string) => near(w.text.toUpperCase().replace(/[^A-Z]/g, ""), label);

/**
 * The name and code from the NAME / TEAM / CODE rows: the label line, then the values on the line under it, split
 * into columns at the labels (NAME's column ends where TEAM's or CODE's begins).
 */
export function parseFields(lines: Line[], width = Infinity): { name: string | null; code: string | null } {
  const labelAt = lines.findIndex(l => l.words.some(w => isLabel(w, "NAME")));
  let code: string | null = null;
  for (const l of lines) for (const w of l.words) code ??= readCode(w.text);
  if (labelAt < 0) return { name: nameBeforeCode(lines, width), code };
  const labels = lines[labelAt].words;
  const nameLabel = labels.find(w => isLabel(w, "NAME"))!;
  const nextLabel = labels.filter(w => w.x0 > nameLabel.x1 && (isLabel(w, "TEAM") || isLabel(w, "CODE"))).sort((a, b) => a.x0 - b.x0)[0];
  const below = lines
    .slice(labelAt + 1)
    .filter(l => l.words.length && Math.min(...l.words.map(w => w.y0)) >= nameLabel.y0)
    .sort((a, b) => Math.min(...a.words.map(w => w.y0)) - Math.min(...b.words.map(w => w.y0)))[0];
  if (!below) return { name: null, code };
  const height = Math.max(4, nameLabel.y1 - nameLabel.y0);
  const end = nextLabel ? nextLabel.x0 - height * 0.5 : Infinity;
  const words = below.words
    .filter(w => w.x0 >= nameLabel.x0 - height * 2 && w.x1 <= end + height && !readCode(w.text))
    .sort((a, b) => a.x0 - b.x0)
    .map(w => w.text.replace(/[^\p{L}\p{M}'’.-]/gu, ""))
    .filter(Boolean);
  const name = words.join(" ").trim();
  return { name: name.replace(/[^\p{L}]/gu, "").length >= 2 ? name : null, code };
}

/**
 * No NAME label read (labels are small): the words on the code's line in the left half of the card (the TEAM
 * column starts just past the middle in Apple's layout; `width` is the region's), without dashes. A team name that
 * creeps in only makes the server's name check fail, never pass.
 */
function nameBeforeCode(lines: Line[], width: number): string | null {
  const all = lines.flatMap(l => l.words);
  if (!all.length) return null;
  const line = lines.find(l => l.words.some(w => readCode(w.text)));
  if (!line) return null;
  const mid = Number.isFinite(width) ? width * 0.52 : Math.max(...all.map(w => w.x1)) * 0.52;
  const words = line.words
    .filter(w => w.x1 <= mid && !readCode(w.text))
    .sort((a, b) => a.x0 - b.x0)
    .map(w => w.text.replace(/[^\p{L}\p{M}'’.-]/gu, ""))
    .filter(t => t.replace(/[^\p{L}]/gu, "").length > 0);
  const name = words.join(" ").trim();
  return name.replace(/[^\p{L}]/gu, "").length >= 2 ? name : null;
}

/** The first code-shaped word in the line under the QR. */
export function parseCodeLine(lines: Line[]): string | null {
  for (const l of lines) {
    const joined = l.words.map(w => w.text).join("");
    const c = readCode(joined);
    if (c) return c;
    for (const w of l.words) {
      const one = readCode(w.text);
      if (one) return one;
    }
  }
  return null;
}

/**
 * Where the printed text sits relative to the barcode box, in box units (0..1 across and down the box; Apple
 * Wallet's layout, tools/phone-passes.html): the NAME / CODE rows end about 0.12 box heights above the box and
 * span the card, about 2 box widths; the code under the QR is the box's bottom strip.
 */
export const FIELDS_REGION = { u0: -0.55, u1: 1.55, v0: -0.42, v1: -0.08 };
export const CODE_REGION = { u0: 0.12, u1: 0.88, v0: 0.885, v1: 0.975 };

/** Cuts a region given in box units out of the frame, upright and enlarged so its text is about `textPx` tall. */
export function regionOf(frame: Gray, box: Box, r: { u0: number; u1: number; v0: number; v1: number }, textPx: number, textShare: number): Gray {
  const h = homography([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], box.quad);
  const q = [project(h, r.u0, r.v0), project(h, r.u1, r.v0), project(h, r.u1, r.v1), project(h, r.u0, r.v1)] as Quad;
  const w = (Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y) + Math.hypot(q[2].x - q[3].x, q[2].y - q[3].y)) / 2;
  const hh = (Math.hypot(q[3].x - q[0].x, q[3].y - q[0].y) + Math.hypot(q[2].x - q[1].x, q[2].y - q[1].y)) / 2;
  // textShare: how much of the region's height one line of text takes.
  const k = Math.min(8, Math.max(1, textPx / Math.max(1, hh * textShare)));
  return warp(frame, q, Math.max(8, Math.round(w * k)), Math.max(8, Math.round(hh * k)), 0);
}

/**
 * Text for Tesseract: contrast stretched (1st to 99th percentile) and dark on light, the way it reads best. The
 * card's white-on-colour fields get inverted; the washed-out grey code under the QR gets its contrast back.
 */
export function forOcr(g: Gray): Gray {
  const lo = percentile(g, 0.01);
  const hi = Math.max(lo + 16, percentile(g, 0.99));
  const mid = percentile(g, 0.5);
  const invert = mid < (lo + hi) / 2;
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    const t = Math.max(0, Math.min(255, Math.round(((v - lo) * 255) / (hi - lo))));
    lut[v] = invert ? 255 - t : t;
  }
  const out = applyLut(g, lut);
  // A white margin around the text: Tesseract finds lines better with one.
  const pad = 12;
  const w = out.width + 2 * pad;
  const padded = gray(w, out.height + 2 * pad, new Uint8Array(w * (out.height + 2 * pad)).fill(255));
  for (let y = 0; y < out.height; y++) padded.data.set(out.data.subarray(y * out.width, (y + 1) * out.width), (y + pad) * w + pad);
  return padded;
}

/** Reads the printed code and name around a box. Both code reads (card and under the QR) must agree when both exist. */
export async function readPrinted(frame: Gray, box: Box, ocr: Ocr): Promise<Printed | null> {
  const region = forOcr(regionOf(frame, box, FIELDS_REGION, 28, 0.3));
  const fields = parseFields(await ocr(region, "fields"), region.width);
  if (!fields.name) return null;
  const under = parseCodeLine(await ocr(forOcr(regionOf(frame, box, CODE_REGION, 32, 0.45)), "code"));
  if (fields.code && under && fields.code !== under) return null;
  const code = fields.code ?? under;
  return code ? { code, name: fields.name } : null;
}

/**
 * Two frames agreeing on a printed read: the same code, and names within one letter in 8 of each other (OCR rarely
 * reads a name the same way twice to the letter). The later name is sent; the server checks it against the roster
 * either way.
 */
export class PrintedAgreement {
  private reads: { p: Printed; frame: number; at: number }[] = [];
  constructor(private readonly windowMs = 3_000) {}

  see(p: Printed, frame: number, now: number): Printed | null {
    this.reads = this.reads.filter(r => now - r.at <= this.windowMs);
    const key = letters(p.name);
    const match = this.reads.find(r => r.frame !== frame && r.p.code === p.code && closeNames(letters(r.p.name), key));
    if (match) {
      this.reads = [];
      return p;
    }
    this.reads.push({ p, frame, at: now });
    return null;
  }
}

const letters = (name: string) => name.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z]/g, "");
function closeNames(a: string, b: string): boolean {
  if (a.length < 3 || b.length < 3) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length] <= Math.floor(Math.max(a.length, b.length) / 8);
}

/** Name in a form that compares well: letters only (accents dropped), upper case, single spaces. */
export function printedKey(p: Printed): string {
  return `${p.code}|${p.name.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z]+/g, " ").trim()}`;
}

/**
 * When to run OCR: once a pass (a box) has been in view for `afterMs` without a barcode read, about once every
 * `everyMs`, one at a time. A box out of view for a second starts the wait again; so does a barcode read.
 */
export class PrintedTimer {
  private since = -1;
  private lastBox = -Infinity;
  private lastRun = -Infinity;
  private running = false;

  constructor(
    private readonly afterMs = 3_000,
    private readonly everyMs = 700,
  ) {}

  /** Called every frame. Returns true when OCR should run on this frame (the caller then calls `done` after). */
  frame(now: number, boxSeen: boolean): boolean {
    if (boxSeen) {
      if (this.since < 0 || now - this.lastBox > 1_000) this.since = now;
      this.lastBox = now;
    } else if (now - this.lastBox > 1_000) this.since = -1;
    if (!boxSeen || this.running || this.since < 0) return false;
    if (now - this.since < this.afterMs || now - this.lastRun < this.everyMs) return false;
    this.running = true;
    this.lastRun = now;
    return true;
  }

  done() {
    this.running = false;
  }

  /** A barcode read: the next pass waits the full time again. */
  reset() {
    this.since = -1;
    this.lastBox = -Infinity;
  }
}
