// Judge-to-project assignment solver for the judging-assign edge function.
//
// A port of the individual-mode, single-track part of pipeline/assignment/solver.py
// in the judging repo. No group mode, affinity, multi-track ownership or cross-track
// top-up. Plain TypeScript with no Deno, Node or npm imports, so vitest can test it.
//
// Every judge in a track scores the track's anchor projects. That joins the track's
// judge-project graph into one piece, which is what lets judge leniency be compared later.
//
//   solveInitial   a fresh plan for the event (publishing it replaces every live row)
//   solveFill      late judges and new projects; only adds rows
//   solveReassign  moves one judge's unscored rows to other judges in the same track
//
// Each returns { add, deactivate, report }. Inputs mirror judging_solver_input.

export type Settings = {
  judges_per_project: number;
  anchors_per_track: number;
  max_projects_per_judge: number | null;
};
export type Judge = { attendee_id: string; name?: string | null; track: string };
export type Project = { id: string; title?: string | null; track: string; table_number: string | number | null };
/** A live assignment. position is optional; without it a judge's row count stands in. */
export type LiveRow = {
  assignment_id: string;
  attendee_id: string;
  project_id: string;
  is_anchor: boolean;
  scored: boolean;
  position?: number | null;
};
export type SolverInput = { settings: Settings; judges: Judge[]; projects: Project[]; live?: LiveRow[] | null };
export type AddRow = { attendee_id: string; project_id: string; is_anchor: boolean; position: number };
export type TrackReport = {
  track: string;
  judges: number;
  projects: number;
  min_coverage: number;
  mean_load: number;
  max_load: number;
  anchors: number;
  connected: boolean;
};
export type Report = { tracks: TrackReport[]; warnings: string[] };
export type Proposal = { add: AddRow[]; deactivate: string[]; report: Report };
export type Connectivity = { connected: boolean; components: number; isolated: string[] };

/** The input is malformed. The edge function answers 400. */
export class SolverInputError extends Error {}

// ---------- helpers ----------

type P = { id: string; title: string; track: string; table: number | null };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function tableOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || v.trim() === "") return null;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : null;
}

/** By table number (no number last), then id. */
function byTable(a: P, b: P): number {
  const ta = a.table ?? Infinity;
  const tb = b.table ?? Infinity;
  return ta !== tb ? (ta < tb ? -1 : 1) : cmp(a.id, b.id);
}

/** Python's round(): halves go to the even neighbour. */
function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d !== 0.5) return d > 0.5 ? f + 1 : f;
  return f % 2 === 0 ? f : f + 1;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * n anchor ids spread evenly across the projects in table order (port of _pick_anchors).
 * Spread-out anchors say more about a judge than three neighbouring tables, and they
 * don't send every judge to the same corner at once.
 */
export function pickAnchors(projects: readonly { id: string; table_number?: string | number | null }[], n: number): string[] {
  if (n <= 0 || projects.length === 0) return [];
  const ordered = projects
    .map((p) => ({ id: p.id, title: "", track: "", table: tableOf(p.table_number) }))
    .sort(byTable);
  const k = Math.min(n, ordered.length);
  const step = ordered.length / k;
  const picked: string[] = [];
  for (let i = 0; i < k; i++) {
    const idx = Math.min(ordered.length - 1, roundHalfEven(i * step + step / 2 - 0.5));
    let id = ordered[idx].id;
    if (picked.includes(id)) id = ordered.find((p) => !picked.includes(p.id))!.id;
    picked.push(id);
  }
  return picked;
}

/**
 * BFS over the judge-project graph. Connected means one piece holding every listed
 * judge, with no judge left without projects. Rows of other judges are ignored.
 */
