/**
 * Which attempts read which frames (for choosing BOX_ATTEMPTS): every attempt on every frame, one at a time.
 * bun tools/bench/explore.ts [scenes per resolution] [frames per scene]
 */
import { toGray } from "../../src/reader/image";
import { findBoxes } from "../../src/reader/locate";
import { BOX_ATTEMPTS, FRAME_ATTEMPTS, rectify, type Attempt } from "../../src/reader/pipeline";
import { benchDecoders } from "./decoders";
import { oldReader } from "./old-reader";
import { renderFrame } from "./render";
import { fakeRoster, nextFrame, RESOLUTIONS, sampleScene } from "./scenes";

const nScenes = Number(process.argv[2] ?? 30);
const nFrames = Number(process.argv[3] ?? 2);
const extra: Attempt[] = (globalThis as { EXTRA_ATTEMPTS?: Attempt[] }).EXTRA_ATTEMPTS ?? [];
const dec = await benchDecoders();
const roster = fakeRoster(400);
type Row = { res: string; scene: number; frame: number; truth: string; ppm: number; gain: number; style: string; glare: boolean; located: boolean; hits: Record<string, number>; old: boolean };
const rows: Row[] = [];
const attempts = [...BOX_ATTEMPTS, ...extra];
for (const res of RESOLUTIONS) {
  for (let i = 0; i < nScenes; i++) {
    const person = roster[(i * 37) % roster.length];
    const scene = sampleScene(1000 + i, res, person);
    const old = oldReader(dec.zxingRgba);
    for (let k = 0; k < nFrames; k++) {
      const f = await renderFrame(k ? nextFrame(scene, k) : scene);
      const g = toGray(f.rgba, f.width, f.height);
      const boxes = findBoxes(g, 2);
      const qc = f.qrCorners.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), { x: 0, y: 0 });
      const located = boxes.some(b => {
        const xs = b.quad.map(p => p.x), ys = b.quad.map(p => p.y);
        return qc.x > Math.min(...xs) && qc.x < Math.max(...xs) && qc.y > Math.min(...ys) && qc.y < Math.max(...ys);
      });
      const hits: Record<string, number> = {};
      const crops = boxes.map(b => rectify(g, b));
      for (const a of attempts) {
        const t = performance.now();
        let ok = false;
        for (const c of crops) if ((await a.run(c, dec)) === person.code) { ok = true; break; }
        hits[a.name] = ok ? performance.now() - t : -(performance.now() - t);
      }
      for (const a of FRAME_ATTEMPTS) {
        const t = performance.now();
        const ok = (await a.run(g, dec)) === person.code;
        hits["F:" + a.name] = ok ? performance.now() - t : -(performance.now() - t);
      }
      // The old reader's whole six-step cycle on this frame (any step reading counts).
      let oldOk = false;
      for (let s = 0; s < 6; s++) if ((await old.read({ data: f.rgba, width: f.width, height: f.height })) === person.code) oldOk = true;
      rows.push({ res: res.join("x"), scene: i, frame: k, truth: person.code, ppm: f.pxPerModule, gain: f.gain, style: scene.style, glare: !!scene.glare, located, hits, old: oldOk });
    }
  }
}
await Bun.write(`${import.meta.dir}/../../.bench-explore.json`, JSON.stringify(rows));
const names = Object.keys(rows[0].hits);
for (const res of RESOLUTIONS.map(r => r.join("x"))) {
  const rs = rows.filter(r => r.res === res);
  console.log(`\n${res}: ${rs.length} frames, box found ${rs.filter(r => r.located).length}, old cycle ${rs.filter(r => r.old).length}`);
  for (const n of names) {
    const ok = rs.filter(r => r.hits[n] > 0).length;
    const ms = rs.map(r => Math.abs(r.hits[n])).sort((a, b) => a - b)[rs.length >> 1];
    console.log(`  ${n.padEnd(22)} ${String(ok).padStart(4)}   median ${ms.toFixed(1)} ms`);
  }
  const any = rs.filter(r => names.some(n => r.hits[n] > 0)).length;
  console.log(`  ${"any".padEnd(22)} ${String(any).padStart(4)}`);
}
