/** Random but repeatable benchmark scenes (fixed seeds), and fake people. */
import { mulberry32, type Person, type Scene } from "./render";

const FIRST = ["Avery", "Jordan", "Riley", "Casey", "Morgan", "Quinn", "Rowan", "Skyler", "Emerson", "Harper", "Kai", "Reese", "Dakota", "Finley", "Sage", "Parker", "Logan", "Elliot", "Hayden", "Jamie"];
const LAST = ["Testwell", "Sampleton", "Fakely", "Mockford", "Placeholt", "Dummond", "Exampler", "Notreal", "Fictor", "Madeup", "Pretendo", "Imaginar", "Synthia", "Draftley", "Proxley"];

/** A made-up roster: codes DH27-H001.., M/J for mentors and judges, names drawn from fake first and last names. */
export function fakeRoster(n: number, seed = 7): Person[] {
  const rnd = mulberry32(seed);
  const out: Person[] = [];
  for (let i = 0; i < n; i++) {
    const kind = i % 10 === 8 ? "M" : i % 10 === 9 ? "J" : "H";
    const name = `${FIRST[Math.floor(rnd() * FIRST.length)]} ${LAST[Math.floor(rnd() * LAST.length)]}`;
    out.push({ code: `DH27-${kind}${String(i + 1).padStart(3, "0")}`, name });
  }
  return out;
}

export const RESOLUTIONS: [number, number][] = [[1280, 720], [960, 540], [640, 360]];

/** One scene: a pass at about 2 ft with a random mix of tilt, exposure, blur, bloom, glare, motion and compression. */
export function sampleScene(seed: number, res: [number, number], person: Person, o: { distanceMm?: number; style?: "dark" | "light" } = {}): Scene {
  const rnd = mulberry32(seed);
  const pm = () => rnd() * 2 - 1;
  const glare = rnd() < 0.3;
  return {
    person,
    style: o.style ?? (rnd() < 0.25 ? "light" : "dark"),
    res,
    distanceMm: o.distanceMm ?? 610 * (0.85 + 0.3 * rnd()),
    yaw: pm() * 25,
    pitch: pm() * 25,
    roll: pm() * 15,
    offset: [pm() * 50, 10 + pm() * 35],
    ambient: 0.01 + 0.04 * rnd(),
    bias: 1,
    // Gain on the screen's white, log-uniform from just clipping (1x) to 4x over.
    exposure: Math.exp(rnd() * Math.log(4)),
    blur: 0.35 + 0.45 * rnd(),
    bloom: 0.01 + 0.07 * rnd(),
    bloomSigma: 2 + 4 * rnd(),
    motion: rnd() < 0.25 ? 0.8 + 1.2 * rnd() : 0,
    motionAngle: rnd() * 180,
    glare: glare ? { u: pm() * 15, v: -10 + pm() * 20, rx: 2 + 5 * rnd(), ry: 1.5 + 3 * rnd(), peak: 0.3 + 1.5 * rnd() } : null,
    noise: 0.005 + 0.02 * rnd(),
    jpeg: Math.round(55 + 30 * rnd()),
    seed,
  };
}

/** The same scene a moment later: new noise and compression, the head and phone moved a little. */
export function nextFrame(s: Scene, i: number): Scene {
  const rnd = mulberry32(s.seed * 7919 + i);
  const pm = () => rnd() * 2 - 1;
  return {
    ...s,
    yaw: s.yaw + pm(),
    pitch: s.pitch + pm(),
    roll: s.roll + pm() * 0.5,
    offset: [s.offset[0] + pm() * 1.5, s.offset[1] + pm() * 1.5],
    glare: s.glare ? { ...s.glare, u: s.glare.u + pm(), v: s.glare.v + pm() } : null,
    motion: rnd() < 0.25 ? 0.8 + 1.2 * rnd() : s.motion * 0.5,
    motionAngle: rnd() * 180,
    seed: s.seed * 7919 + i,
  };
}