export function connectivity(judgeIds: readonly string[], rows: readonly { attendee_id: string; project_id: string }[]): Connectivity {
  const judges = new Set(judgeIds);
  const adj = new Map<string, string[]>();
  const link = (a: string, b: string) => {
    const list = adj.get(a);
    if (list) list.push(b);
    else adj.set(a, [b]);
  };
  for (const r of rows) {
    if (!judges.has(r.attendee_id)) continue;
    link("j:" + r.attendee_id, "p:" + r.project_id);
    link("p:" + r.project_id, "j:" + r.attendee_id);
  }
  const seen = new Set<string>();
  let components = 0;
  for (const j of judges) {
    const start = "j:" + j;
    if (seen.has(start)) continue;
    components++;
    seen.add(start);
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
      for (const next of adj.get(queue[i]) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
  }
  const isolated = [...judges].filter((j) => !adj.has("j:" + j)).sort(cmp);
  return { connected: judges.size > 0 && components === 1 && isolated.length === 0, components, isolated };
}

// ---------- shared state ----------

type Ctx = {
  s: Settings;
  judgesByTrack: Map<string, string[]>; // ids, sorted
  projectsByTrack: Map<string, P[]>; // table order
  project: Map<string, P>;
  name: Map<string, string>;
  rows: Map<string, Set<string>>; // judge -> projects, counted rows (kept live + new)
  cover: Map<string, Set<string>>; // project -> judges, counted rows
  anchors: Set<string>; // anchor project ids
  fresh: Set<string>; // new pairs, judge + "|" + project
  basePos: Map<string, number>; // each judge's last position on the live list
  warnings: string[];
};

const pair = (j: string, p: string) => j + "|" + p;

function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v);
}

function checkSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== "object") throw new SolverInputError("settings must be an object");
  const r = raw as Record<string, unknown>;
  const jpp = r.judges_per_project ?? 3;
  const anchors = r.anchors_per_track ?? 0;
  const cap = r.max_projects_per_judge ?? null;
  if (!isInt(jpp) || jpp < 1) throw new SolverInputError("judges_per_project must be a whole number of at least 1");
  if (!isInt(anchors) || anchors < 0) throw new SolverInputError("anchors_per_track must be a whole number of at least 0");
  if (cap !== null && (!isInt(cap) || cap < 1)) throw new SolverInputError("max_projects_per_judge must be empty or a whole number of at least 1");
  return { judges_per_project: jpp, anchors_per_track: anchors, max_projects_per_judge: cap };
}

const isId = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

function prepare(input: SolverInput): Ctx {
  if (!input || typeof input !== "object") throw new SolverInputError("input must be an object");
  const s = checkSettings(input.settings);
  if (!Array.isArray(input.judges)) throw new SolverInputError("judges must be a list");
  if (!Array.isArray(input.projects)) throw new SolverInputError("projects must be a list");

  const judgesByTrack = new Map<string, string[]>();
  const name = new Map<string, string>();
  for (const j of input.judges) {
    if (!j || !isId(j.attendee_id)) throw new SolverInputError("a judge is missing attendee_id");
    if (!isId(j.track)) throw new SolverInputError(`judge ${j.attendee_id} has no track`);
    if (name.has(j.attendee_id)) throw new SolverInputError(`duplicate judge ${j.attendee_id}`);
    name.set(j.attendee_id, j.name || j.attendee_id);
    judgesByTrack.set(j.track, [...(judgesByTrack.get(j.track) ?? []), j.attendee_id]);
  }
  for (const ids of judgesByTrack.values()) ids.sort(cmp);

  const project = new Map<string, P>();
  const projectsByTrack = new Map<string, P[]>();
  for (const p of input.projects) {
    if (!p || !isId(p.id)) throw new SolverInputError("a project is missing id");
    if (!isId(p.track)) throw new SolverInputError(`project ${p.id} has no track`);
    if (project.has(p.id)) throw new SolverInputError(`duplicate project ${p.id}`);
    const q: P = { id: p.id, title: p.title || p.id, track: p.track, table: tableOf(p.table_number) };
    project.set(p.id, q);
    projectsByTrack.set(p.track, [...(projectsByTrack.get(p.track) ?? []), q]);
  }
  for (const ps of projectsByTrack.values()) ps.sort(byTable);

  const rows = new Map<string, Set<string>>();
  for (const id of name.keys()) rows.set(id, new Set());
  return {
    s, judgesByTrack, projectsByTrack, project, name, rows,
    cover: new Map(), anchors: new Set(), fresh: new Set(), basePos: new Map(), warnings: [],
  };
}

