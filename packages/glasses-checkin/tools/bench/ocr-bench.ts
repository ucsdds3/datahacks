/**
 * The printed-text fallback on synthetic passes at several distances: OCR the NAME / CODE rows (and the code under
 * the QR), require two frames to agree, then apply the server's check (the roster's name for that code must match,
 * nameMatches in supabase/functions/glasses-checkin/scan.ts). Counts correct check-ins, rejections (nothing
 * happens) and wrong check-ins (someone else checked in), which must stay at zero.
 *
 *   tools/bench/ocr-bench.sh [scenes per distance = 20]
 *
 * Runs under Node (see ocr.ts). Fake roster only.
 */
import { nameMatches } from "../../../../supabase/functions/glasses-checkin/scan";
import { toGray } from "../../src/reader/image";
import { findBoxes } from "../../src/reader/locate";
import { PrintedAgreement, readPrinted, type Printed } from "../../src/reader/printed";
import { benchOcr } from "./ocr";
import { renderFrame } from "./render";
import { fakeRoster, nextFrame, sampleScene } from "./scenes";

const n = Number(process.argv[2] ?? 20);
const roster = fakeRoster(400);
const byCode = new Map(roster.map(p => [p.code, p]));
const ocr = await benchOcr();
const DISTANCES: [string, number][] = [["2 ft", 610], ["1.5 ft", 457], ["1 ft", 305], ["9 in", 230]];

console.log(`OCR fallback: ${n} scenes per distance, 1280x720, two of up to 4 frames (about 0.7 s apart) must agree, then the server's name check.\n`);
console.log("| Distance | Correct check-in | Rejected (nothing happens) | Wrong check-in | Median OCR time per frame |");
console.log("|---|---|---|---|---|");
for (const [label, mm] of DISTANCES) {
  let correct = 0, rejected = 0, wrong = 0;
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const person = roster[(i * 53 + 11) % roster.length];
    const scene = sampleScene(9000 + i, [1280, 720], person, { distanceMm: mm });
    const agree = new PrintedAgreement();
    let accepted: Printed | null = null;
    for (let k = 0; k < 4 && !accepted; k++) {
      const f = await renderFrame(k ? nextFrame(scene, k) : scene);
      const g = toGray(f.rgba, f.width, f.height);
      const box = findBoxes(g, 1)[0];
      if (!box) continue;
      const t = performance.now();
      const p = await readPrinted(g, box, ocr);
      times.push(performance.now() - t);
      if (p) accepted = agree.see(p, k, k * 700);
    }
    const entry = accepted ? byCode.get(accepted.code) : undefined;
    if (!accepted || !entry || !nameMatches(entry.name, accepted.name)) rejected++;
    else if (entry.code === person.code) correct++;
    else wrong++;
  }
  times.sort((a, b) => a - b);
  console.log(`| ${label} | ${correct} | ${rejected} | ${wrong} | ${times.length ? Math.round(times[times.length >> 1]) : "-"} ms |`);
}

// How often would a different person's name pass the check? (Every pair of roster names, both ways.)
let pairs = 0, collide = 0, same = 0;
for (const a of roster)
  for (const b of roster) {
    if (a === b) continue;
    pairs++;
    if (a.name === b.name) same++;
    else if (nameMatches(a.name, b.name)) collide++;
  }
console.log(`\nName check across ${pairs} pairs of different fake people: ${collide} pairs with different names pass it; ${same} pairs share the exact same name (the fake roster draws from 20 first and 15 last names).`);
await ocr.stop();
