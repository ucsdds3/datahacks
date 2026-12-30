// Finding the barcode box. Run: bun test (in packages/glasses-checkin).
import { expect, test } from "bun:test";
import { gray } from "./image";
import { findBoxes } from "./locate";
import { testFrame } from "./testFrame";

const centre = (q: { x: number; y: number }[]) => ({ x: q.reduce((s, p) => s + p.x, 0) / 4, y: q.reduce((s, p) => s + p.y, 0) / 4 });

test("finds the white box of a small, washed-out code off to the side", () => {
  const g = testFrame({ text: "DH27-H012", w: 1280, h: 720, cx: 800, cy: 300, dark: 200 });
  const [best] = findBoxes(g);
  expect(best).toBeDefined();
  const c = centre(best.quad);
  expect(Math.abs(c.x - 800)).toBeLessThan(15);
  expect(Math.abs(c.y - 305)).toBeLessThan(20);
  expect(best.kind).toBe("box");
});

test("ignores a plain white patch with nothing inside (a lamp, a white card)", () => {
  const g = gray(640, 360, new Uint8Array(640 * 360).fill(20));
  for (let y = 100; y < 160; y++) for (let x = 300; x < 360; x++) g.data[y * 640 + x] = 255;
  expect(findBoxes(g)).toEqual([]);
});

test("a dark frame has no boxes", () => {
  expect(findBoxes(gray(640, 360, new Uint8Array(640 * 360).fill(40)))).toEqual([]);
});

test("on a light pass (box and card the same white), finds the code by its dark texture", () => {
  // A dark scene, a white phone screen, and a small code on it with no box of its own.
  const g = testFrame({ text: "DH27-M020", w: 1280, h: 720, cx: 640, cy: 330, module: 2.6, dark: 60 });
  const half = (21 * 2.6) / 2 + 1;
  for (let y = 180; y < 540; y++) for (let x = 560; x < 720; x++) {
    if (Math.abs(x - 640) > half || Math.abs(y - 330) > half) g.data[y * 1280 + x] = 255;
  }
  const [best] = findBoxes(g);
  expect(best?.kind).toBe("dense");
  const c = centre(best.quad);
  expect(Math.abs(c.x - 640)).toBeLessThan(20);
  expect(Math.abs(c.y - 330)).toBeLessThan(20);
});
