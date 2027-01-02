// Seating and judging plan from a Devpost export, with no database.
//
// Runs the same parser (judging-import/devpost.ts) and solver
// (judging-assign/solver.ts) the organizer console uses, on any Devpost
// "Projects data" export, so a past hackathon's export can be tried as is.
//
//   deno run --allow-read --allow-write scripts/judging/plan-from-devpost.ts \
//     --csv export.csv (--judges judges.csv | --judge-count 50) [--out DIR]
//     [--per-project 3] [--anchors 0] [--cap N] [--keep-tables]
//     [--rows 10] [--per-half-row 4] [--hardware-tracks a,b] [--no-solo-hardware]
//
// --judges     CSV with name and track columns (email optional): who checked in.
//              A track is a key ("finance") or a name ("AI/ML").
// --judge-count N   made-up judges instead, spread over the tracks by project count
//              (at least --per-project in each track).
// --keep-tables     keep the export's own Table Number column instead of seating.
//
// Seating (judging-seat/seating.ts) packs teams onto the Price Center West
// Ballroom's tables: --rows rows of --per-half-row tables each side of the
// aisle, 6 seats each, plus the wall tables. Each team gets a spot like "23A".
// Row 1 is the back row by the entry; tables are numbered left to right across
// the whole row, back row first (1 to 8, then 9 to 16).
// --hardware-tracks   treat every team in these tracks as bringing hardware (for
//              exports without the hardware question, like 2026's).
// --no-solo-hardware  don't give hardware teams spare tables of their own.
//
// Writes seating.csv, tables.csv, assignments.csv and judges.csv to --out
// (default ./plan), prints the floor and a summary. Exports hold real teams'
// work: keep --out outside the repo.

import { parseDevpostCsv, parseCsv, trackKeyFor, type ImportRow } from "../../supabase/functions/judging-import/devpost.ts";
import { connectivity, solveInitial, type Judge, type Project } from "../../supabase/functions/judging-assign/solver.ts";
import { seatTeams, type RoomLayout, type SeatingPlan } from "../../supabase/functions/judging-seat/seating.ts";
import { pcWestBallroom } from "../../supabase/functions/judging-seat/layouts/pc-west-ballroom.ts";

type Flags = Record<string, string | boolean>;

function parseFlags(argv: string[]): Flags {
  const out: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`Unexpected argument ${a}`);
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

const int = (v: string | boolean | undefined, name: string, def: number | null, min = 0): number | null => {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new Error(`--${name} must be a whole number of at least ${min}`);
  return n;
};

const q = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(q).join(",")).join("\n") + "\n";

/** Largest-remainder split of `total` judges over tracks by project count, at least `floor` each. */
export function spreadJudges(counts: { key: string; projects: number }[], total: number, floor: number): Map<string, number> {
  const out = new Map(counts.map((c) => [c.key, Math.min(floor, total)]));
  let left = total - [...out.values()].reduce((a, b) => a + b, 0);
  if (left <= 0) return out;
  const all = counts.reduce((a, c) => a + c.projects, 0);
  const want = counts.map((c) => ({ key: c.key, exact: (c.projects / all) * total }));
  // Give each track up to its fair share, then the remainders.
  for (const w of want) {
    const extra = Math.max(0, Math.floor(w.exact) - out.get(w.key)!);
    const give = Math.min(extra, left);
    out.set(w.key, out.get(w.key)! + give);
    left -= give;
  }
  want.sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)));
  for (let i = 0; left > 0; i = (i + 1) % want.length, left--) out.set(want[i].key, out.get(want[i].key)! + 1);
  return out;
}

function readJudges(path: string, tracks: { key: string; name: string }[]): Judge[] {
  const [header, ...rows] = parseCsv(Deno.readTextFileSync(path)).filter((r) => r.some((c) => c.trim() !== ""));
  const col = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name);
  const iName = col("name");
  const iTrack = col("track");
  const iEmail = col("email");
  if (iName < 0 || iTrack < 0) throw new Error("The judges file needs name and track columns.");
  const keys = new Set(tracks.map((t) => t.key));
  return rows.map((r, i) => {
    const track = trackKeyFor(r[iTrack], tracks);
    if (!track || !keys.has(track)) throw new Error(`Judge row ${i + 1} (${r[iName]}): "${r[iTrack]}" isn't one of the export's tracks.`);
    const email = iEmail >= 0 ? r[iEmail]?.trim() : "";
    return { attendee_id: email || `judge-${i + 1}`, name: r[iName].trim(), track };
  });
}

