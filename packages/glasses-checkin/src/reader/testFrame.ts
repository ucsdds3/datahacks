/**
 * A simple synthetic frame for the tests: a dark scene, a green card, and the white barcode box with a real QR code
 * in it, small (about `module` px per module) and washed out (dark modules lifted to `dark`), then blurred.
 * tools/bench/render.ts has the full camera model; this is quick and needs no canvas.
 */
import qrcode from "qrcode-generator";
import { gray, type Gray } from "./image";

export function testFrame(o: { text: string; w?: number; h?: number; module?: number; dark?: number; cx?: number; cy?: number; box?: boolean }): Gray {
  const { text, w = 960, h = 540, module = 2.6, dark = 30, box = true } = o;
  const q = qrcode(0, "M");
  q.addData(text, "Byte");
  q.make();
  const n = q.getModuleCount();
  const cx = o.cx ?? w / 2;
  const cy = o.cy ?? h / 2;
  const qr = n * module;
  const pad = 1.3 * module;
  const g = gray(w, h, new Uint8Array(w * h).fill(18));
  // Card around the box, then the box, then the modules (supersampled 4x4 for soft edges).
  const card = { x0: cx - qr * 1.2, x1: cx + qr * 1.2, y0: cy - qr * 1.4, y1: cy + qr * 0.9 };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let sy = 0; sy < 4; sy++)
        for (let sx = 0; sx < 4; sx++) {
          const px = x + (sx + 0.5) / 4;
          const py = y + (sy + 0.5) / 4;
          let v = 18;
          if (px > card.x0 && px < card.x1 && py > card.y0 && py < card.y1) v = 120;
          const bx = px - (cx - qr / 2);
          const by = py - (cy - qr / 2);
          if (box && bx > -pad && bx < qr + pad && by > -pad && by < qr + pad * 2.5) v = 255;
          if (bx >= 0 && by >= 0 && bx < qr && by < qr && q.isDark(Math.floor(by / module), Math.floor(bx / module))) v = dark;
          if (!box && bx >= -pad && by >= -pad && bx < qr + pad && by < qr + pad && v === 120) v = 120;
          acc += v;
        }
      g.data[y * w + x] = acc / 16;
    }
  }
  return g;
}
