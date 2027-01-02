/**
 * Synthetic frames of a wallet pass on a phone, as the Mentra Live glasses film it: a pinhole camera with a 62°
 * horizontal view at 1280x720, the phone about 2 ft away at some tilt, and the camera's own faults applied in
 * linear light in the order they happen:
 *
 *   screen (sRGB pass at full brightness, plus a glare spot on the glass)
 *   -> perspective onto the sensor (supersampled 2x2)
 *   -> motion blur, lens blur, and bloom (light from bright areas spreading into dark ones)
 *   -> auto exposure for the scene (a dark room pushes the gain up, so the white box clips)
 *   -> sensor noise -> sRGB -> the stream size (1280x720, 960x540 or 640x360) -> JPEG (stands in for H.264)
 *
 * Overexposure times blur is what washes a code out: when the white is pushed to 4-6x clipping, even the 20-30% of
 * light a blurred dark module catches from its white neighbours clips it to white too.
 *
 * Fake people only (the repo is public). Layout follows Apple Wallet as drawn in tools/phone-passes.html.
 */
import { createCanvas, loadImage, type SKRSContext2D } from "@napi-rs/canvas";
import qrcode from "qrcode-generator";

export type Person = { code: string; name: string; team?: string };
export type Scene = {
  person: Person;
  /** dark: the green hacker pass on Wallet's black; light: a light gray pass on Wallet's light background. */
  style: "dark" | "light";
  /** Stream size the phone receives. The camera always captures 1280x720 first. */
  res: [number, number];
  distanceMm: number;
  yaw: number;
  pitch: number;
  roll: number;
  /** Phone centre off the camera axis, mm (x right, y down). */
  offset: [number, number];
  /** Room brightness relative to the screen's white at full brightness (0.004 dim to 0.06 bright). */
  ambient: number;
  /** Auto exposure bias (1 = meter for the scene). */
  bias: number;
  /**
   * Exposure gain on the screen's white, set directly (1 = white just reaches clipping, 4 = four times over). The
   * glasses meter for the dark surroundings, so this is the main knob for how washed out the box is. When left
   * out, the frame is metered (centre-weighted) from `ambient` and `bias`.
   */
  exposure?: number;
  /** Lens blur sigma, px at 1280. */
  blur: number;
  /** Fraction of light that spreads wide (veiling glare / bloom), and how wide (px at 1280). */
  bloom: number;
  bloomSigma: number;
  /** Motion blur length, px at 1280, and its angle. */
  motion: number;
  motionAngle: number;
  /** A glare spot on the glass, in screen mm from the screen centre; peak relative to the screen's white. */
  glare: null | { u: number; v: number; rx: number; ry: number; peak: number };
  /** Sensor noise (linear, at white). */
  noise: number;
  jpeg: number;
  seed: number;
};

/** iPhone 15 size class: 393 x 852 pt screen, 6.13 pt per mm. */
const PHONE = { wPt: 393, hPt: 852, ptPerMm: 6.13, bezelMm: 4, radiusMm: 9 };
const QR_PT = 150;
export const HFOV_DEG = 62;
const CAPTURE: [number, number] = [1280, 720];

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const toLin = new Float32Array(256).map((_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});
function toSrgb8(l: number): number {
  if (l <= 0) return 0;
  if (l >= 1) return 255;
  const c = l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
  return Math.round(c * 255);
}

export type PassLayout = {
  /** Screen picture, sRGB RGBA, at `pxPerPt`. */
  rgba: Uint8ClampedArray;
  w: number;
  h: number;
  pxPerPt: number;
  /** In screen points: the white barcode box, the QR itself, the NAME/CODE values row. */
  box: { x: number; y: number; w: number; h: number };
  qr: { x: number; y: number; w: number; h: number };
  fields: { x: number; y: number; w: number; h: number };
};

const FONT = `"Helvetica Neue", Helvetica, Arial, sans-serif`;

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** QR modules for a code, EC level M, byte mode (as PassKit encodes iso-8859-1 text). */
export function qrModules(text: string, ec: "L" | "M" | "Q" | "H" = "M"): boolean[][] {
  const q = qrcode(0, ec);
  q.addData(text, "Byte");
  q.make();
  const n = q.getModuleCount();
  return Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => q.isDark(y, x)));
}

