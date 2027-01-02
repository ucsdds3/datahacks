import { describe, expect, it } from "vitest";
import {
  connectivity, pickAnchors, solveFill, solveInitial, solveReassign, SolverInputError,
  type AddRow, type Judge, type LiveRow, type Project, type Proposal, type Settings, type SolverInput,
} from "./solver.ts";

// ---------- fake data ----------

/** Small seeded PRNG (mulberry32) so random cases repeat. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
function shuffle<T>(r: () => number, xs: T[]): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const TRACKS = ["social_good", "biotech_life_sciences", "defense_cybersecurity", "finance", "entertainment"];
const settings = (over: Partial<Settings> = {}): Settings => ({
  judges_per_project: 3, anchors_per_track: 1, max_projects_per_judge: null, ...over,
});
const judges = (track: string, n: number, prefix = track): Judge[] =>
  Array.from({ length: n }, (_, i) => ({ attendee_id: `${prefix}-j${String(i + 1).padStart(2, "0")}`, name: `Judge ${i + 1}`, track }));
const projects = (track: string, n: number, startTable = 1, prefix = track): Project[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}-p${String(i + 1).padStart(2, "0")}`, title: `Project ${i + 1}`, track, table_number: startTable + i }));

/** A random event: some tracks, some judges and projects each, random tables (some strings, some null). */
function randomInput(seed: number, opts: { cap?: boolean } = {}): SolverInput {
  const r = rng(seed);
  const tracks = TRACKS.slice(0, int(r, 1, 5));
  const js: Judge[] = [];
  const ps: Project[] = [];
  for (const t of tracks) {
    js.push(...judges(t, int(r, 0, 12)));
    ps.push(...projects(t, int(r, 0, 30)));
  }
  const tables = shuffle(r, ps.map((_, i) => i + 1));
  ps.forEach((p, i) => {
    const roll = r();
    p.table_number = roll < 0.05 ? null : roll < 0.4 ? String(tables[i]) : tables[i];
  });
  const s = settings({
    judges_per_project: int(r, 1, 4),
    anchors_per_track: int(r, 0, 3),
    max_projects_per_judge: opts.cap ? int(r, 1, 12) : null,
  });
  return { settings: s, judges: shuffle(r, js), projects: shuffle(r, ps), live: [] };
}

/** Turn a proposal's adds into live rows, the way publish would. */
function publish(add: AddRow[], prefix = "a"): LiveRow[] {
  return add.map((a, i) => ({ assignment_id: `${prefix}${i}`, attendee_id: a.attendee_id, project_id: a.project_id, is_anchor: a.is_anchor, scored: false, position: a.position }));
}

/** The rows that would be live after publishing a fill/reassign proposal. */
function after(live: LiveRow[], out: Proposal): { attendee_id: string; project_id: string; is_anchor: boolean; position: number }[] {
  const gone = new Set(out.deactivate);
  return [
    ...live.filter((l) => !gone.has(l.assignment_id)).map((l) => ({ ...l, position: l.position ?? 0 })),
    ...out.add,
  ];
}

// ---------- invariant checks ----------

type Row = { attendee_id: string; project_id: string; is_anchor: boolean };