function main() {
  const f = parseFlags(Deno.args);
  if (typeof f.csv !== "string") throw new Error("--csv <Devpost export> is required.");
  const perProject = int(f["per-project"], "per-project", 3, 1)!;
  const anchors = int(f.anchors, "anchors", 0, 0)!;
  const cap = int(f.cap, "cap", null, 1);
  const outDir = typeof f.out === "string" ? f.out : "plan";

  const parsed = parseDevpostCsv(Deno.readTextFileSync(f.csv), { knownTracks: [] });
  const blocking = parsed.problems.filter((p) => p.blocking);
  if (blocking.length > 0) {
    for (const p of blocking) console.error(`row ${p.row} ${p.title}: ${p.message}`);
    throw new Error(`${blocking.length} problem(s) block the import; fix them first.`);
  }
  const tracks = parsed.tracks.map((t) => ({ key: t.key, name: t.name }));
  const zone = new Map(tracks.map((t, i) => [t.key, i]));

  // Seating: the export's own numbers (--keep-tables), or packed onto the room.
  const hardwareTracks = new Set(typeof f["hardware-tracks"] === "string"
    ? f["hardware-tracks"].split(",").map((k) => k.trim()).filter(Boolean) : []);
  for (const k of hardwareTracks) if (!zone.has(k)) throw new Error(`--hardware-tracks: no track ${k} (tracks: ${[...zone.keys()].join(", ")})`);
  const unknownSize = parsed.projects.filter((p) => p.team_size === null).length;
  const teamOf = (p: ImportRow) => ({
    size: p.team_size ?? 4, // unknown: seat for a full team
    hardware: p.hardware ?? hardwareTracks.has(p.track),
  });
  let seating: SeatingPlan | null = null;
  const spotOf = new Map<string, string>();
  const layout = pcWestBallroom({ rows: int(f.rows, "rows", 10, 1)!, perHalfRow: int(f["per-half-row"], "per-half-row", 4, 1)! });
  if (!f["keep-tables"]) {
    seating = seatTeams(
      { tracks: tracks.map((t) => t.key), teams: parsed.projects.map((p) => ({ id: p.devpost_url, track: p.track, ...teamOf(p) })) },
      layout,
      { soloHardware: !f["no-solo-hardware"] },
    );
    for (const a of seating.assignments) spotOf.set(a.team_id, a.spot);
  }
  const projects: (ImportRow & { id: string; table: string })[] = parsed.projects.map((p, i) => ({
    ...p,
    id: p.devpost_url,
    table: f["keep-tables"] ? (p.table_number ?? String(i + 1)) : (spotOf.get(p.devpost_url) ?? "unplaced"),
  }));

  let judges: Judge[];
  if (typeof f.judges === "string") judges = readJudges(f.judges, tracks);
  else {
    const n = int(f["judge-count"], "judge-count", null, 1);
    if (n === null) throw new Error("Give --judges <csv> or --judge-count N.");
    const split = spreadJudges(parsed.tracks, n, perProject);
    judges = [];
    for (const t of tracks) {
      for (let k = 1; k <= split.get(t.key)!; k++) {
        judges.push({ attendee_id: `${t.key}-${k}`, name: `${t.name} judge ${k}`, track: t.key });
      }
    }
  }

  const input = {
    settings: { judges_per_project: perProject, anchors_per_track: anchors, max_projects_per_judge: cap },
    judges,
    projects: projects.map((p): Project => ({ id: p.id, title: p.title, track: p.track, table_number: p.table })),
  };
  const plan = solveInitial(input);

  const byId = new Map(projects.map((p) => [p.id, p]));
  const judgeById = new Map(judges.map((j) => [j.attendee_id, j]));
  const nameOf = new Map(tracks.map((t) => [t.key, t.name]));
  const cover = new Map<string, number>();
  for (const a of plan.add) cover.set(a.project_id, (cover.get(a.project_id) ?? 0) + 1);

  Deno.mkdirSync(outDir, { recursive: true });
  const seatOf = new Map(seating?.assignments.map((a) => [a.team_id, a]) ?? []);
  const bySpot = (a: { table: string }, b: { table: string }) =>
    (parseInt(a.table) || 1e9) - (parseInt(b.table) || 1e9) || a.table.localeCompare(b.table);
  Deno.writeTextFileSync(`${outDir}/seating.csv`, toCsv([
    ["spot", "track", "title", "team_size", "hardware", "where", "judges", "devpost_url"],
    ...[...projects].sort(bySpot).map((p) => {
      const a = seatOf.get(p.id);
      return [p.table, nameOf.get(p.track), p.title, teamOf(p).size, teamOf(p).hardware ? "yes" : "", a?.position ?? "",
        cover.get(p.id) ?? 0, p.devpost_url];
    }),
  ]));
  if (seating) {
    const titleOf = new Map(projects.map((p) => [p.id, p.title]));
    Deno.writeTextFileSync(`${outDir}/tables.csv`, toCsv([
      ["table", "half", "row", "tracks", "seats_used", "seats", "teams"],
      ...seating.tables.map((t) => [t.table, t.half ?? "wall", t.row ?? "", t.tracks.map((k) => nameOf.get(k)).join(" + "),
        t.used, t.seats, t.teams.map((m) => `${t.table}${m.letter} ${titleOf.get(m.team_id)} (${m.size}${m.hardware ? ", hw" : ""})`).join(" | ")]),
    ]));
  }
  const rows = [...plan.add].sort((a, b) =>
    zone.get(judgeById.get(a.attendee_id)!.track)! - zone.get(judgeById.get(b.attendee_id)!.track)! ||
    a.attendee_id.localeCompare(b.attendee_id) || a.position - b.position);
  Deno.writeTextFileSync(`${outDir}/assignments.csv`, toCsv([
    ["judge", "track", "order", "table", "title", "anchor"],
    ...rows.map((a) => {
      const p = byId.get(a.project_id)!;
      const j = judgeById.get(a.attendee_id)!;
      return [j.name, nameOf.get(j.track), a.position, p.table, p.title, a.is_anchor ? "yes" : ""];
    }),
  ]));
  const load = new Map<string, number>();
  for (const a of plan.add) load.set(a.attendee_id, (load.get(a.attendee_id) ?? 0) + 1);
  Deno.writeTextFileSync(`${outDir}/judges.csv`, toCsv([
    ["judge", "track", "projects"],
    ...judges.map((j) => [j.name, nameOf.get(j.track), load.get(j.attendee_id) ?? 0]),
  ]));

  // Summary
  const loads = judges.map((j) => load.get(j.attendee_id) ?? 0);
  const covers = projects.map((p) => cover.get(p.id) ?? 0);
  const conn = connectivity(judges.map((j) => j.attendee_id), plan.add);
  console.log(`${projects.length} projects, ${judges.length} judges, ${tracks.length} tracks; ` +
    `${perProject} judges per project, ${anchors} anchor(s) per track${cap ? `, cap ${cap}` : ""}`);
  console.log(`${plan.add.length} judge-project visits. Projects per judge: min ${Math.min(...loads)}, ` +
    `mean ${(plan.add.length / judges.length).toFixed(1)}, max ${Math.max(...loads)}. ` +
    `Judges per project: min ${Math.min(...covers)}, max ${Math.max(...covers)} (anchors get every judge in the track).`);
  console.log(`Connected within each track: ${plan.report.tracks.every((t) => t.connected) ? "yes" : "NO"} ` +
    `(whole event: ${conn.components} groups, one per track)`);
  console.log("\ntrack                               projects  judges  min judges  projects/judge (mean, max)");
  for (const t of plan.report.tracks) {
    console.log(`${(nameOf.get(t.track) ?? t.track).padEnd(36)}${String(t.projects).padStart(8)}${String(t.judges).padStart(8)}` +
      `${String(t.min_coverage).padStart(12)}      ${t.mean_load.toFixed(1)}, ${t.max_load}`);
  }
  for (const w of plan.report.warnings) console.log(`warning: ${w}`);
  if (seating) printSeating(seating, layout, tracks, unknownSize);
  console.log(`\nWrote ${outDir}/seating.csv${seating ? `, ${outDir}/tables.csv` : ""}, ${outDir}/assignments.csv, ${outDir}/judges.csv`);
}

