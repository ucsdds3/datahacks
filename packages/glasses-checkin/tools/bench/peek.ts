// Renders a few frames to PNG to eyeball the simulation: bun tools/bench/peek.ts <outdir>
import { createCanvas } from "@napi-rs/canvas";
import { renderFrame, type Scene } from "./render";
const out = process.argv[2] ?? ".";
const base: Scene = {
  person: { code: "DH27-H042", name: "Avery Testwell" }, style: "dark", res: [1280, 720], distanceMm: 610,
  yaw: 10, pitch: -15, roll: 5, offset: [10, 20], ambient: 0.01, bias: 1, blur: 0.8, bloom: 0.08, bloomSigma: 3,
  motion: 0, motionAngle: 0, glare: null, noise: 0.01, jpeg: 75, seed: 1,
};
const variants: [string, Partial<Scene>][] = [
  ["base", {}],
  ["bright-room", { ambient: 0.05 }],
  ["dim-blur", { ambient: 0.004, blur: 1.2 }],
  ["glare", { glare: { u: 3, v: 10, rx: 6, ry: 4, peak: 2 } }],
  ["light", { style: "light" }],
  ["540", { res: [960, 540] }],
  ["close", { distanceMm: 250 }],
];
for (const [name, v] of variants) {
  const t = performance.now();
  const f = await renderFrame({ ...base, ...v });
  const c = createCanvas(f.width, f.height);
  const ctx = c.getContext("2d");
  const id = ctx.createImageData(f.width, f.height);
  id.data.set(f.rgba);
  ctx.putImageData(id, 0, 0);
  await Bun.write(`${out}/${name}.png`, await c.encode("png"));
  console.log(name, Math.round(performance.now() - t), "ms", "px/module", f.pxPerModule.toFixed(2), f.qrCorners.map(p => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(" "));
}