/** Draws the pass screen. Apple Wallet layout (see tools/phone-passes.html), sizes in points. */
export function renderPass(person: Person, style: "dark" | "light", pxPerPt: number): PassLayout {
  const w = Math.round(PHONE.wPt * pxPerPt);
  const h = Math.round(PHONE.hPt * pxPerPt);
  const c = createCanvas(w, h);
  const ctx = c.getContext("2d");
  ctx.scale(pxPerPt, pxPerPt);
  const dark = style === "dark";
  const ui = dark ? "#000000" : "#f2f2f7";
  const card = dark ? "rgb(21,128,61)" : "#e9e9ee";
  const text = dark ? "#ffffff" : "#1c1c1e";
  const label = dark ? "rgb(187,247,208)" : "#6e6e73";
  ctx.fillStyle = ui;
  ctx.fillRect(0, 0, PHONE.wPt, PHONE.hPt);

  const cx = 16;
  const cw = PHONE.wPt - 32;
  const top = 54 + 56;
  const padX = 14;
  let y = top + 12;
  // Card height: content plus the barcode box.
  const boxW = QR_PT + 18;
  const boxH = QR_PT + 18 + 5 + 13;
  const contentH = 12 + 15 + 14 + 9 + 2 + 33 + 12 + 9 + 2 + 18 + 26 + boxH + 16;
  ctx.fillStyle = card;
  roundRect(ctx, cx, top, cw, contentH, 12);
  ctx.fill();
  ctx.textBaseline = "top";
  ctx.fillStyle = text;
  ctx.font = `600 15px ${FONT}`;
  ctx.fillText("DataHacks 2027", cx + padX, y + 9);
  ctx.textAlign = "right";
  ctx.fillStyle = label;
  ctx.font = `600 9px ${FONT}`;
  ctx.fillText("DATE", cx + cw - padX, y);
  ctx.fillStyle = text;
  ctx.font = `15px ${FONT}`;
  ctx.fillText("Jan 16–17", cx + cw - padX, y + 11);
  ctx.textAlign = "left";
  y += 15 + 14 + 9;
  ctx.fillStyle = label;
  ctx.font = `600 9px ${FONT}`;
  ctx.fillText("ROLE", cx + padX, y);
  ctx.fillStyle = text;
  ctx.font = `300 30px ${FONT}`;
  ctx.fillText("HACKER", cx + padX, y + 11);
  y += 11 + 33 + 12;
  const cols: [string, string, CanvasTextAlign, number][] = [
    ["NAME", person.name, "left", cx + padX],
    ["TEAM", person.team ?? "—", "left", cx + padX + cw * 0.5],
    ["CODE", person.code, "right", cx + cw - padX],
  ];
  for (const [l, v, align, x] of cols) {
    ctx.textAlign = align;
    ctx.fillStyle = label;
    ctx.font = `600 9px ${FONT}`;
    ctx.fillText(l, x, y);
    ctx.fillStyle = text;
    ctx.font = `15px ${FONT}`;
    ctx.fillText(v, x, y + 11);
  }
  ctx.textAlign = "left";
  const fields = { x: cx + padX, y, w: cw - 2 * padX, h: 11 + 18 };
  y += 11 + 18 + 26;

  const bx = cx + (cw - boxW) / 2;
  ctx.fillStyle = "#ffffff";
  roundRect(ctx, bx, y, boxW, boxH, 6);
  ctx.fill();
  const mods = qrModules(person.code);
  const n = mods.length;
  const m = QR_PT / n;
  ctx.fillStyle = "#000000";
  for (let r = 0; r < n; r++) for (let q = 0; q < n; q++) if (mods[r][q]) ctx.fillRect(bx + 9 + q * m, y + 9 + r * m, m + 0.02, m + 0.02);
  ctx.font = `11px ${FONT}`;
  ctx.textAlign = "center";
  ctx.fillText(person.code, bx + boxW / 2, y + 9 + QR_PT + 5);
  const img = ctx.getImageData(0, 0, w, h);
  return {
    rgba: img.data as unknown as Uint8ClampedArray,
    w,
    h,
    pxPerPt,
    box: { x: bx, y, w: boxW, h: boxH },
    qr: { x: bx + 9, y: y + 9, w: QR_PT, h: QR_PT },
    fields,
  };
}

type Mat3 = number[];
const mul3 = (a: Mat3, b: Mat3): Mat3 => {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return o;
};
function inv3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}
const rad = (d: number) => (d * Math.PI) / 180;