/** Short labels for the floor map: initials of the track name, unique. */
function trackLabels(tracks: { key: string; name: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const t of tracks) {
    const words = t.name.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter((w) => w && !/^(and|of|the)$/i.test(w));
    let label = words.map((w) => w[0].toUpperCase()).join("").slice(0, 3) || t.key.slice(0, 3).toUpperCase();
    for (let n = 2; used.has(label); n++) label = label.slice(0, 2) + n;
    used.add(label);
    out.set(t.key, label);
  }
  return out;
}

function printSeating(s: SeatingPlan, layout: RoomLayout, tracks: { key: string; name: string }[], unknownSize: number) {
  const label = trackLabels(tracks);
  const nameOf = new Map(tracks.map((t) => [t.key, t.name]));
  const t = s.totals;
  console.log(`\nSEATING  ${t.teams} teams, ${t.people} people on ${t.tables_used} tables ` +
    `(${t.section_tables_used} row tables + ${t.extra_tables_used} wall), ${t.fill_pct}% of those seats filled`);
  console.log(`Tables needed ${t.tables_minimum} (no packing beats ${t.lower_bound}); ${t.shared_tables} shared between neighbouring tracks; ` +
    `${t.spare_tables.length} row tables spare${t.unplaced_teams ? `; ${t.unplaced_teams} teams (${t.unplaced_people} people) DON'T FIT` : ""}`);
  if (unknownSize) console.log(`${unknownSize} teams had no team size: seated as 4.`);
  const h = s.hardware;
  if (h.teams) console.log(`Hardware teams ${h.teams}: ${h.solo} alone at a table, ${h.sharing} sharing; ${h.edge} on an aisle or section end, ${h.row_end} at a row end, ${h.middle} mid-row, ${h.off_section} off their section`);

  console.log("\ntrack                                       half   tables        teams  people  seats");
  for (const sec of s.sections) {
    const range = sec.first_table ? `${sec.first_table}-${sec.last_table}` : "-";
    console.log(`${`${label.get(sec.track)}  ${nameOf.get(sec.track)}`.padEnd(44)}${(sec.half ?? "-").padEnd(7)}` +
      `${range.padEnd(14)}${String(sec.teams).padStart(5)}${String(sec.people).padStart(8)}${String(sec.seats).padStart(7)}`);
  }

  // The floor as on the map: the back wall and row 1 at the top, the stage at the bottom.
  // Each cell is table, track(s), seats used; cells run west to east, so row 1 reads
  // 4 3 2 1 | 41 42 43 44.
  const byTable = new Map(s.tables.map((x) => [x.table, x]));
  const rows = new Map<number, { left: string[]; right: string[] }>();
  const cell = (id: string) => {
    const x = byTable.get(id);
    if (!x) return `${id.padStart(3)} ·      `;
    const tr = x.tracks.map((k) => label.get(k)).join("+");
    return `${id.padStart(3)} ${tr.padEnd(5).slice(0, 5)}${x.used}${x.hardware ? "h" : " "}`;
  };
  for (const t of layout.tables) {
    const r = rows.get(t.row) ?? { left: [], right: [] };
    r[t.half][t.pos] = t.id;
    rows.set(t.row, r);
  }
  console.log(`\nFLOOR (cell: table, track, people seated, h = hardware; · = empty)`);
  const wall = s.tables.filter((x) => x.kind === "extra");
  if (wall.length) console.log(`wall    ${wall.map((x) => `${x.table} ${x.tracks.map((k) => label.get(k)).join("+")} ${x.used}/${x.seats}`).join("   ")}`);
  for (const [r, { left, right }] of [...rows].sort((a, b) => a[0] - b[0])) {
    console.log(`row ${String(r).padStart(2)}  ${left.map(cell).join(" ")}  ‖  ${right.map(cell).join(" ")}`);
  }
  const lastRow = Math.max(...layout.tables.map((t) => t.row));
  const byStage = layout.tables.filter((t) => t.row === lastRow && t.aisle).map((t) => t.id).join(" and ");
  console.log(`        front: Podium (by tables ${byStage}), Tech`);
  for (const w of s.warnings) console.log(`seating warning: ${w}`);
}

if (import.meta.main) {
  try {
    main();
  } catch (e) {
    console.error((e as Error).message);
    Deno.exit(1);
  }
}
