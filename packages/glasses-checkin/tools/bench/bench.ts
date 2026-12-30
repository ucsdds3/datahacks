/**
 * Old reader vs the new pipeline on synthetic wallet-pass clips (see render.ts for the camera model).
 *
 *   bun tools/bench/bench.ts [scenes per size = 40] [frames per clip = 12] [dark|light: only that pass style]
 *
 * Each scene is a short clip (the same pass and conditions, new noise, compression and a little head movement each
 * frame). The old reader takes its turns frame by frame and reports its first read. The new pipeline reads every
 * frame and reports a code once two frames agree. Fake codes and names only.
 */
import { toGray } from "../../src/reader/image";
import { Agreement } from "../../src/reader/agree";
import { Pipeline } from "../../src/reader/pipeline";
import { benchDecoders } from "./decoders";
import { oldReader } from "./old-reader";
import { renderFrame } from "./render";
import { fakeRoster, nextFrame, RESOLUTIONS, sampleScene } from "./scenes";

const nScenes = Number(process.argv[2] ?? 40);
const nFrames = Number(process.argv[3] ?? 12);
const onlyStyle = process.argv[4] === "dark" || process.argv[4] === "light" ? process.argv[4] : undefined;
const FRAME_MS = 125; // the phone's read loop runs about 8 times a second
const dec = await benchDecoders();
const roster = fakeRoster(400);

type Side = { ok: number; wrong: number; frameHits: number; frames: number; toRead: number[]; ms: number[] };
const side = (): Side => ({ ok: 0, wrong: 0, frameHits: 0, frames: 0, toRead: [], ms: [] });
const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : NaN);
const p90 = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.9)] : NaN);

const table: string[] = [];
const byGroup: Record<string, { old: Side; neu: Side; n: number }> = {};
for (const res of RESOLUTIONS) {
  const key = res.join("x");
  const old = side();
  const neu = side();
  for (let i = 0; i < nScenes; i++) {
    const person = roster[(i * 37) % roster.length];
    const scene = sampleScene(5000 + i, res, person, { style: onlyStyle });
    const group = `${key} ${scene.style}${scene.glare ? " glare" : ""}`;
    const g = (byGroup[group] ??= { old: side(), neu: side(), n: 0 });
    g.n++;
    const o = oldReader(dec.zxingRgba);
    const p = new Pipeline(dec, { budgetMs: 60 });
    const agree = new Agreement();
    let oldDone = false;
    let newDone = false;
    for (let k = 0; k < nFrames; k++) {
      const f = await renderFrame(k ? nextFrame(scene, k) : scene);
      const now = k * FRAME_MS;
      // Old: one view per frame, first read reported.
      let t = performance.now();
      const ot = await o.read({ data: f.rgba, width: f.width, height: f.height });
      const oms = performance.now() - t;
      old.ms.push(oms);
      old.frames++;
      if (ot) old.frameHits++;
      if (ot && !oldDone) {
        oldDone = true;
        for (const s of [old, g.old]) {
          if (ot === person.code) { s.ok++; s.toRead.push(now + FRAME_MS); } else s.wrong++;
        }
      }
      // New: gray conversion included in its time.
      t = performance.now();
      const r = await p.read(toGray(f.rgba, f.width, f.height));
      const nms = performance.now() - t;
      neu.ms.push(nms);
      neu.frames++;
      if (r.text) neu.frameHits++;
      const accepted = r.text ? agree.see(r.text, k, now) : null;
      if (accepted && !newDone) {
        newDone = true;
        for (const s of [neu, g.neu]) {
          if (accepted === person.code) { s.ok++; s.toRead.push(now + FRAME_MS); } else s.wrong++;
        }
      }
    }
  }
  const pct = (a: number) => `${Math.round((100 * a) / nScenes)}%`;
  table.push(
    `| ${key} | ${pct(old.ok)} (${old.ok}/${nScenes}) | ${pct(neu.ok)} (${neu.ok}/${nScenes}) | ${old.wrong} / ${neu.wrong} | ` +
      `${Math.round((100 * old.frameHits) / old.frames)}% / ${Math.round((100 * neu.frameHits) / neu.frames)}% | ` +
      `${median(old.toRead) || "-"} / ${median(neu.toRead) || "-"} ms | ${median(old.ms).toFixed(1)} / ${median(neu.ms).toFixed(1)} ms (p90 ${p90(old.ms).toFixed(0)} / ${p90(neu.ms).toFixed(0)}) |`,
  );
  console.error(`done ${key}`);
}

console.log(`Synthetic clips: ${nScenes} scenes per video size, ${nFrames} frames each (${(nFrames * FRAME_MS) / 1000} s at 8 reads/s).`);
console.log(`Old = first read reported. New = two frames agreeing. Times are this computer's (Bun); a phone is slower.\n`);
console.log("| Video | Old: read within the clip | New: read within the clip | Wrong codes (old / new) | Frames read (old / new) | Median time to report (old / new) | Median decode time per frame (old / new) |");
console.log("|---|---|---|---|---|---|---|");
for (const row of table) console.log(row);
console.log("\nBy video size and pass:\n");
console.log("| Group | Scenes | Old | New |");
console.log("|---|---|---|---|");
for (const [k, v] of Object.entries(byGroup).sort()) console.log(`| ${k} | ${v.n} | ${v.old.ok} | ${v.neu.ok} |`);
