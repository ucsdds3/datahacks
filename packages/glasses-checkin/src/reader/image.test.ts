// Picture helpers. Run: bun test (in packages/glasses-checkin).
import { expect, test } from "bun:test";
import { gamma, gray, homography, percentile, project, sauvola, stretch, thickenDark, toGray, toRgba, warp, type Quad } from "./image";

test("a homography maps the four corners where they should go", () => {
  const from: Quad = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const to: Quad = [{ x: 3, y: 2 }, { x: 20, y: 4 }, { x: 18, y: 25 }, { x: 1, y: 19 }];
  const h = homography(from, to);
  from.forEach((p, i) => {
    const q = project(h, p.x, p.y);
    expect(q.x).toBeCloseTo(to[i].x, 6);
    expect(q.y).toBeCloseTo(to[i].y, 6);
  });
});

test("warping a picture onto itself keeps it, and enlarging keeps its layout", () => {
  const g = gray(20, 10);
  for (let y = 0; y < 10; y++) for (let x = 0; x < 20; x++) g.data[y * 20 + x] = x < 10 ? 20 : 230;
  const same = warp(g, [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }], 20, 10);
  expect(Array.from(same.data)).toEqual(Array.from(g.data));
  const big = warp(g, [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }], 80, 40);
  expect(big.data[20 * 80 + 10]).toBeLessThan(40);
  expect(big.data[20 * 80 + 70]).toBeGreaterThan(210);
});

test("stretch and gamma pull an overexposed code's light gray away from white", () => {
  const g = gray(100, 1);
  for (let i = 0; i < 100; i++) g.data[i] = i < 40 ? 225 : 255; // dark modules lifted to 225
  const s = stretch(g);
  expect(s.data[0]).toBe(0);
  expect(s.data[99]).toBe(255);
  expect(gamma(g, 3).data[0]).toBeLessThan(180);
  expect(percentile(g, 0.5)).toBe(255);
});

test("Sauvola follows light falling off across the picture", () => {
  // Stripes of dark and light, the whole thing brighter on the right (glare at one side).
  const g = gray(120, 8);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 120; x++) g.data[y * 120 + x] = (x >> 3) % 2 ? 60 + x : 20 + x;
  const b = sauvola(g, 25, 0.1);
  for (const x of [4, 12, 60, 68, 108, 116]) expect(b.data[4 * 120 + x]).toBe((x >> 3) % 2 ? 255 : 0);
});

test("thickenDark grows dark areas, and gray converts both ways", () => {
  const g = gray(5, 5, new Uint8Array(25).fill(255));
  g.data[12] = 0;
  const t = thickenDark(g, 1);
  expect(t.data[6]).toBe(0);
  expect(t.data[0]).toBe(255);
  const rgba = toRgba(g);
  expect(Array.from(toGray(rgba, 5, 5).data)).toEqual(Array.from(g.data));
});