function checkLive(live: unknown): LiveRow[] {
  if (live == null) return [];
  if (!Array.isArray(live)) throw new SolverInputError("live must be a list");
  return live.map((l) => {
    if (!l || !isId(l.assignment_id) || !isId(l.attendee_id) || !isId(l.project_id)) {
      throw new SolverInputError("a live row is missing assignment_id, attendee_id or project_id");
    }
    return {
      assignment_id: l.assignment_id, attendee_id: l.attendee_id, project_id: l.project_id,
      is_anchor: Boolean(l.is_anchor), scored: Boolean(l.scored),
      position: typeof l.position === "number" && Number.isFinite(l.position) ? l.position : null,
    };
  });
}

/**
 * Load the live rows that count. A row on a withdrawn project doesn't count. An unscored
 * row of a judge who isn't checked in doesn't count either: nobody will score it.
 * Returns how many rows were skipped for that second reason.
 */
function loadLive(ctx: Ctx, live: LiveRow[]): number {
  let absent = 0;
  const count = new Map<string, number>();
  for (const l of live) {
    count.set(l.attendee_id, (count.get(l.attendee_id) ?? 0) + 1);
    const last = Math.max(ctx.basePos.get(l.attendee_id) ?? 0, l.position ?? 0, count.get(l.attendee_id)!);
    ctx.basePos.set(l.attendee_id, last);
    if (!ctx.project.has(l.project_id)) continue;
    if (l.is_anchor) ctx.anchors.add(l.project_id);
    if (!ctx.name.has(l.attendee_id) && !l.scored) {
      absent++;
      continue;
    }
    link(ctx, l.attendee_id, l.project_id);
  }
  return absent;
}

function link(ctx: Ctx, j: string, p: string) {
  if (!ctx.rows.has(j)) ctx.rows.set(j, new Set());
  ctx.rows.get(j)!.add(p);
  if (!ctx.cover.has(p)) ctx.cover.set(p, new Set());
  ctx.cover.get(p)!.add(j);
}

const has = (ctx: Ctx, j: string, p: string) => ctx.rows.get(j)?.has(p) ?? false;
const load = (ctx: Ctx, j: string) => ctx.rows.get(j)?.size ?? 0;
const coverage = (ctx: Ctx, p: string) => ctx.cover.get(p)?.size ?? 0;
const underCap = (ctx: Ctx, j: string) => ctx.s.max_projects_per_judge === null || load(ctx, j) < ctx.s.max_projects_per_judge;

function extra(ctx: Ctx, j: string): number {
  let n = 0;
  for (const p of ctx.rows.get(j) ?? []) if (!ctx.anchors.has(p)) n++;
  return n;
}

function give(ctx: Ctx, j: string, p: string) {
  link(ctx, j, p);
  ctx.fresh.add(pair(j, p));
}

/** Undo a new row (only new rows are ever taken back). */
function take(ctx: Ctx, j: string, p: string) {
  ctx.rows.get(j)!.delete(p);
  ctx.cover.get(p)!.delete(j);
  ctx.fresh.delete(pair(j, p));
}

/** The first id with the lowest score; ids come sorted, so ties go to the lower id. */
function lowest(ids: readonly string[], score: (id: string) => number, ok: (id: string) => boolean): string | null {
  let best: string | null = null;
  let bestScore = Infinity;
  for (const id of ids) {
    if (!ok(id)) continue;
    const v = score(id);
    if (v < bestScore) {
      best = id;
      bestScore = v;
    }
  }
  return best;
}

function allTracks(ctx: Ctx): string[] {
  return [...new Set([...ctx.judgesByTrack.keys(), ...ctx.projectsByTrack.keys()])].sort(cmp);
}