function checkInvariants(input: SolverInput, rows: Row[], opts: { balanced?: boolean } = {}) {
  const s = input.settings;
  const trackOfJudge = new Map(input.judges.map((j) => [j.attendee_id, j.track]));
  const trackOfProject = new Map(input.projects.map((p) => [p.id, p.track]));

  // no duplicate pairs
  const pairs = rows.map((r) => `${r.attendee_id}|${r.project_id}`);
  expect(new Set(pairs).size).toBe(pairs.length);

  // judges only get projects in their own track
  for (const r of rows) {
    if (!trackOfJudge.has(r.attendee_id)) continue;
    expect(trackOfProject.get(r.project_id)).toBe(trackOfJudge.get(r.attendee_id));
  }

  for (const t of new Set([...trackOfJudge.values(), ...trackOfProject.values()])) {
    const tj = input.judges.filter((j) => j.track === t).map((j) => j.attendee_id);
    const tp = input.projects.filter((p) => p.track === t).map((p) => p.id);
    const tr = rows.filter((r) => trackOfJudge.get(r.attendee_id) === t);
    const anchors = [...new Set(tr.filter((r) => r.is_anchor).map((r) => r.project_id))];

    // coverage >= min(target, judges in track) when nothing caps it
    if (s.max_projects_per_judge == null) {
      for (const p of tp) {
        const n = tr.filter((r) => r.project_id === p).length;
        expect(n).toBeGreaterThanOrEqual(Math.min(s.judges_per_project, tj.length));
      }
    } else {
      // the cap holds, anchors aside
      for (const j of tj) {
        const mine = tr.filter((r) => r.attendee_id === j);
        const extra = mine.filter((r) => !r.is_anchor).length;
        if (extra > 0) expect(mine.length).toBeLessThanOrEqual(Math.max(s.max_projects_per_judge, anchors.length));
      }
    }

    // every judge has every anchor of its track, flagged as an anchor
    for (const j of tj) {
      for (const a of anchors) {
        expect(tr.some((r) => r.attendee_id === j && r.project_id === a && r.is_anchor)).toBe(true);
      }
    }

    // connected whenever the track has anchors (and judges and projects)
    if (tj.length && tp.length && s.anchors_per_track >= 1) {
      expect(anchors.length).toBeGreaterThanOrEqual(1);
      expect(connectivity(tj, tr).connected).toBe(true);
    }

    // non-anchor loads differ by at most 1
    if (opts.balanced && tj.length) {
      const loads = tj.map((j) => tr.filter((r) => r.attendee_id === j && !r.is_anchor).length);
      expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
    }
  }
}

function checkPositions(input: SolverInput, add: AddRow[]) {
  const table = new Map(input.projects.map((p) => [p.id, p.table_number == null ? Infinity : Number(p.table_number)]));
  const byJudge = new Map<string, AddRow[]>();
  for (const a of add) byJudge.set(a.attendee_id, [...(byJudge.get(a.attendee_id) ?? []), a]);
  for (const list of byJudge.values()) {
    const sorted = [...list].sort((a, b) => a.position - b.position);
    sorted.forEach((a, i) => expect(a.position).toBe(i + 1));
    for (let i = 1; i < sorted.length; i++) {
      expect(table.get(sorted[i - 1].project_id)!).toBeLessThanOrEqual(table.get(sorted[i].project_id)!);
    }
  }
}

const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

// ---------- tests ----------

