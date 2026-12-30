// The frame reader with the real decoders (zxing-wasm, jsQR). Run: bun test (in packages/glasses-checkin).
import { beforeAll, expect, test } from "bun:test";
import { benchDecoders } from "../../tools/bench/decoders";
import { Pipeline, type Decoders } from "./pipeline";
import { testFrame } from "./testFrame";

let dec: Decoders;
beforeAll(async () => {
  dec = await benchDecoders();
});

test("reads a small code in a 960x540 frame through its box", async () => {
  const p = new Pipeline(dec, { budgetMs: 1_000 });
  const r = await p.read(testFrame({ text: "DH27-H012", module: 2.4 }));
  expect(r.text).toBe("DH27-H012");
  expect(r.boxes.length).toBeGreaterThan(0);
});

test("reads a washed-out code (dark modules lifted to 215 of 255) the whole frame misses", async () => {
  const g = testFrame({ text: "DH27-J007", module: 2.4, dark: 215 });
  expect(await dec.zxing(g, { whole: true })).toBeNull();
  const r = await new Pipeline(dec, { budgetMs: 1_000 }).read(g);
  expect(r.text).toBe("DH27-J007");
});

test("stops starting attempts once the frame's time is up, and carries on next frame", async () => {
  let t = 0;
  const slow: Decoders = { zxing: async () => { t += 50; return null; } };
  const p = new Pipeline(slow, { budgetMs: 60, now: () => t });
  const g = testFrame({ text: "DH27-H001" });
  const first = await p.read(g);
  expect(first.text).toBeNull();
  expect(first.tried.length).toBeLessThan(4);
  const second = await p.read(g);
  // The next frame starts where the last one stopped.
  expect(second.tried[0]).not.toBe(first.tried[0]);
});

test("no box: reads the whole frame and its middle in turn", async () => {
  const p = new Pipeline({ zxing: async () => null }, { budgetMs: 1_000 });
  const g = testFrame({ text: "DH27-H001", box: false, dark: 30 });
  const names = [(await p.read(g)).tried.at(-1), (await p.read(g)).tried.at(-1)];
  expect(names).toEqual(["whole", "middle 2x gamma 5"]);
});