/** Screen mm (origin at the screen centre, x right, y down) -> capture pixels. */
export function screenToImage(s: Pick<Scene, "distanceMm" | "yaw" | "pitch" | "roll" | "offset">): Mat3 {
  const [W, H] = CAPTURE;
  const f = W / 2 / Math.tan(rad(HFOV_DEG / 2));
  const cy = Math.cos(rad(s.yaw)), sy = Math.sin(rad(s.yaw));
  const cp = Math.cos(rad(s.pitch)), sp = Math.sin(rad(s.pitch));
  const cr = Math.cos(rad(s.roll)), sr = Math.sin(rad(s.roll));
  const Rx = [1, 0, 0, 0, cp, -sp, 0, sp, cp];
  const Ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const Rz = [cr, -sr, 0, sr, cr, 0, 0, 0, 1];
  const R = mul3(Rz, mul3(Ry, Rx));
  const K = [f, 0, W / 2, 0, f, H / 2, 0, 0, 1];
  const M = [R[0], R[1], s.offset[0], R[3], R[4], s.offset[1], R[6], R[7], s.distanceMm];
  return mul3(K, M);
}

/** Capture pixels per mm on the screen at this distance (straight on). */
export const pxPerMmAt = (distanceMm: number) => CAPTURE[0] / 2 / Math.tan(rad(HFOV_DEG / 2)) / distanceMm;

function gaussKernel(sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

/** Separable convolution of one float plane, edges clamped. */
function convolve(src: Float32Array, w: number, h: number, kx: Float32Array, ky: Float32Array): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const rx = kx.length >> 1;
  const ry = ky.length >> 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -rx; k <= rx; k++) s += kx[k + rx] * src[row + Math.min(w - 1, Math.max(0, x + k))];
      tmp[row + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -ry; k <= ry; k++) s += ky[k + ry] * tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x];
      out[y * w + x] = s;
    }
  }
  return out;
}

/** Motion blur along an angle: average of `len` shifted copies (bilinear). */
function motionBlur(src: Float32Array, w: number, h: number, len: number, angle: number): Float32Array {
  if (len < 0.75) return src;
  const steps = Math.max(2, Math.ceil(len * 2));
  const dx = Math.cos(rad(angle)), dy = Math.sin(rad(angle));
  const out = new Float32Array(w * h);
  for (let s = 0; s < steps; s++) {
    const t = (s / (steps - 1) - 0.5) * len;
    const ox = t * dx, oy = t * dy;
    for (let y = 0; y < h; y++) {
      const sy = Math.min(h - 1, Math.max(0, y + oy));
      const y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), fy = sy - y0;
      for (let x = 0; x < w; x++) {
        const sx = Math.min(w - 1, Math.max(0, x + ox));
        const x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), fx = sx - x0;
        const v = (src[y0 * w + x0] * (1 - fx) + src[y0 * w + x1] * fx) * (1 - fy) + (src[y1 * w + x0] * (1 - fx) + src[y1 * w + x1] * fx) * fy;
        out[y * w + x] += v / steps;
      }
    }
  }
  return out;
}

/** Area-average resize of an 8-bit RGBA picture (for downscaling only). */
function resizeArea(src: Uint8ClampedArray, sw: number, sh: number, dw: number, dh: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dw * dh * 4);
  const fx = sw / dw, fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = y * fy, y1 = y0 + fy;
    for (let x = 0; x < dw; x++) {
      const x0 = x * fx, x1 = x0 + fx;
      let r = 0, g = 0, b = 0, a = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) {
        const wy = Math.min(y1, yy + 1) - Math.max(y0, yy);
        for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
          const wx = Math.min(x1, xx + 1) - Math.max(x0, xx);
          const i = (yy * sw + xx) * 4;
          const wgt = wx * wy;
          r += src[i] * wgt; g += src[i + 1] * wgt; b += src[i + 2] * wgt; a += wgt;
        }
      }
      const o = (y * dw + x) * 4;
      out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = 255;
    }
  }
  return out;
}

export type Frame = {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  /** Where the QR's corners landed in this frame (stream pixels), and pixels per module across. */
  qrCorners: { x: number; y: number }[];
  pxPerModule: number;
  gain: number;
};

const passCache = new Map<string, PassLayout>();