/**
 * Raise every project in the track to `need` judges, one judge at a time. The project
 * with the fewest judges goes first (then table order), so under a cap the scarce
 * slots are spread out instead of used up by the first tables. Each slot goes to the
 * lowest-load judge who doesn't have the project and is under the cap.
 * Returns how many projects the cap left short.
 */
function raiseCoverage(ctx: Ctx, track: string, need: number): number {
  const tj = ctx.judgesByTrack.get(track) ?? [];
  const tp = ctx.projectsByTrack.get(track) ?? [];
  const stuck = new Set<string>();
  for (;;) {
    let next: P | null = null;
    let low = Infinity;
    for (const p of tp) {
      const c = coverage(ctx, p.id);
      if (!stuck.has(p.id) && c < need && c < low) {
        next = p;
        low = c;
      }
    }
    if (!next) return stuck.size;
    const p = next.id;
    // lowest load first; among equals, the judge who overlaps least with the
    // project's current judges, so lists stay varied instead of repeating in groups
    const others = [...(ctx.cover.get(p) ?? [])];
    const score = (id: string) => load(ctx, id) * 1e6 + others.reduce((n, k) => n + shared(ctx, id, k), 0);
    const j = lowest(tj, score, (id) => !has(ctx, id, p) && underCap(ctx, id));
    if (j === null) stuck.add(p);
    else give(ctx, j, p);
  }
}

/** Non-anchor projects two judges have in common. */
function shared(ctx: Ctx, a: string, b: string): number {
  const rb = ctx.rows.get(b);
  if (!rb) return 0;
  let n = 0;
  for (const p of ctx.rows.get(a) ?? []) if (rb.has(p) && !ctx.anchors.has(p)) n++;
  return n;
}

/**
 * Even out non-anchor loads to within 1 by moving new rows from the busiest judge to
 * the least busy. Coverage doesn't change, and the busier judge always has a project
 * the other lacks. Only for solveInitial, where every row is new.
 */
function rebalance(ctx: Ctx, track: string) {
  const tj = ctx.judgesByTrack.get(track) ?? [];
  const tp = ctx.projectsByTrack.get(track) ?? [];
  if (tj.length < 2) return;
  for (;;) {
    let hi = tj[0];
    let lo = tj[0];
    for (const j of tj) {
      if (extra(ctx, j) > extra(ctx, hi)) hi = j;
      if (extra(ctx, j) < extra(ctx, lo)) lo = j;
    }
    if (extra(ctx, hi) - extra(ctx, lo) <= 1) return;
    const p = tp.find((q) => !ctx.anchors.has(q.id) && has(ctx, hi, q.id) && !has(ctx, lo, q.id) && ctx.fresh.has(pair(hi, q.id)));
    if (!p) return;
    take(ctx, hi, p.id);
    give(ctx, lo, p.id);
  }
}

function warnSize(ctx: Ctx, track: string, judges: number, projects: number): boolean {
  if (!projects && judges) ctx.warnings.push(`${track}: ${judges} judge(s) but no projects`);
  if (projects && !judges) ctx.warnings.push(`${track}: ${projects} project(s) but no judges, so they won't be judged`);
  return judges > 0 && projects > 0;
}

function warnShort(ctx: Ctx, track: string, judges: number) {
  if (judges < ctx.s.judges_per_project) {
    ctx.warnings.push(
      `${track}: only ${judges} judge(s), fewer than judges_per_project (${ctx.s.judges_per_project}), so each project gets at most ${judges}`,
    );
  }
}

function warnCap(ctx: Ctx, track: string, stuck: number, need: number) {
  if (stuck) {
    ctx.warnings.push(`${track}: max_projects_per_judge (${ctx.s.max_projects_per_judge}) left ${stuck} project(s) below ${need} judges`);
  }
}

