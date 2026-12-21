// The views the QR reader takes of each frame. Run: bun test (in this folder).
import { expect, test } from "bun:test";
import { enhance, views, unwash } from "./reader";

test("a 1280×720 frame gives a 2× zoom on the center, the middle half, and the whole frame scaled down", () => {
  const [zoom, sharp, zoomWashed, middle, middleWashed, whole] = views(1280, 720);
  expect(zoom).toEqual({ name: "zoom", sx: 448, sy: 252, sw: 384, sh: 216, dw: 768, dh: 432 });
  expect(sharp).toEqual({ ...zoom, name: "zoom sharpened", sharpen: true });
  expect(zoomWashed).toEqual({ ...zoom, name: "zoom washed", washed: true });
  expect(middle).toEqual({ name: "middle", sx: 320, sy: 180, sw: 640, sh: 360, dw: 640, dh: 360 });
  expect(middleWashed).toEqual({ ...middle, name: "middle washed", washed: true });
  expect(whole).toEqual({ name: "whole", sx: 0, sy: 0, sw: 1280, sh: 720, dw: 800, dh: 450 });
});

test("a 1080p frame zooms only up to 800 wide, and reads the middle at full detail", () => {
  const [zoom, , , middle, , whole] = views(1920, 1080);
  expect(zoom).toMatchObject({ sw: 576, sh: 324, dw: 800, dh: 450 });
  expect(middle).toMatchObject({ sw: 960, sh: 540, dw: 960, dh: 540 });
  expect(whole).toMatchObject({ dw: 800, dh: 450 });
});

test("enhance turns a soft, low-contrast edge into a full-range, sharper one", () => {
  // One row: dark grey to light grey over a 3-pixel blur, like a compressed QR edge.
  const row = [100, 100, 100, 110, 125, 140, 150, 150, 150];
  const w = row.length, h = 3;
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) row.forEach((v, x) => px.set([v, v, v, 255], (y * w + x) * 4));
  const out = enhance(px, w, h);
  const mid = (x: number) => out[(w + x) * 4];
  expect(mid(1)).toBeLessThan(20); // dark side goes near black
  expect(mid(7)).toBeGreaterThan(235); // light side goes near white
  expect(mid(5) - mid(3)).toBeGreaterThan((140 - 110) * 2); // the edge gets steeper
  expect(out[3]).toBe(255);
});

test("every view stays inside the frame and reads fewer pixels than the full frame", () => {
  for (const [w, h] of [[1920, 1080], [1280, 720], [960, 540], [640, 480]]) {
    for (const v of views(w, h)) {
      expect(v.sx).toBeGreaterThanOrEqual(0);
      expect(v.sy).toBeGreaterThanOrEqual(0);
      expect(v.sx + v.sw).toBeLessThanOrEqual(w);
      expect(v.sy + v.sh).toBeLessThanOrEqual(h);
      expect(v.dw * v.dh).toBeLessThanOrEqual(w * h);
    }
  }
});

test("unwash pulls an overexposed screen's light-gray squares apart from its white", () => {
  const px = new Uint8ClampedArray([215, 215, 215, 255, 255, 255, 255, 255, 40, 40, 40, 255]);
  const out = unwash(px);
  // 215 vs 255 (40 apart, a flat block to jsQR) becomes about 108 vs 255.
  expect(out[0]).toBeLessThan(115);
  expect(out[4]).toBe(255);
  expect(out[8]).toBe(0);
  expect(out[3]).toBe(255);
});