/** Renders one frame of a scene. */
export async function renderFrame(s: Scene): Promise<Frame> {
  const rnd = mulberry32(s.seed);
  const gauss = () => {
    const u = Math.max(1e-9, rnd()), v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const [W, H] = CAPTURE;
  const SS = 2;
  const ppm = pxPerMmAt(s.distanceMm);
  // Pass resolution: about 2 screen pixels per supersample, so sampling it doesn't alias.
  const pxPerPt = Math.min(4, Math.max(0.75, (2 * SS * ppm) / PHONE.ptPerMm));
  const key = `${s.person.code}|${s.person.name}|${s.style}|${pxPerPt.toFixed(2)}`;
  let pass = passCache.get(key);
  if (!pass) {
    pass = renderPass(s.person, s.style, pxPerPt);
    if (passCache.size > 64) passCache.clear();
    passCache.set(key, pass);
  }
  const screenWmm = PHONE.wPt / PHONE.ptPerMm;
  const screenHmm = PHONE.hPt / PHONE.ptPerMm;
  const Hs = screenToImage(s);
  const Hi = inv3(Hs);
  const proj = (u: number, v: number) => {
    const z = Hs[6] * u + Hs[7] * v + Hs[8];
    return { x: (Hs[0] * u + Hs[1] * v + Hs[2]) / z, y: (Hs[3] * u + Hs[4] * v + Hs[5]) / z };
  };
  // The region the phone covers, plus room for blur and bloom.
  const bw = screenWmm / 2 + PHONE.bezelMm, bh = screenHmm / 2 + PHONE.bezelMm;
  const corners = [proj(-bw, -bh), proj(bw, -bh), proj(bw, bh), proj(-bw, bh)];
  const margin = Math.ceil(3 * Math.max(s.blur, s.bloomSigma) + s.motion + 4);
  const rx0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c.x))) - margin);
  const ry0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c.y))) - margin);
  const rx1 = Math.min(W, Math.ceil(Math.max(...corners.map(c => c.x))) + margin);
  const ry1 = Math.min(H, Math.ceil(Math.max(...corners.map(c => c.y))) + margin);
  const rw = Math.max(1, rx1 - rx0), rh = Math.max(1, ry1 - ry0);

  // Background: a dim room, brighter towards the top.
  const bgAt = (y: number) => s.ambient * (0.6 + 0.8 * (1 - y / H));
  const planes = [new Float32Array(rw * rh), new Float32Array(rw * rh), new Float32Array(rw * rh)];
  const P = pass.rgba;
  const pw = pass.w, ph = pass.h;
  const pxPerMmPass = pxPerPt * PHONE.ptPerMm;
  const g = s.glare;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      let r = 0, gg = 0, b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ix = rx0 + x + (sx + 0.5) / SS, iy = ry0 + y + (sy + 0.5) / SS;
          const z = Hi[6] * ix + Hi[7] * iy + Hi[8];
          const u = (Hi[0] * ix + Hi[1] * iy + Hi[2]) / z;
          const v = (Hi[3] * ix + Hi[4] * iy + Hi[5]) / z;
          if (Math.abs(u) < screenWmm / 2 && Math.abs(v) < screenHmm / 2) {
            const px = (u + screenWmm / 2) * pxPerMmPass - 0.5, py = (v + screenHmm / 2) * pxPerMmPass - 0.5;
            const x0 = Math.max(0, Math.min(pw - 2, Math.floor(px))), y0 = Math.max(0, Math.min(ph - 2, Math.floor(py)));
            const fx = Math.min(1, Math.max(0, px - x0)), fy = Math.min(1, Math.max(0, py - y0));
            const i00 = (y0 * pw + x0) * 4, i10 = i00 + 4, i01 = i00 + pw * 4, i11 = i01 + 4;
            const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
            let lr = toLin[P[i00]] * w00 + toLin[P[i10]] * w10 + toLin[P[i01]] * w01 + toLin[P[i11]] * w11;
            let lg = toLin[P[i00 + 1]] * w00 + toLin[P[i10 + 1]] * w10 + toLin[P[i01 + 1]] * w01 + toLin[P[i11 + 1]] * w11;
            let lb = toLin[P[i00 + 2]] * w00 + toLin[P[i10 + 2]] * w10 + toLin[P[i01 + 2]] * w01 + toLin[P[i11 + 2]] * w11;
            // The screen's black still reflects a little of the room.
            lr += s.ambient * 0.04; lg += s.ambient * 0.04; lb += s.ambient * 0.04;
            if (g) {
              const e = Math.exp(-0.5 * (((u - g.u) / g.rx) ** 2 + ((v - g.v) / g.ry) ** 2)) * g.peak;
              lr += e; lg += e * 0.97; lb += e * 0.92;
            }
            r += lr; gg += lg; b += lb;
          } else if (Math.abs(u) < bw && Math.abs(v) < bh) {
            const k = s.ambient * 0.15;
            r += k; gg += k; b += k;
          } else {
            const k = bgAt(iy);
            r += k * 1.05; gg += k; b += k * 0.9;
          }
        }
      }
      const o = y * rw + x;
      planes[0][o] = r / (SS * SS);
      planes[1][o] = gg / (SS * SS);
      planes[2][o] = b / (SS * SS);
    }
  }

  // Optics: motion, lens blur, bloom.
  const kb = gaussKernel(Math.max(0.3, s.blur));
  const kw = gaussKernel(Math.max(0.5, s.bloomSigma));
  for (let c = 0; c < 3; c++) {
    let p = motionBlur(planes[c], rw, rh, s.motion, s.motionAngle);
    p = convolve(p, rw, rh, kb, kb);
    if (s.bloom > 0) {
      const wide = convolve(p, rw, rh, kw, kw);
      for (let i = 0; i < p.length; i++) p[i] = (1 - s.bloom) * p[i] + s.bloom * wide[i];
    }
    planes[c] = p;
  }

  // Auto exposure: centre-weighted mean luminance (half the whole frame, half the middle third) metered to 18%.
  let sumAll = 0, sumMid = 0, nMid = 0;
  for (let y = 0; y < H; y++) {
    const inY = y >= ry0 && y < ry1;
    for (let x = 0; x < W; x++) {
      let l: number;
      if (inY && x >= rx0 && x < rx1) {
        const o = (y - ry0) * rw + (x - rx0);
        l = 0.2126 * planes[0][o] + 0.7152 * planes[1][o] + 0.0722 * planes[2][o];
      } else l = bgAt(y);
      sumAll += l;
      if (x >= W / 3 && x < (2 * W) / 3 && y >= H / 3 && y < (2 * H) / 3) {
        sumMid += l;
        nMid++;
      }
    }
  }
  const meter = 0.5 * (sumAll / (W * H)) + 0.5 * (sumMid / nMid);
  const gain = s.exposure ?? Math.min(12, Math.max(0.8, (0.18 / meter) * s.bias));

  // Sensor: gain, clip, noise, sRGB.
  const cap = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const inRoi = y >= ry0 && y < ry1 && x >= rx0 && x < rx1;
      const ro = inRoi ? (y - ry0) * rw + (x - rx0) : -1;
      for (let c = 0; c < 3; c++) {
        let l = (inRoi ? planes[c][ro] : bgAt(y) * (c === 0 ? 1.05 : c === 2 ? 0.9 : 1)) * gain;
        l = Math.min(1, l);
        l += gauss() * s.noise * Math.sqrt(l + 0.004);
        cap[o + c] = toSrgb8(l);
      }
      cap[o + 3] = 255;
    }
  }

  const [sw, sh] = s.res;
  const scaled = sw === W && sh === H ? cap : resizeArea(cap, W, H, sw, sh);
  // JPEG round trip for the video encoder's blocking and softening.
  const canvas = createCanvas(sw, sh);
  const ctx = canvas.getContext("2d");
  const id = ctx.createImageData(sw, sh);
  id.data.set(scaled);
  ctx.putImageData(id, 0, 0);
  const jpg = await canvas.encode("jpeg", s.jpeg);
  const img = await loadImage(jpg);
  ctx.drawImage(img, 0, 0);
  const rgba = ctx.getImageData(0, 0, sw, sh).data as unknown as Uint8ClampedArray;

  const k = sw / W;
  const ptmm = PHONE.ptPerMm;
  const q = pass.qr;
  const toScreenMm = (xPt: number, yPt: number) => [xPt / ptmm - screenWmm / 2, yPt / ptmm - screenHmm / 2] as const;
  const qc = [toScreenMm(q.x, q.y), toScreenMm(q.x + q.w, q.y), toScreenMm(q.x + q.w, q.y + q.h), toScreenMm(q.x, q.y + q.h)].map(([u, v]) => {
    const p = proj(u, v);
    return { x: p.x * k, y: p.y * k };
  });
  const n = qrModules(s.person.code).length;
  return { rgba, width: sw, height: sh, qrCorners: qc, pxPerModule: Math.hypot(qc[1].x - qc[0].x, qc[1].y - qc[0].y) / n, gain };
}