/** New rows, each judge's in table order, numbered after their live list. */
function newRows(ctx: Ctx): AddRow[] {
  const add: AddRow[] = [];
  for (const j of [...ctx.rows.keys()].sort(cmp)) {
    const mine = [...ctx.rows.get(j)!]
      .filter((p) => ctx.fresh.has(pair(j, p)))
      .map((p) => ctx.project.get(p)!)
      .sort(byTable);
    const base = ctx.basePos.get(j) ?? 0;
    mine.forEach((p, i) => add.push({ attendee_id: j, project_id: p.id, is_anchor: ctx.anchors.has(p.id), position: base + i + 1 }));
  }
  return add;
}

function report(ctx: Ctx): Report {
  const tracks: TrackReport[] = [];
  for (const track of allTracks(ctx)) {
    const tj = ctx.judgesByTrack.get(track) ?? [];
    const tp = ctx.projectsByTrack.get(track) ?? [];
    const loads = tj.map((j) => load(ctx, j));
    const rows = tj.flatMap((j) => [...(ctx.rows.get(j) ?? [])].map((p) => ({ attendee_id: j, project_id: p })));
    const conn = connectivity(tj, rows);
    if (tj.length && tp.length && !conn.connected) {
      ctx.warnings.push(`${track}: judges are split into ${conn.components} groups that share no project; set anchors_per_track to 1 or more`);
    }
    tracks.push({
      track,
      judges: tj.length,
      projects: tp.length,
      min_coverage: tp.length ? Math.min(...tp.map((p) => coverage(ctx, p.id))) : 0,
      mean_load: loads.length ? round2(loads.reduce((a, b) => a + b, 0) / loads.length) : 0,
      max_load: loads.length ? Math.max(...loads) : 0,
      anchors: tp.filter((p) => ctx.anchors.has(p.id)).length,
      connected: conn.connected,
    });
  }
  return { tracks, warnings: ctx.warnings };
}

// ---------- the three solves ----------

/** A fresh plan from the judges who checked in. Live rows are ignored: publishing replaces them. */
export function solveInitial(input: SolverInput): Proposal {
  const ctx = prepare(input);
  if (checkLive(input.live).some((l) => l.scored)) {
    ctx.warnings.push("Scores already exist, so publishing a new initial run will be refused. Use fill or reassign.");
  }
  const cap = ctx.s.max_projects_per_judge;
  for (const track of allTracks(ctx)) {
    const tj = ctx.judgesByTrack.get(track) ?? [];
    const tp = ctx.projectsByTrack.get(track) ?? [];
    if (!warnSize(ctx, track, tj.length, tp.length)) continue;

    // anchors: every judge in the track gets all of them, cap or not
    const anchors = pickAnchors(tp.map((p) => ({ id: p.id, table_number: p.table })), ctx.s.anchors_per_track);
    for (const a of anchors) {
      ctx.anchors.add(a);
      for (const j of tj) give(ctx, j, a);
    }
    if (cap !== null && anchors.length > cap) {
      ctx.warnings.push(`${track}: ${anchors.length} anchors is more than max_projects_per_judge (${cap}); anchors are kept`);
    }

    const need = Math.min(ctx.s.judges_per_project, tj.length);
    warnShort(ctx, track, tj.length);
    warnCap(ctx, track, raiseCoverage(ctx, track, need), need);
    rebalance(ctx, track);
  }
  return { add: newRows(ctx), deactivate: [], report: report(ctx) };
}

/**
 * Late judges and new projects. Judges with no live rows get their track's anchors,
 * then projects up to the track's current mean non-anchor load, fewest judges first.
 * Then any project below judges_per_project gets the lowest-load judges.
 * Never repeats a live pair and never deactivates.
 */