describe("pickAnchors", () => {
  it("spreads anchors across the room by table number", () => {
    const ps = projects("finance", 60);
    const picked = pickAnchors(ps, 3).map((id) => Number(ps.find((p) => p.id === id)!.table_number)).sort((a, b) => a - b);
    expect(picked).toHaveLength(3);
    const gaps = picked.slice(1).map((t, i) => t - picked[i]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(10);
  });

  it("matches the Python solver's picks (round half to even)", () => {
    // pipeline/assignment/solver.py _pick_anchors on tables 1..n
    const tablesOf = (n: number, k: number) => {
      const ps = projects("t", n);
      return pickAnchors(ps, k).map((id) => Number(ps.find((p) => p.id === id)!.table_number));
    };
    expect(tablesOf(8, 1)).toEqual([5]);
    expect(tablesOf(4, 2)).toEqual([1, 3]);
    expect(tablesOf(60, 3)).toEqual([11, 31, 51]);
    expect(tablesOf(10, 4)).toEqual([2, 4, 7, 9]);
    expect(tablesOf(6, 4)).toEqual([1, 3, 4, 6]);
    expect(tablesOf(5, 4)).toEqual([1, 2, 4, 5]);
  });

  it("is capped by the number of projects and sorts null tables last", () => {
    const ps: Project[] = [
      { id: "b", track: "t", table_number: null },
      { id: "a", track: "t", table_number: "2" },
    ];
    expect(pickAnchors(ps, 5)).toEqual(["a", "b"]);
    expect(pickAnchors(ps, 0)).toEqual([]);
  });
});

describe("connectivity", () => {
  it("is connected when one shared project links every judge", () => {
    const rows = [
      { attendee_id: "j1", project_id: "p1" }, { attendee_id: "j2", project_id: "p1" },
      { attendee_id: "j2", project_id: "p2" }, { attendee_id: "j3", project_id: "p2" },
    ];
    expect(connectivity(["j1", "j2", "j3"], rows)).toEqual({ connected: true, components: 1, isolated: [] });
  });

  it("finds islands and judges with no projects", () => {
    const rows = [{ attendee_id: "j1", project_id: "p1" }, { attendee_id: "j2", project_id: "p2" }];
    expect(connectivity(["j1", "j2", "j3"], rows)).toEqual({ connected: false, components: 3, isolated: ["j3"] });
  });

  it("ignores rows of judges outside the list, and an empty list isn't connected", () => {
    const rows = [{ attendee_id: "j1", project_id: "p1" }, { attendee_id: "x", project_id: "p1" }, { attendee_id: "x", project_id: "p2" }];
    expect(connectivity(["j1"], rows).connected).toBe(true);
    expect(connectivity([], rows).connected).toBe(false);
  });
});

describe("solveInitial", () => {
  it("40 projects, 20 judges, 5 tracks: every project gets 3 judges and every track is connected", () => {
    const js = TRACKS.flatMap((t) => judges(t, 4));
    const ps = TRACKS.flatMap((t, i) => projects(t, 8, i * 8 + 1));
    const input = { settings: settings(), judges: js, projects: ps, live: [] };
    const out = solveInitial(input);
    checkInvariants(input, out.add, { balanced: true });
    checkPositions(input, out.add);
    for (const p of ps) expect(out.add.filter((a) => a.project_id === p.id).length).toBeGreaterThanOrEqual(3);
    expect(out.deactivate).toEqual([]);
    expect(out.report.warnings).toEqual([]);
    expect(out.report.tracks.map((t) => t.track)).toEqual([...TRACKS].sort());
    for (const t of out.report.tracks) {
      expect(t).toMatchObject({ judges: 4, projects: 8, min_coverage: 3, anchors: 1, connected: true });
      // 1 anchor + 7 projects x 3 judges = 25 rows over 4 judges
      expect(t.mean_load).toBe(6.25);
      expect(t.max_load).toBe(7);
    }
  });

  it.each(SEEDS)("holds the invariants on random events, uncapped (seed %i)", (seed) => {
    const input = randomInput(seed);
    const out = solveInitial(input);
    checkInvariants(input, out.add, { balanced: true });
    checkPositions(input, out.add);
    expect(out.deactivate).toEqual([]);
    for (const t of out.report.tracks) {
      const tj = input.judges.filter((j) => j.track === t.track).length;
      const tp = input.projects.filter((p) => p.track === t.track).length;
      expect(t.judges).toBe(tj);
      expect(t.projects).toBe(tp);
      if (!tj || !tp) continue;
      expect(t.anchors).toBe(Math.min(input.settings.anchors_per_track, tp));
      // anchors have every judge, so a track of only anchors sits at tj
      expect(t.min_coverage).toBe(tp > t.anchors ? Math.min(input.settings.judges_per_project, tj) : tj);
    }
  });

  it.each(SEEDS.slice(0, 150))("holds the invariants with a cap (seed %i)", (seed) => {
    const input = randomInput(seed, { cap: true });
    const out = solveInitial(input);
    checkInvariants(input, out.add, { balanced: true });
    checkPositions(input, out.add);
  });

  it.each(SEEDS.slice(0, 50))("gives the same output for the same input, in any order (seed %i)", (seed) => {
    const input = randomInput(seed);
    const a = solveInitial(input);
    expect(solveInitial(structuredClone(input))).toEqual(a);
    const r = rng(seed + 1000);
    expect(solveInitial({ ...input, judges: shuffle(r, input.judges), projects: shuffle(r, input.projects) })).toEqual(a);
  });

  it("keeps judges' lists varied instead of repeating in groups", () => {
    // without the overlap tie-break, 9 judges at 3 per project fell into 3 identical groups
    for (const [nj, np] of [[9, 40], [12, 39], [6, 25], [5, 18]]) {
      const input = { settings: settings(), judges: judges("finance", nj), projects: projects("finance", np) };
      const out = solveInitial(input);
      const lists = input.judges.map((j) => out.add.filter((a) => a.attendee_id === j.attendee_id).map((a) => a.project_id).join(","));
      expect(new Set(lists).size).toBe(nj);
    }
  });

  it("gives every judge every anchor, and anchors count toward nothing being dropped", () => {
    const input = { settings: settings({ anchors_per_track: 3 }), judges: judges("finance", 6), projects: projects("finance", 24) };
    const out = solveInitial(input);
    const anchors = [...new Set(out.add.filter((a) => a.is_anchor).map((a) => a.project_id))];
    expect(anchors).toHaveLength(3);
    for (const a of anchors) expect(out.add.filter((r) => r.project_id === a)).toHaveLength(6);
  });

  it("keeps anchors over the cap and warns when the cap blocks coverage", () => {
    const input = { settings: settings({ anchors_per_track: 3, max_projects_per_judge: 2 }), judges: judges("finance", 4), projects: projects("finance", 10) };
    const out = solveInitial(input);
    for (const j of input.judges) expect(out.add.filter((a) => a.attendee_id === j.attendee_id)).toHaveLength(3);
    expect(out.add.every((a) => a.is_anchor)).toBe(true);
    expect(out.report.warnings.some((w) => w.includes("max_projects_per_judge"))).toBe(true);
  });

  it("under a cap, spreads scarce judges so more projects get someone", () => {
    // 5 judges x cap 10 = 50 slots for 30 projects at 3 each (90 wanted)
    const input = { settings: settings({ max_projects_per_judge: 10 }), judges: judges("finance", 5), projects: projects("finance", 30) };
    const out = solveInitial(input);
    const cover = input.projects.map((p) => out.add.filter((a) => a.project_id === p.id).length);
    expect(Math.min(...cover)).toBeGreaterThanOrEqual(1);
    expect(out.add).toHaveLength(50);
  });

  it("covers what it can when a track has fewer judges than the target", () => {
    const input = { settings: settings(), judges: judges("finance", 2), projects: projects("finance", 5) };
    const out = solveInitial(input);
    expect(out.add).toHaveLength(10); // both judges see all 5
    expect(out.report.tracks[0]).toMatchObject({ min_coverage: 2, connected: true });
    expect(out.report.warnings.some((w) => w.includes("finance") && w.includes("2 judge"))).toBe(true);
  });

  it("warns about a track with projects but no judges, and one with judges but no projects", () => {
    const input = { settings: settings(), judges: judges("finance", 3), projects: projects("social_good", 4) };
    const out = solveInitial(input);
    expect(out.add).toEqual([]);
    expect(out.report.warnings.some((w) => w.includes("social_good") && w.includes("no judges"))).toBe(true);
    expect(out.report.warnings.some((w) => w.includes("finance") && w.includes("no projects"))).toBe(true);
    const fin = out.report.tracks.find((t) => t.track === "finance")!;
    expect(fin).toMatchObject({ judges: 3, projects: 0, connected: false });
    const sg = out.report.tracks.find((t) => t.track === "social_good")!;
    expect(sg).toMatchObject({ judges: 0, projects: 4, min_coverage: 0, connected: false });
  });

  it("does not force an anchor when anchors_per_track is 0", () => {
    const input = { settings: settings({ anchors_per_track: 0 }), judges: judges("finance", 6), projects: projects("finance", 12) };
    const out = solveInitial(input);
    expect(out.add.some((a) => a.is_anchor)).toBe(false);
    for (const p of input.projects) expect(out.add.filter((a) => a.project_id === p.id)).toHaveLength(3);
  });

  it("warns when scores already exist", () => {
    const input = { settings: settings(), judges: judges("finance", 3), projects: projects("finance", 3),
      live: [{ assignment_id: "x", attendee_id: "finance-j01", project_id: "finance-p01", is_anchor: true, scored: true }] };
    expect(solveInitial(input).report.warnings.some((w) => w.includes("cores"))).toBe(true);
  });

  it("rejects bad input", () => {
    const ok = { settings: settings(), judges: judges("finance", 2), projects: projects("finance", 2) };
    expect(() => solveInitial({ ...ok, settings: settings({ judges_per_project: 0 }) })).toThrow(SolverInputError);
    expect(() => solveInitial({ ...ok, settings: settings({ max_projects_per_judge: 1.5 }) })).toThrow(SolverInputError);
    expect(() => solveInitial({ ...ok, judges: [...ok.judges, ok.judges[0]] })).toThrow(/duplicate/);
    expect(() => solveInitial({ ...ok, projects: [{ id: "", track: "finance", table_number: 1 }] })).toThrow(SolverInputError);
    expect(() => solveInitial({ ...ok, judges: [{ attendee_id: "j", track: "" }] })).toThrow(SolverInputError);
  });
});

describe("solveFill", () => {
  /** A published initial run, then late judges and new projects arrive. */
  function lateEvent(seed: number) {
    const r = rng(seed);
    const base = randomInput(seed);
    base.settings.anchors_per_track = Math.max(1, base.settings.anchors_per_track);
    const live = publish(solveInitial(base).add);
    // some rows already scored
    for (const l of live) l.scored = r() < 0.3;
    const lateJudges: Judge[] = [];
    const newProjects: Project[] = [];
    const tracks = [...new Set([...base.judges.map((j) => j.track), ...base.projects.map((p) => p.track)])];
    for (const t of tracks) {
      lateJudges.push(...judges(t, int(r, 0, 3), `${t}-late`));
      newProjects.push(...projects(t, int(r, 0, 4), 1000 + newProjects.length, `${t}-new`));
    }
    const input: SolverInput = { settings: base.settings, judges: [...base.judges, ...lateJudges], projects: [...base.projects, ...newProjects], live };
    return { input, live, lateJudges, newProjects };
  }

  it.each(SEEDS.slice(0, 200))("adds late judges and new projects without touching live rows (seed %i)", (seed) => {
    const { input, live, lateJudges } = lateEvent(seed);
    const out = solveFill(input);
    expect(out.deactivate).toEqual([]);
    const livePairs = new Set(live.map((l) => `${l.attendee_id}|${l.project_id}`));
    for (const a of out.add) expect(livePairs.has(`${a.attendee_id}|${a.project_id}`)).toBe(false);
    checkInvariants(input, after(live, out));

    // late judges: every anchor of the track, then about the track's mean load
    for (const j of lateJudges) {
      const mine = out.add.filter((a) => a.attendee_id === j.attendee_id);
      const anchors = new Set(live.filter((l) => l.is_anchor && input.projects.find((p) => p.id === l.project_id)?.track === j.track).map((l) => l.project_id));
      for (const a of anchors) expect(mine.some((m) => m.project_id === a && m.is_anchor)).toBe(true);
      const regulars = input.judges.filter((x) => x.track === j.track && live.some((l) => l.attendee_id === x.attendee_id));
      const mean = regulars.length
        ? regulars.reduce((s, x) => s + live.filter((l) => l.attendee_id === x.attendee_id && !l.is_anchor).length, 0) / regulars.length
        : 0;
      const trackProjects = input.projects.filter((p) => p.track === j.track).length;
      const extra = mine.filter((m) => !m.is_anchor).length;
      // with no regular judges the late ones are the whole track and cover everything
      if (regulars.length) expect(extra).toBeLessThanOrEqual(Math.round(mean) + 4); // + at most the new projects
      expect(extra).toBeGreaterThanOrEqual(Math.min(Math.round(mean), trackProjects - anchors.size));
    }

    // positions continue after each judge's current list
    for (const a of out.add) {
      const max = Math.max(0, ...live.filter((l) => l.attendee_id === a.attendee_id).map((l) => l.position ?? 0));
      expect(a.position).toBeGreaterThan(max);
    }
  });

  it("adds nothing right after an initial run with anchors", () => {
    for (const seed of SEEDS.slice(0, 50)) {
      const input = randomInput(seed);
      // without anchors a judge can end up with nothing, and fill treats them as late
      input.settings.anchors_per_track = Math.max(1, input.settings.anchors_per_track);
      const live = publish(solveInitial(input).add);
      expect(solveFill({ ...input, live }).add).toEqual([]);
    }
  });

  it("gives a late judge the anchors plus the mean load, from the least-covered projects", () => {
    const base = { settings: settings(), judges: judges("finance", 4), projects: projects("finance", 9) };
    const live = publish(solveInitial(base).add);
    const late = judges("finance", 1, "late");
    const out = solveFill({ ...base, judges: [...base.judges, ...late], live });
    // 8 non-anchor projects x 3 = 24 over 4 judges = 6 each
    const mine = out.add.filter((a) => a.attendee_id === "late-j01");
    expect(mine.filter((a) => a.is_anchor)).toHaveLength(1);
    expect(mine.filter((a) => !a.is_anchor)).toHaveLength(6);
    expect(mine.map((a) => a.position)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(out.add).toHaveLength(7);
    expect(out.report.tracks[0]).toMatchObject({ judges: 5, min_coverage: 3, connected: true, anchors: 1 });
  });

  it("gives a newly imported project its judges, lowest load first", () => {
    const base = { settings: settings(), judges: judges("finance", 4), projects: projects("finance", 8) };
    const live = publish(solveInitial(base).add);
    const fresh = projects("finance", 1, 50, "new");
    const out = solveFill({ ...base, projects: [...base.projects, ...fresh], live });
    expect(out.add).toHaveLength(3);
    expect(out.add.every((a) => a.project_id === "new-p01" && !a.is_anchor)).toBe(true);
    const loads = new Map(base.judges.map((j) => [j.attendee_id, live.filter((l) => l.attendee_id === j.attendee_id).length]));
    const chosen = out.add.map((a) => loads.get(a.attendee_id)!);
    const skipped = base.judges.filter((j) => !out.add.some((a) => a.attendee_id === j.attendee_id)).map((j) => loads.get(j.attendee_id)!);
    expect(Math.max(...chosen)).toBeLessThanOrEqual(Math.min(...skipped));
  });

  it("picks anchors for a track that had none (all its judges came late)", () => {
    const base = { settings: settings(), judges: judges("social_good", 3), projects: [...projects("social_good", 6), ...projects("finance", 6, 7)] };
    const live = publish(solveInitial(base).add);
    const input = { ...base, judges: [...base.judges, ...judges("finance", 4)], live };
    const out = solveFill(input);
    checkInvariants(input, after(live, out));
    const fin = out.report.tracks.find((t) => t.track === "finance")!;
    expect(fin).toMatchObject({ judges: 4, min_coverage: 3, anchors: 1, connected: true });
  });

  it("does not count unscored rows of judges who left, and warns about them", () => {
    const base = { settings: settings(), judges: judges("finance", 4), projects: projects("finance", 8) };
    const live = publish(solveInitial(base).add);
    const left = base.judges.slice(1);
    const out = solveFill({ ...base, judges: left, live });
    expect(out.report.warnings.some((w) => w.includes("Reassign"))).toBe(true);
    expect(out.report.tracks[0]).toMatchObject({ judges: 3, min_coverage: 3 });
  });

  it("uses live row counts for positions when positions aren't supplied", () => {
    const base = { settings: settings(), judges: judges("finance", 4), projects: projects("finance", 8) };
    const live = publish(solveInitial(base).add).map(({ position, ...l }) => l);
    const out = solveFill({ ...base, judges: [...base.judges, ...judges("finance", 1, "late")], projects: [...base.projects, ...projects("finance", 1, 90, "new")], live });
    for (const a of out.add.filter((x) => x.attendee_id !== "late-j01")) {
      expect(a.position).toBe(live.filter((l) => l.attendee_id === a.attendee_id).length + 1);
    }
  });

  it("is deterministic", () => {
    for (const seed of SEEDS.slice(0, 30)) {
      const { input } = lateEvent(seed);
      expect(solveFill(structuredClone(input))).toEqual(solveFill(input));
    }
  });
});

describe("solveReassign", () => {
  function event(seed: number) {
    const r = rng(seed);
    const input = randomInput(seed);
    input.settings.anchors_per_track = Math.max(1, input.settings.anchors_per_track);
    const live = publish(solveInitial(input).add);
    for (const l of live) l.scored = r() < 0.3;
    return { input: { ...input, live }, live, r };
  }

  it.each(SEEDS.slice(0, 200))("moves only the judge's unscored rows, never to the same judge (seed %i)", (seed) => {
    const { input, live, r } = event(seed);
    if (!input.judges.length) return;
    const leaving = input.judges[int(r, 0, input.judges.length - 1)];
    const out = solveReassign({ ...input, attendee_id: leaving.attendee_id });
    const mineUnscored = live.filter((l) => l.attendee_id === leaving.attendee_id && !l.scored).map((l) => l.assignment_id);
    expect([...out.deactivate].sort()).toEqual([...mineUnscored].sort());
    for (const id of out.deactivate) expect(live.find((l) => l.assignment_id === id)!.scored).toBe(false);
    const livePairs = new Set(live.map((l) => `${l.attendee_id}|${l.project_id}`));
    for (const a of out.add) {
      expect(a.attendee_id).not.toBe(leaving.attendee_id);
      expect(livePairs.has(`${a.attendee_id}|${a.project_id}`)).toBe(false);
      expect(input.judges.find((j) => j.attendee_id === a.attendee_id)!.track).toBe(leaving.track);
      expect(live.some((l) => l.attendee_id === leaving.attendee_id && l.project_id === a.project_id && !l.scored)).toBe(true);
    }
    const pairs = after(live, out).map((x) => `${x.attendee_id}|${x.project_id}`);
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it("hands each project to the lowest-load other judge and keeps coverage", () => {
    const base = { settings: settings(), judges: judges("finance", 5), projects: projects("finance", 10) };
    const live = publish(solveInitial(base).add);
    const leaving = "finance-j01";
    live.filter((l) => l.attendee_id === leaving).slice(0, 2).forEach((l) => { l.scored = true; });
    const out = solveReassign({ ...base, live, attendee_id: leaving });
    const unscored = live.filter((l) => l.attendee_id === leaving && !l.scored);
    expect(out.deactivate).toHaveLength(unscored.length);
    // the anchor stays covered by the other judges; every other project moves
    const moved = unscored.filter((l) => !l.is_anchor).map((l) => l.project_id).sort();
    expect(out.add.map((a) => a.project_id).sort()).toEqual(moved);
    const rows = after(live, out);
    for (const p of base.projects) expect(rows.filter((x) => x.project_id === p.id).length).toBeGreaterThanOrEqual(3);
    // positions continue after each receiver's list
    for (const a of out.add) {
      const max = Math.max(...live.filter((l) => l.attendee_id === a.attendee_id).map((l) => l.position!));
      expect(a.position).toBeGreaterThan(max);
    }
  });

  it("works for a judge who is no longer checked in", () => {
    const base = { settings: settings(), judges: judges("finance", 5), projects: projects("finance", 10) };
    const live = publish(solveInitial(base).add);
    const out = solveReassign({ ...base, judges: base.judges.slice(1), live, attendee_id: "finance-j01" });
    expect(out.deactivate.length).toBe(live.filter((l) => l.attendee_id === "finance-j01").length);
    expect(out.add.length).toBeGreaterThan(0);
    expect(out.report.tracks[0]).toMatchObject({ judges: 4, min_coverage: 3, connected: true });
  });

  it("skips with a warning when no other judge can take a project", () => {
    const base = { settings: settings(), judges: judges("finance", 3), projects: projects("finance", 4) };
    const live = publish(solveInitial(base).add);
    const out = solveReassign({ ...base, live, attendee_id: "finance-j01" });
    expect(out.add).toEqual([]);
    expect(out.deactivate).toHaveLength(4);
    expect(out.report.warnings.some((w) => w.includes("no other judge"))).toBe(true);
  });

  it("warns when there is nothing to reassign, and needs an attendee_id", () => {
    const base = { settings: settings(), judges: judges("finance", 3), projects: projects("finance", 4) };
    const live = publish(solveInitial(base).add).map((l) => ({ ...l, scored: true }));
    const out = solveReassign({ ...base, live, attendee_id: "finance-j01" });
    expect(out).toMatchObject({ add: [], deactivate: [] });
    expect(out.report.warnings.length).toBe(1);
    expect(() => solveReassign({ ...base, live, attendee_id: "" })).toThrow(SolverInputError);
  });
});