export function solveFill(input: SolverInput): Proposal {
  const ctx = prepare(input);
  const absent = loadLive(ctx, checkLive(input.live));
  if (absent) {
    ctx.warnings.push(`${absent} unscored live assignment(s) belong to judges who aren't checked in and don't count toward coverage. Use Reassign to move them.`);
  }
  for (const track of allTracks(ctx)) {
    const tj = ctx.judgesByTrack.get(track) ?? [];
    const tp = ctx.projectsByTrack.get(track) ?? [];
    if (!warnSize(ctx, track, tj.length, tp.length)) continue;

    // a track that never had anchors (say all its judges came late) gets them now
    if (!tp.some((p) => ctx.anchors.has(p.id)) && ctx.s.anchors_per_track >= 1) {
      const picked = pickAnchors(tp.map((p) => ({ id: p.id, table_number: p.table })), ctx.s.anchors_per_track);
      for (const a of picked) ctx.anchors.add(a);
      ctx.warnings.push(`${track}: had no anchors, so ${picked.length} were picked and given to every judge in the track`);
    }
    const anchors = tp.filter((p) => ctx.anchors.has(p.id)).map((p) => p.id);

    const late = tj.filter((j) => load(ctx, j) === 0);
    const regulars = tj.filter((j) => load(ctx, j) > 0);
    const goal = regulars.length ? Math.round(regulars.reduce((n, j) => n + extra(ctx, j), 0) / regulars.length) : 0;

    for (const a of anchors) for (const j of tj) if (!has(ctx, j, a)) give(ctx, j, a);

    // late judges up to the mean, taking turns, least-covered projects first
    const waiting = new Set(late);
    while (waiting.size) {
      const j = lowest([...waiting], (id) => extra(ctx, id), () => true)!;
      const p = extra(ctx, j) < goal && underCap(ctx, j)
        ? tp.reduce<P | null>((best, q) => (!has(ctx, j, q.id) && (!best || coverage(ctx, q.id) < coverage(ctx, best.id)) ? q : best), null)
        : null;
      if (p) give(ctx, j, p.id);
      else waiting.delete(j);
    }

    const need = Math.min(ctx.s.judges_per_project, tj.length);
    warnShort(ctx, track, tj.length);
    warnCap(ctx, track, raiseCoverage(ctx, track, need), need);
  }
  return { add: newRows(ctx), deactivate: [], report: report(ctx) };
}

/**
 * One judge leaves. Their unscored live rows are deactivated, and each project goes to
 * the lowest-load other judge in its track who doesn't have it. Scored rows stay.
 */
export function solveReassign(input: SolverInput & { attendee_id: string }): Proposal {
  const leaving = input?.attendee_id;
  if (!isId(leaving)) throw new SolverInputError("attendee_id is required to reassign");
  const ctx = prepare(input);
  const live = checkLive(input.live);
  const moving = live.filter((l) => l.attendee_id === leaving && !l.scored);

  // the leaving judge is out of the pool and the report; their scored rows still count
  for (const [track, ids] of ctx.judgesByTrack) ctx.judgesByTrack.set(track, ids.filter((j) => j !== leaving));
  ctx.name.delete(leaving);
  ctx.rows.delete(leaving);
  const gone = new Set(moving.map((l) => l.assignment_id));
  loadLive(ctx, live.filter((l) => !gone.has(l.assignment_id)));
  ctx.rows.delete(leaving);

  if (!moving.length) ctx.warnings.push(`${input.judges.find((j) => j.attendee_id === leaving)?.name || leaving} has no unscored assignments to move`);

  const stuck = new Map<string, string[]>();
  const projects = moving.map((l) => ctx.project.get(l.project_id)).filter((p): p is P => !!p).sort(byTable);
  for (const p of projects) {
    const tj = ctx.judgesByTrack.get(p.track) ?? [];
    const j = lowest(tj, (id) => load(ctx, id), (id) => !has(ctx, id, p.id) && underCap(ctx, id));
    if (j !== null) give(ctx, j, p.id);
    else if (!ctx.anchors.has(p.id)) stuck.set(p.track, [...(stuck.get(p.track) ?? []), p.title]);
  }
  for (const [track, titles] of [...stuck].sort((a, b) => cmp(a[0], b[0]))) {
    const shown = titles.slice(0, 5).join(", ") + (titles.length > 5 ? ", …" : "");
    ctx.warnings.push(`${track}: no other judge can take ${titles.length} project(s): ${shown}`);
  }
  return { add: newRows(ctx), deactivate: moving.map((l) => l.assignment_id).sort(cmp), report: report(ctx) };
}
