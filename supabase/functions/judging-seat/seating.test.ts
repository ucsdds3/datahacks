import { describe, expect, it } from "vitest";
import {
  extraTeams, halfOrder, isExtraTeamId, packTrack, parseSpot, type RoomLayout, type RoomTable, SeatingInputError,
  type SeatingInput, type SeatingPlan, type SeatingTeam, seatNewTeams, seatTeams, type SpottedTeam, spreadExtraTeams,
  tablePatterns, twoHalfTables,
} from "./seating.ts";
import {
  PC_WEST_BALLROOM, PC_WEST_BALLROOM_10_PER_ROW, pcWestBallroom, ROWS, TABLES_PER_HALF_ROW,
} from "./layouts/pc-west-ballroom.ts";

// ---------- fake data (made up: no real teams) ----------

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

const P = TABLES_PER_HALF_ROW;
const TRACKS = ["track_a", "track_b", "track_c", "track_d", "track_e"];
/** A past event's team-size mix: 41 fours, 26 threes, 25 twos, 17 ones per 109 teams. */
const SIZE_MIX = [...Array(41).fill(4), ...Array(26).fill(3), ...Array(25).fill(2), ...Array(17).fill(1)] as number[];

/** Teams with ids like "track_a-07"; a size written as "4h" is a hardware team. */
const teamsOf = (track: string, sizes: (number | string)[], prefix = track): SeatingTeam[] =>
  sizes.map((s, i) => ({
    id: `${prefix}-${String(i + 1).padStart(2, "0")}`,
    size: typeof s === "number" ? s : Number.parseInt(s),
    track,
    ...(typeof s === "string" && s.endsWith("h") ? { hardware: true } : {}),
  }));
const repeat = <T>(x: T, n: number): T[] => Array(n).fill(x);

const layoutOf = (tables: RoomTable[], extra: RoomLayout["extra_tables"] = []): RoomLayout => ({
  id: "test-room", name: "Test room", tables, extra_tables: extra, landmarks: [],
});
/** Both halves: rows x (perHalfRow + perHalfRow). */
const room = (rows: number, perHalfRow = P, extra: RoomLayout["extra_tables"] = []) =>
  layoutOf(twoHalfTables({ rows, perHalfRow, seats: 6 }), extra);
/** Only a left half, so every track shares one run of tables. */
const leftOnly = (rows: number, perHalfRow = P, extra: RoomLayout["extra_tables"] = []) =>
  layoutOf(twoHalfTables({ rows, perHalfRow, seats: 6 }).filter((t) => t.half === "left"), extra);

/** The DH26-like simulation: 170 teams over 5 tracks (52/40/34/26/18), some with hardware. */
function simInput(seed: number, hardwareRate = 0.12): SeatingInput {
  const r = rng(seed);
  const split = [52, 40, 34, 26, 18];
  const teams = split.flatMap((n, k) =>
    Array.from({ length: n }, (_, i): SeatingTeam => ({
      id: `${TRACKS[k]}-${String(i + 1).padStart(2, "0")}`,
      size: SIZE_MIX[int(r, 0, SIZE_MIX.length - 1)],
      track: TRACKS[k],
      hardware: r() < hardwareRate,
    }))
  );
  return { tracks: TRACKS, teams: shuffle(r, teams) };
}

// ---------- brute force references ----------

type BTeam = { size: number; track: number; hw?: boolean };
type Block = { load: number; n: number; hw: number; tracks: number[] };

/** Every set partition of items into tables that respect the caps; calls visit(blocks) for each. */
function partitions(
  items: BTeam[], seats: number, maxTeams: number, spare: number,
  ok: (b: Block) => boolean, visit: (bs: Block[]) => void,
) {
  const blocks: Block[] = [];
  const cap = (hw: number) => seats - (hw > 0 ? spare : 0);
  const rec = (i: number) => {
    if (i === items.length) return visit(blocks);
    const it = items[i], hw = it.hw ? 1 : 0;
    for (const b of blocks) {
      if (b.load + it.size > cap(b.hw + hw) || b.n + 1 > maxTeams) continue;
      const had = b.tracks.includes(it.track);
      if (!had) b.tracks.push(it.track);
      b.load += it.size; b.n++; b.hw += hw;
      if (ok(b)) rec(i + 1);
      b.load -= it.size; b.n--; b.hw -= hw;
      if (!had) b.tracks.pop();
    }
    if (it.size <= cap(hw)) {
      blocks.push({ load: it.size, n: 1, hw, tracks: [it.track] });
      rec(i + 1);
      blocks.pop();
    }
  };
  rec(0);
}

/** Single track: lexicographic min of (tables, lightest load, tables with 3+ teams). */
function bruteTrack(items: BTeam[], seats: number, maxTeams: number, spare = 1): [number, number, number] {
  let best: [number, number, number] = [Infinity, Infinity, Infinity];
  partitions(items, seats, maxTeams, spare, () => true, (bs) => {
    const key: [number, number, number] = [bs.length, Math.min(...bs.map((b) => b.load)), bs.filter((b) => b.n >= 3).length];
    if (key[0] < best[0] || (key[0] === best[0] && (key[1] < best[1] || (key[1] === best[1] && key[2] < best[2])))) best = key;
  });
  return items.length ? best : [0, 0, 0];
}

/**
 * Tracks in one half: fewest tables when a table may hold teams of at most 2 tracks that
 * are neighbours among the non-empty tracks, with at most one such table per boundary.
 */
function bruteSections(items: BTeam[], seats = 6, maxTeams = 3, spare = 1): number {
  if (!items.length) return 0;
  const present = [...new Set(items.map((t) => t.track))].sort((a, b) => a - b);
  const rank = new Map(present.map((t, i) => [t, i]));
  let best = Infinity;
  const ok = (b: Block) => b.tracks.length === 1 || (b.tracks.length === 2 && Math.abs(rank.get(b.tracks[0])! - rank.get(b.tracks[1])!) === 1);
  partitions(items, seats, maxTeams, spare, ok, (bs) => {
    if (bs.length >= best) return;
    const shared = bs.filter((b) => b.tracks.length === 2).map((b) => Math.min(rank.get(b.tracks[0])!, rank.get(b.tracks[1])!));
    if (new Set(shared).size !== shared.length) return;
    best = bs.length;
  });
  return best;
}

/** The simpler merge rule as a reference: pack each track, then merge end tables greedily. */
function endMergeTables(sizesByTrack: number[][], seats = 6, maxTeams = 3): number {
  const secs = sizesByTrack.filter((s) => s.length).map((s) => packTrack(s, { seatsPerTable: seats, maxTeamsPerTable: maxTeams }).tables);
  let total = secs.reduce((s, t) => s + t.length, 0);
  let usedEnd = false;
  for (let i = 0; i + 1 < secs.length; i++) {
    const a = secs[i][secs[i].length - 1], b = secs[i + 1][0];
    if (!(usedEnd && secs[i].length === 1) && a.load + b.load <= seats && a.sizes.length + b.sizes.length <= maxTeams) {
      total--;
      usedEnd = true;
    } else {
      usedEnd = false;
    }
  }
  return total;
}

// ---------- invariant checks ----------

function checkPlan(input: SeatingInput, layout: RoomLayout, plan: SeatingPlan, o: { maxTeams?: number; seats?: number; spare?: number } = {}) {
  const maxTeams = o.maxTeams ?? 3, seats = o.seats ?? 6, spare = o.spare ?? 1;
  // Every team exactly once, in assignments or unplaced; no team split.
  const ids = [...plan.assignments.map((a) => a.team_id), ...plan.unplaced.map((u) => u.team_id)].sort();
  expect(ids).toEqual(input.teams.map((t) => t.id).sort());
  expect(new Set(ids).size).toBe(ids.length);

  const halves = ["left", "right"] as const;
  const order = halves.map((h) => halfOrder(layout.tables, h));
  const index = new Map(order.flatMap((list) => list.map((t, i) => [t.id, i] as const)));
  const info = new Map(layout.tables.map((t) => [t.id, t]));
  const outer = (id: string) => {
    const t = info.get(id)!;
    const row = layout.tables.filter((x) => x.half === t.half && x.row === t.row).map((x) => x.pos);
    return t.pos === (t.half === "left" ? Math.min(...row) : Math.max(...row));
  };

  for (const t of plan.tables) {
    const cap = t.kind === "section" ? seats : t.seats;
    expect(t.used).toBeLessThanOrEqual(cap);
    // A table with a hardware team is never full.
    expect(t.hardware).toBe(t.teams.some((x) => x.hardware));
    if (t.hardware) expect(t.used, `hardware table ${t.table}`).toBeLessThanOrEqual(cap - spare);
    expect(t.teams.length).toBeLessThanOrEqual(maxTeams);
    expect(t.used).toBe(t.teams.reduce((s, x) => s + x.size, 0));
    t.teams.forEach((x, i) => expect(x.letter).toBe(String.fromCharCode(65 + i)));
    for (let i = 1; i < t.teams.length; i++) expect(t.teams[i - 1].size).toBeGreaterThanOrEqual(t.teams[i].size);
    if (t.kind === "section") {
      expect(t.tracks.length).toBeLessThanOrEqual(2);
      expect(t.shared).toBe(t.tracks.length === 2);
      expect(t.half).toBe(info.get(t.table)!.half);
    }
  }
  for (const a of plan.assignments) expect(a.spot).toBe(`${a.table}${a.letter}`);

  // In each half the used section tables are a prefix of its table-number order.
  for (const h of halves) {
    plan.tables.filter((t) => t.kind === "section" && t.half === h).forEach((t, i) => expect(index.get(t.table)).toBe(i));
  }

  // A track never crosses the aisle: one unbroken run in one half; runs follow zone order.
  const zone = new Map(plan.sections.map((s, i) => [s.track, i]));
  for (const h of halves) {
    const sec = plan.tables.filter((t) => t.kind === "section" && t.half === h);
    const runs = plan.sections.filter((s) => s.tables > 0 && s.half === h);
    for (const s of runs) {
      const idx = sec.map((t, i) => (t.tracks.includes(s.track) ? i : -1)).filter((i) => i >= 0);
      expect(idx[idx.length - 1] - idx[0] + 1).toBe(idx.length);
      expect(s.tables).toBe(idx.length);
      expect(sec[idx[0]].table).toBe(s.first_table);
      expect(sec[idx[idx.length - 1]].table).toBe(s.last_table);
    }
    for (const t of plan.tables.filter((x) => x.kind === "section")) {
      for (const tr of t.tracks) expect(plan.sections[zone.get(tr)!].half).toBe(t.half);
    }
    for (let i = 1; i < runs.length; i++) {
      const prevLast = index.get(runs[i - 1].last_table!)!, first = index.get(runs[i].first_table!)!;
      expect(zone.get(runs[i].track)!).toBeGreaterThan(zone.get(runs[i - 1].track)!);
      expect(first === prevLast || first === prevLast + 1).toBe(true);
      if (first === prevLast) expect(sec[first].tracks).toEqual([runs[i - 1].track, runs[i].track]);
    }
    for (const t of sec.filter((x) => x.shared)) {
      const [a, b] = t.tracks.map((x) => runs.findIndex((s) => s.track === x));
      expect(b).toBe(a + 1);
      expect(runs[a].last_table).toBe(t.table);
      expect(runs[b].first_table).toBe(t.table);
    }
    const report = plan.halves.find((x) => x.half === h)!;
    expect(report.tracks).toEqual(plan.sections.filter((s) => s.half === h).map((s) => s.track));
    expect(report.tables).toBe(order[halves.indexOf(h)].length);
  }

  // Hardware tables take the best spots of their section: aisle, section end, row end, middle.
  if (plan.totals.unplaced_teams === 0 && plan.totals.extra_tables_used === 0) {
    for (const s of plan.sections.filter((x) => x.tables > 0)) {
      const rank = (id: string) => (info.get(id)!.aisle ? 0 : id === s.first_table || id === s.last_table ? 1 : outer(id) ? 2 : 3);
      const own = plan.tables.filter((t) => t.kind === "section" && !t.shared && t.tracks[0] === s.track);
      const hw = own.filter((t) => t.hardware).map((t) => rank(t.table));
      const rest = own.filter((t) => !t.hardware).map((t) => rank(t.table));
      if (hw.length && rest.length) expect(Math.max(...hw), `section ${s.track}`).toBeLessThanOrEqual(Math.min(...rest));
    }
  }
  const hwTeams = input.teams.filter((t) => t.hardware === true).length;
  expect(plan.hardware.teams).toBe(hwTeams);
  expect(plan.hardware.solo + plan.hardware.sharing + plan.hardware.off_section).toBe(hwTeams);
  expect(plan.hardware.edge + plan.hardware.not_edge).toBe(plan.hardware.solo + plan.hardware.sharing);

  expect(plan.totals.people).toBe(input.teams.reduce((s, t) => s + Math.min(4, Math.max(1, Math.round(t.size))), 0));
  expect(plan.totals.lower_bound).toBe(Math.ceil(plan.totals.people / seats));
  expect(plan.totals.tables_minimum).toBeGreaterThanOrEqual(plan.totals.lower_bound);
  expect(plan.totals.tables_minimum).toBeLessThanOrEqual(plan.totals.tables_without_sharing);
  expect(plan.totals.tables_needed).toBeGreaterThanOrEqual(plan.totals.tables_minimum);
  expect(plan.totals.tables_needed).toBe(plan.halves[0].needed + plan.halves[1].needed);
}

// ---------- tests ----------

describe("tablePatterns", () => {
  it("respects the seat cap, the team cap and the hardware spare seat, with no repeats", () => {
    for (const [seats, maxTeams, spare] of [[6, 3, 1], [6, 2, 1], [6, 4, 1], [6, 6, 0], [8, 3, 2], [5, 3, 1]]) {
      const pats = tablePatterns(seats, maxTeams, spare);
      for (const p of pats) {
        expect(p.load).toBeLessThanOrEqual(p.hardwareTeams > 0 ? seats - spare : seats);
        expect(p.teams).toBeLessThanOrEqual(maxTeams);
        expect(p.teams).toBeGreaterThan(0);
        expect(p.sizes.reduce((s, x) => s + x, 0)).toBe(p.load);
        expect(p.hardware.filter(Boolean).length).toBe(p.hardwareTeams);
      }
      const keys = pats.map((p) => p.sizes.map((s, i) => `${s}${p.hardware[i] ? "h" : ""}`).join(","));
      expect(new Set(keys).size).toBe(keys.length);
      // The regular ones are exactly the non-increasing size lists that fit.
      const want = new Set<string>();
      const rec = (list: number[], max: number) => {
        if (list.length) want.add(list.join(","));
        if (list.length === maxTeams) return;
        for (let s = Math.min(max, 4); s >= 1; s--) if (list.reduce((a, b) => a + b, 0) + s <= seats) rec([...list, s], s);
      };
      rec([], 4);
      expect(new Set(pats.filter((p) => p.hardwareTeams === 0).map((p) => p.sizes.join(",")))).toEqual(want);
    }
  });

  it("has the expected tables for 6 seats, 3 teams, 1 spare seat for hardware", () => {
    const pats = tablePatterns(6, 3);
    const regular = pats.filter((p) => p.hardwareTeams === 0).map((p) => p.sizes.join(","));
    // 4 singles, 8 pairs (4+2, 4+1, 3+3, 3+2, 3+1, 2+2, 2+1, 1+1), 7 triples.
    expect(regular.length).toBe(19);
    for (const k of ["4,2", "4,1,1", "3,3", "3,2,1", "2,2,2", "4", "1"]) expect(regular).toContain(k);
    for (const k of ["4,3", "4,4", "3,3,1", "2,2,1,1", "1,1,1,1"]) expect(regular).not.toContain(k);
    const hw = pats.filter((p) => p.hardwareTeams > 0).map((p) => p.sizes.map((s, i) => `${s}${p.hardware[i] ? "h" : ""}`).join(","));
    for (const k of ["4h", "4h,1", "4,1h", "3h,2", "2h,2h,1"]) expect(hw).toContain(k);
    for (const k of ["4h,2", "3h,3", "2h,2,2"]) expect(hw).not.toContain(k);
    expect(tablePatterns(6, 2).some((p) => p.teams === 3)).toBe(false);
    expect(tablePatterns(6, 6).map((p) => p.sizes.join(","))).toContain("1,1,1,1,1,1");
  });
});

describe("packTrack (exact per-track DP)", () => {
  const n = (sizes: (number | { size: number; hardware?: boolean })[], maxTeamsPerTable = 3) =>
    packTrack(sizes, { maxTeamsPerTable }).tables.length;
  const hw = (size: number) => ({ size, hardware: true });

  it("known cases", () => {
    expect(n([4, 2])).toBe(1);
    expect(n([4, 4, 2, 2])).toBe(2);
    expect(n([4, 4, 4])).toBe(3);
    expect(n([3, 3, 3])).toBe(2);
    expect(n(repeat(1, 6), 3)).toBe(2);
    expect(n(repeat(1, 6), 6)).toBe(1);
    expect(n([2, 2, 2])).toBe(1);
    expect(n([])).toBe(0);
  });

  it("known hardware cases: a hardware table is never full", () => {
    expect(n([hw(4), 2])).toBe(2);
    expect(n([hw(4), 1])).toBe(1);
    expect(n([hw(3), 3])).toBe(2);
    expect(n([hw(2), 2, 2])).toBe(2);
    expect(n([hw(1), hw(1), hw(1)])).toBe(1);
    expect(packTrack([hw(2), 2, 2], { hardwareSpareSeats: 0 }).tables.length).toBe(1);
    expect(() => packTrack([hw(4)], { seatsPerTable: 4 })).toThrow(SeatingInputError);
  });

  it("piles spare seats into the last table and the second-lightest goes first", () => {
    // 4,4,3,3,2,2,1: 19 people, 4 tables. Best: [4,2] [4,2] [3,3] [1].
    const out = packTrack([4, 4, 3, 3, 2, 2, 1]);
    expect(out.tables.length).toBe(4);
    expect(out.lightest).toBe(1);
    expect(out.tables[out.tables.length - 1].sizes).toEqual([1]);
    const loads = out.tables.map((t) => t.load);
    expect(loads[0]).toBe([...loads].sort((a, b) => a - b)[1]);
  });

  it("matches brute force on random small tracks (tables, lightest table, crowded tables)", () => {
    const r = rng(7);
    for (let i = 0; i < 400; i++) {
      const items = Array.from({ length: int(r, 1, 8) }, () => ({ size: int(r, 1, 4), hw: r() < 0.3 }));
      const maxTeams = [2, 3, 3, 4][int(r, 0, 3)];
      const seats = [6, 6, 6, 5, 8][int(r, 0, 4)];
      const spare = seats === 5 ? 0 : 1;
      const teams = items.map((t) => ({ size: t.size, hardware: t.hw }));
      const got = packTrack(teams, { seatsPerTable: seats, maxTeamsPerTable: maxTeams, hardwareSpareSeats: spare });
      const want = bruteTrack(items.map((t) => ({ ...t, track: 0 })), seats, maxTeams, spare);
      expect([got.tables.length, got.lightest, got.crowded], `${JSON.stringify(teams)} seats ${seats} max ${maxTeams}`).toEqual(want);
      // The tables hold exactly the input teams and respect the caps.
      const flat = got.tables.flatMap((t) => t.sizes.map((s, j) => `${s}${t.hardware[j] ? "h" : ""}`)).sort();
      expect(flat).toEqual(teams.map((t) => `${t.size}${t.hardware ? "h" : ""}`).sort());
      for (const tb of got.tables) {
        expect(tb.load).toBeLessThanOrEqual(tb.hardware.some(Boolean) ? seats - spare : seats);
        expect(tb.sizes.length).toBeLessThanOrEqual(maxTeams);
      }
      expect(got.crowded).toBe(got.tables.filter((tb) => tb.sizes.length >= 3).length);
    }
  });

  it("rejects bad input", () => {
    expect(() => packTrack([5])).toThrow(SeatingInputError);
    expect(() => packTrack([2], { maxTeamsPerTable: 0 })).toThrow(SeatingInputError);
    expect(() => packTrack([2], { seatsPerTable: 3 })).toThrow(SeatingInputError);
  });
});

describe("room layout: two halves, numbered from the entry", () => {
  // Map view, front (stage) at the bottom; pos 0 is a half's west end:
  //   row 1:   1  2  3  4 |  5  6  7  8
  //   row 2:   9 10 11 12 | 13 14 15 16
  it("pins the 10 x (4 + 4) numbering: 1 to 8 by the entry, 73 to 80 by the stage, left to right", () => {
    const byId = new Map(twoHalfTables({ rows: 10, perHalfRow: 4, seats: 6 }).map((t) => [t.id, t]));
    expect(byId.get("1")).toMatchObject({ half: "left", row: 1, pos: 0, aisle: false });
    expect(byId.get("4")).toMatchObject({ half: "left", row: 1, pos: 3, aisle: true });
    expect(byId.get("5")).toMatchObject({ half: "right", row: 1, pos: 0, aisle: true });
    expect(byId.get("8")).toMatchObject({ half: "right", row: 1, pos: 3, aisle: false });
    expect(byId.get("9")).toMatchObject({ half: "left", row: 2, pos: 0, aisle: false });
    expect(byId.get("16")).toMatchObject({ half: "right", row: 2, pos: 3, aisle: false });
    expect(byId.get("73")).toMatchObject({ half: "left", row: 10, pos: 0, aisle: false });
    expect(byId.get("80")).toMatchObject({ half: "right", row: 10, pos: 3, aisle: false });
  });

  for (const [rows, perHalfRow] of [[ROWS, P], [ROWS, 5], [ROWS, 3], [3, 1], [1, 2]]) {
    it(`numbers ${rows} rows x (${perHalfRow} + ${perHalfRow}) left to right, back row first`, () => {
      const tables = twoHalfTables({ rows, perHalfRow, seats: 6 });
      expect(tables.map((t) => t.id)).toEqual(Array.from({ length: 2 * rows * perHalfRow }, (_, i) => String(i + 1)));
      const col = (t: RoomTable) => (t.half === "left" ? 0 : perHalfRow) + t.pos;
      for (let row = 1; row <= rows; row++) {
        const first = (row - 1) * 2 * perHalfRow + 1;
        const line = tables.filter((t) => t.row === row).sort((a, b) => col(a) - col(b));
        expect(line.map((t) => t.id)).toEqual(Array.from({ length: 2 * perHalfRow }, (_, k) => String(first + k)));
        // The two aisle tables are the middle two of the row.
        expect(line.filter((t) => t.aisle).map((t) => t.id)).toEqual([String(first + perHalfRow - 1), String(first + perHalfRow)]);
      }
      // Each half is walked in table-number order, whatever order the layout lists them in.
      for (const half of ["left", "right"] as const) {
        const want = tables.filter((t) => t.half === half).map((t) => t.id);
        expect(halfOrder(shuffle(rng(rows * 13 + perHalfRow), tables), half).map((t) => t.id)).toEqual(want);
      }
    });
  }

  it("the default ballroom: 10 rows x (4 + 4) = 80 six-seat tables, wall tables and landmarks", () => {
    const t = PC_WEST_BALLROOM.tables;
    expect(t.length).toBe(2 * ROWS * P);
    expect(t.length).toBe(80);
    expect(t.every((x) => x.seats === 6)).toBe(true);
    const byId = new Map(t.map((x) => [x.id, x]));
    expect(byId.get("1")).toMatchObject({ half: "left", row: 1, pos: 0, aisle: false });
    expect(byId.get(String(P + 1))).toMatchObject({ half: "right", row: 1, pos: 0, aisle: true });
    expect(byId.get(String(2 * P + 1))).toMatchObject({ half: "left", row: 2, pos: 0, aisle: false });
    expect(PC_WEST_BALLROOM.extra_tables.map((x) => x.id)).toEqual(["W1", "W2", "W3", "W4", "W5", "W6", "W7", "W8"]);
    expect(PC_WEST_BALLROOM.extra_tables.every((x) => x.seats === 2 && x.side === "top")).toBe(true);
    const names = PC_WEST_BALLROOM.landmarks.map((l) => l.name);
    for (const name of ["Check In", "Podium", "Tech", "Aisle"]) expect(names).toContain(name);
    const podium = PC_WEST_BALLROOM.landmarks.find((l) => l.name === "Podium")!;
    expect(podium.side).toBe("bottom");
    expect(podium.note).toContain("row 10");
    expect(podium.note).toContain("tables 76 and 77");
  });

  it("the 10-per-row preset: 1 to 10 in the back row", () => {
    const byId = new Map(PC_WEST_BALLROOM_10_PER_ROW.tables.map((x) => [x.id, x]));
    expect(PC_WEST_BALLROOM_10_PER_ROW.tables.length).toBe(100);
    expect(byId.get("5")).toMatchObject({ half: "left", row: 1, pos: 4, aisle: true });
    expect(byId.get("6")).toMatchObject({ half: "right", row: 1, pos: 0, aisle: true });
    expect(byId.get("11")).toMatchObject({ half: "left", row: 2, pos: 0, aisle: false });
    expect(PC_WEST_BALLROOM_10_PER_ROW.landmarks.find((l) => l.name === "Podium")!.note).toContain("tables 95 and 96");
    expect(pcWestBallroom({ rows: 12, perHalfRow: 3 }).tables.length).toBe(72);
  });

  it("seats the first section from table 1, and each half from its first table in row 1", () => {
    const input = simInput(7);
    const plan = seatTeams(input, PC_WEST_BALLROOM);
    checkPlan(input, PC_WEST_BALLROOM, plan);
    expect(plan.sections[0].first_table).toBe("1");
    expect(plan.tables[0]).toMatchObject({ table: "1", half: "left", row: 1 });
    const right = plan.sections.filter((s) => s.half === "right" && s.tables > 0);
    expect(right.length).toBeGreaterThan(0);
    expect(right[0].first_table).toBe(String(P + 1));
    // Sections run back to front: each one starts at or after the previous one's last table.
    for (const half of ["left", "right"] as const) {
      const runs = plan.sections.filter((s) => s.half === half && s.tables > 0);
      for (let i = 1; i < runs.length; i++) {
        expect(Number(runs[i].first_table)).toBeGreaterThanOrEqual(Number(runs[i - 1].last_table));
      }
    }
    // One small track: the left half's first row, then on into its second row.
    const one = seatTeams({ tracks: ["track_a"], teams: teamsOf("track_a", repeat(3, 2 * (P + 2))) }, PC_WEST_BALLROOM);
    expect(one.sections[0]).toMatchObject({ half: "left", first_table: "1", last_table: String(2 * P + 2), tables: P + 2 });
    expect(one.tables.map((t) => t.table)).toEqual(Array.from({ length: P + 2 }, (_, i) => String(i < P ? i + 1 : i + P + 1)));
  });
});

describe("seatTeams: sections, halves and boundaries", () => {
  it("matches brute force in one half (exact minimum, one shared table per boundary at most)", () => {
    const r = rng(11);
    const layout = leftOnly(10);
    for (let i = 0; i < 250; i++) {
      const nTracks = int(r, 1, 4);
      const items: BTeam[] = Array.from({ length: int(r, 1, 8) }, () => ({ size: int(r, 1, 4), track: int(r, 0, nTracks - 1), hw: r() < 0.2 }));
      const maxTeams = [2, 3, 3][int(r, 0, 2)];
      const input: SeatingInput = {
        tracks: TRACKS.slice(0, nTracks),
        teams: items.map((t, k) => ({ id: `t${k}`, size: t.size, track: TRACKS[t.track], hardware: t.hw })),
      };
      const plan = seatTeams(input, layout, { maxTeamsPerTable: maxTeams, soloHardware: false });
      checkPlan(input, layout, plan, { maxTeams });
      expect(plan.totals.tables_minimum, JSON.stringify(items)).toBe(bruteSections(items, 6, maxTeams));
      expect(plan.totals.tables_needed).toBe(plan.totals.tables_minimum);
      if (!items.some((t) => t.hw)) {
        const byTrack = TRACKS.slice(0, nTracks).map((_, k) => items.filter((t) => t.track === k).map((t) => t.size));
        expect(plan.totals.tables_minimum).toBeLessThanOrEqual(endMergeTables(byTrack, 6, maxTeams));
      }
    }
  });

  it("splits tracks over the halves like a brute-force search (fewest tables that don't fit, then fewest tables)", () => {
    const r = rng(23);
    for (let i = 0; i < 120; i++) {
      const nTracks = int(r, 1, 4);
      const items: BTeam[] = Array.from({ length: int(r, 1, 7) }, () => ({ size: int(r, 1, 4), track: int(r, 0, nTracks - 1), hw: r() < 0.15 }));
      const cap = int(r, 1, 3);
      const layout = room(1, cap);
      const input: SeatingInput = {
        tracks: TRACKS.slice(0, nTracks),
        teams: items.map((t, k) => ({ id: `t${k}`, size: t.size, track: TRACKS[t.track], hardware: t.hw })),
      };
      const plan = seatTeams(input, layout, { soloHardware: false });
      checkPlan(input, layout, plan);
      let best = [Infinity, Infinity];
      for (let mask = 0; mask < 1 << nTracks; mask++) {
        const left = bruteSections(items.filter((t) => mask & (1 << t.track)));
        const right = bruteSections(items.filter((t) => !(mask & (1 << t.track))));
        const key = [Math.max(0, left - cap) + Math.max(0, right - cap), left + right];
        if (key[0] < best[0] || (key[0] === best[0] && key[1] < best[1])) best = key;
      }
      const overflow = plan.halves.reduce((s, h) => s + Math.max(0, h.needed - h.tables), 0);
      expect([overflow, plan.totals.tables_minimum], JSON.stringify({ items, cap })).toEqual(best);
    }
  });

  it("finds a feasible split when no split at one point in zone order fits", () => {
    // Halves of 3P tables. Tracks need 2P, 2P, P, P full tables: only {a,c}/{b,d} or {a,d}/{b,c} fit.
    const full = (k: number) => repeat(3, 2 * k);
    const input: SeatingInput = {
      tracks: TRACKS.slice(0, 4),
      teams: [...teamsOf("track_a", full(2 * P)), ...teamsOf("track_b", full(2 * P)), ...teamsOf("track_c", full(P)), ...teamsOf("track_d", full(P))],
    };
    const layout = room(3);
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    expect(plan.halves.map((h) => h.tracks)).toEqual([["track_a", "track_c"], ["track_b", "track_d"]]);
    expect(plan.halves.map((h) => h.needed)).toEqual([3 * P, 3 * P]);
    expect(plan.unplaced).toEqual([]);
    expect(plan.totals.spare_tables).toEqual([]);
  });

  it("balances the halves", () => {
    const full = (k: number) => repeat(3, 2 * k);
    const input: SeatingInput = {
      tracks: TRACKS.slice(0, 4),
      teams: [...teamsOf("track_a", full(6)), ...teamsOf("track_b", full(2)), ...teamsOf("track_c", full(2)), ...teamsOf("track_d", full(2))],
    };
    const layout = room(5);
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    expect(plan.halves.map((h) => h.needed)).toEqual([6, 6]);
    expect(plan.halves[0].tracks).toEqual(["track_a"]);
  });

  it("merges a boundary when it fits, and not with shareBoundaries off", () => {
    const input: SeatingInput = {
      tracks: ["track_a", "track_b"],
      teams: [...teamsOf("track_a", [4, 4, 2, 4]), ...teamsOf("track_b", [2, 3, 3])],
    };
    const layout = leftOnly(2);
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    // a: [4,2] [4] [4] -> b: [3,3] [2]; a lone 4 and the 2 share a table.
    expect(plan.totals.tables_needed).toBe(4);
    expect(plan.totals.shared_tables).toBe(1);
    const shared = plan.tables.find((t) => t.shared)!;
    expect(shared.tracks).toEqual(["track_a", "track_b"]);
    expect(shared.teams.map((t) => t.size)).toEqual([4, 2]);
    expect(plan.sections[0].last_table).toBe(shared.table);
    expect(plan.sections[1].first_table).toBe(shared.table);
    expect(plan.sections[0].shared_tables).toEqual([shared.table]);

    const apart = seatTeams(input, layout, { shareBoundaries: false });
    checkPlan(input, layout, apart);
    expect(apart.totals.tables_needed).toBe(5);
    expect(apart.totals.shared_tables).toBe(0);
    expect(apart.tables.every((t) => t.tracks.length === 1)).toBe(true);
    expect(plan.totals.tables_without_sharing).toBe(5);
  });

  it("shares only between neighbours in the same half", () => {
    // With a lone 4 in a and a lone 2 in b, sharing needs them side by side in one half.
    const input: SeatingInput = {
      tracks: ["track_a", "track_b"],
      teams: [...teamsOf("track_a", [4, 4, 2, 4]), ...teamsOf("track_b", [2, 3, 3])],
    };
    const layout = room(1, 2); // 2 tables per half: the tracks can't share a half
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    expect(plan.totals.shared_tables).toBe(0);
    expect(plan.sections.map((s) => s.half).sort()).toEqual(["left", "right"]);
  });

  it("never mixes more than 2 tracks, even when 3 would fit on one table", () => {
    const input: SeatingInput = {
      tracks: ["track_a", "track_b", "track_c"],
      teams: [...teamsOf("track_a", [4]), ...teamsOf("track_b", [1]), ...teamsOf("track_c", [1])],
    };
    const layout = leftOnly(1);
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    expect(plan.totals.tables_needed).toBe(2);
    expect(Math.max(...plan.tables.map((t) => t.tracks.length))).toBe(2);
  });

  it("does not share a table when it saves nothing", () => {
    const input: SeatingInput = {
      tracks: ["track_a", "track_b"],
      teams: [...teamsOf("track_a", [4, 2, 3, 3]), ...teamsOf("track_b", [2, 2, 2])],
    };
    const plan = seatTeams(input, leftOnly(1));
    expect(plan.totals.tables_needed).toBe(3);
    expect(plan.totals.shared_tables).toBe(0);
  });

  it("orders a section: second-lightest first, lightest last", () => {
    const input: SeatingInput = { tracks: ["track_a"], teams: teamsOf("track_a", [4, 4, 3, 3, 2, 2, 1, 3]) };
    const layout = leftOnly(2);
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    const loads = plan.tables.map((t) => t.used);
    const sorted = [...loads].sort((a, b) => a - b);
    expect(loads[loads.length - 1]).toBe(sorted[0]);
    expect(loads[0]).toBe(sorted[1]);
  });

  it("hands out equal teams in id order and letters biggest first", () => {
    const input: SeatingInput = {
      tracks: ["track_a"],
      teams: ["z-team", "a-team", "m-team", "b-team"].map((id) => ({ id, size: 2, track: "track_a" }))
        .concat([{ id: "q-team", size: 4, track: "track_a" }]),
    };
    const layout = leftOnly(1);
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    const order = plan.assignments.filter((a) => a.size === 2).map((a) => a.team_id);
    expect(order).toEqual(["a-team", "b-team", "m-team", "z-team"]);
    const withFour = plan.tables.find((t) => t.teams.some((x) => x.size === 4))!;
    expect(withFour.teams[0]).toMatchObject({ team_id: "q-team", letter: "A" });
  });

  it("is deterministic and ignores input order", () => {
    const input = simInput(3);
    const a = seatTeams(input, PC_WEST_BALLROOM_10_PER_ROW);
    const b = seatTeams({ tracks: [...input.tracks], teams: shuffle(rng(99), input.teams) }, PC_WEST_BALLROOM_10_PER_ROW);
    expect(b).toEqual(a);
  });

  it("keeps empty tracks as empty sections and appends unknown tracks with a warning", () => {
    const input: SeatingInput = {
      tracks: ["track_a", "track_b", "track_c"],
      teams: [...teamsOf("track_a", [4, 2]), ...teamsOf("track_c", [3, 3]), ...teamsOf("track_x", [2])],
    };
    const layout = room(2);
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    expect(plan.sections.map((s) => s.track)).toEqual(["track_a", "track_b", "track_c", "track_x"]);
    expect(plan.sections[1]).toMatchObject({ half: null, first_table: null, last_table: null, tables: 0, teams: 0 });
    expect(plan.warnings.some((w) => w.includes("track_x"))).toBe(true);
  });

  it("clamps sizes outside 1-4 and reports them", () => {
    const input: SeatingInput = {
      tracks: ["track_a"],
      teams: [
        { id: "t1", size: 0, track: "track_a" },
        { id: "t2", size: 7, track: "track_a" },
        { id: "t3", size: 2.6, track: "track_a" },
        { id: "t4", size: Number.NaN, track: "track_a" },
        { id: "t5", size: 2, track: "track_a" },
      ],
    };
    const plan = seatTeams(input, room(2));
    expect(plan.size_adjusted).toEqual([
      { team_id: "t1", given: 0, used: 1 },
      { team_id: "t2", given: 7, used: 4 },
      { team_id: "t3", given: 2.6, used: 3 },
      { team_id: "t4", given: Number.NaN, used: 1 },
    ]);
    expect(plan.assignments.find((a) => a.team_id === "t2")!.size).toBe(4);
    expect(plan.totals.people).toBe(1 + 4 + 3 + 1 + 2);
    expect(plan.warnings.some((w) => w.includes("clamped"))).toBe(true);
  });

  it("rejects bad input", () => {
    const layout = room(1);
    const bad = (input: unknown, l: RoomLayout = layout, o = {}) => () => seatTeams(input as SeatingInput, l, o);
    expect(bad({ tracks: ["a"], teams: [{ id: "x", size: 2, track: "a" }, { id: "x", size: 3, track: "a" }] })).toThrow(SeatingInputError);
    expect(bad({ tracks: ["a"], teams: [{ id: "", size: 2, track: "a" }] })).toThrow(SeatingInputError);
    expect(bad({ tracks: ["a"], teams: [] }, layout, { maxTeamsPerTable: 0 })).toThrow(SeatingInputError);
    expect(bad({ tracks: ["a"], teams: [] }, layout, { seatsPerTable: 7 })).toThrow(SeatingInputError);
    expect(bad({ tracks: ["a"], teams: [] }, layout, { hardwareSpareSeats: -1 })).toThrow(SeatingInputError);
    expect(bad({ tracks: ["a"], teams: [] }, { ...layout, extra_tables: [{ id: "1", seats: 2 }] })).toThrow(SeatingInputError);
    expect(bad({ tracks: ["a"], teams: [] }, { ...layout, tables: [...layout.tables, { ...layout.tables[0], id: "dup-cell" }] })).toThrow(SeatingInputError);
    expect(bad(null)).toThrow(SeatingInputError);
  });
});

describe("seatTeams: hardware teams", () => {
  it("puts hardware tables on aisle tables first, then section ends, then row ends", () => {
    // One track filling two rows of the left half: 2P-4 full tables and four lone hardware 4s.
    const regular = repeat(3, 2 * (2 * P - 4));
    const layout = leftOnly(ROWS);
    // Two rows, two hardware tables: both take the rows' aisle tables (the left half's last in each row).
    const two = seatTeams({ tracks: ["track_a"], teams: teamsOf("track_a", [...repeat(3, 2 * (2 * P - 2)), "4h", "4h"]) }, layout, { soloHardware: false });
    expect(two.assignments.filter((a) => a.hardware).map((a) => [a.position, a.table])).toEqual([["aisle", String(P)], ["aisle", String(3 * P)]]);

    const input: SeatingInput = { tracks: ["track_a"], teams: teamsOf("track_a", [...regular, "4h", "4h", "4h", "4h"]) };
    const plan = seatTeams(input, layout, { soloHardware: false });
    checkPlan(input, layout, plan);
    expect(plan.totals.tables_needed).toBe(2 * P);
    const spots = plan.assignments.filter((a) => a.hardware);
    expect(spots.map((a) => a.position).sort()).toEqual(["aisle", "aisle", "row_end", "section_end"]);
    // Aisle tables of rows 1 and 2, the section's first table (row 1's wall end), then row 2's wall end.
    expect(spots.map((a) => a.table).sort((a, b) => Number(a) - Number(b))).toEqual(["1", String(P), String(2 * P + 1), String(3 * P)]);
    const at = (table: string) => spots.find((a) => a.table === table)!.position;
    expect([at(String(P)), at(String(3 * P)), at("1"), at(String(2 * P + 1))]).toEqual(["aisle", "aisle", "section_end", "row_end"]);
    expect(plan.hardware).toMatchObject({ teams: 4, aisle: 2, section_end: 1, row_end: 1, middle: 0, edge: 3, not_edge: 1 });
  });

  it("keeps a spare seat at every hardware table, including extra tables", () => {
    const r = rng(31);
    for (let i = 0; i < 40; i++) {
      const input = simInput(100 + i, 0.4);
      input.teams = input.teams.slice(0, int(r, 20, 90));
      const layout = room(int(r, 2, 6), int(r, 2, 5), [{ id: "W1", seats: 2 }, { id: "W2", seats: 3 }, { id: "W3", seats: 6 }]);
      const plan = seatTeams(input, layout);
      checkPlan(input, layout, plan);
    }
  });

  it("gives hardware teams their own table when spare tables allow, biggest first", () => {
    // Min packing: [4,1h] [3,2h] = 2 tables. Each solo costs a table: [2h] leaves [4,1h] [3].
    const input: SeatingInput = { tracks: ["track_a"], teams: teamsOf("track_a", [4, "1h", 3, "2h"]) };
    const exact = (n: number) => layoutOf(twoHalfTables({ rows: 1, perHalfRow: n, seats: 6 }).filter((t) => t.half === "left"));

    const tight = seatTeams(input, exact(2));
    checkPlan(input, exact(2), tight);
    expect(tight.hardware.solo).toBe(0);
    expect(tight.totals.tables_needed).toBe(2);
    expect(tight.warnings.some((w) => w.includes("0 of 2 hardware teams"))).toBe(true);

    const one = seatTeams(input, exact(3));
    checkPlan(input, exact(3), one);
    expect(one.hardware.solo).toBe(1);
    expect(one.totals).toMatchObject({ tables_needed: 3, tables_minimum: 2 });
    const alone = one.tables.find((t) => t.hardware && t.teams.length === 1)!;
    expect(alone.teams[0]).toMatchObject({ size: 2, hardware: true });

    const roomy = seatTeams(input, room(ROWS));
    checkPlan(input, room(ROWS), roomy);
    expect(roomy.hardware.solo).toBe(2);
    expect(roomy.hardware.sharing).toBe(0);
    expect(roomy.warnings.some((w) => w.includes("to themselves"))).toBe(false);

    const off = seatTeams(input, room(ROWS), { soloHardware: false });
    expect(off.hardware.solo).toBe(0);
    expect(off.totals.tables_needed).toBe(2);
  });
});

describe("seatTeams: overflow", () => {
  it("sends teams past a half's last table to extra tables by best fit, then to unplaced", () => {
    // One table per half. a: [4,2] [4,2]; b: [3,3] [4].
    const layout = room(1, 1, [{ id: "W1", seats: 2, estimate: true }, { id: "W2", seats: 3 }]);
    const input: SeatingInput = {
      tracks: ["track_a", "track_b"],
      teams: [...teamsOf("track_a", [4, 2, 4, 2]), ...teamsOf("track_b", [3, 3, 4])],
    };
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    expect(plan.halves.map((h) => [h.tracks, h.needed])).toEqual([[["track_a"], 2], [["track_b"], 2]]);
    expect(plan.totals.section_tables_used).toBe(2);
    expect(plan.totals.spare_tables).toEqual([]);
    expect(plan.assignments.filter((a) => a.extra).map((a) => [a.table, a.size, a.position])).toEqual([["W1", 2, "extra"]]);
    expect(plan.unplaced.map((u) => u.size)).toEqual([4, 4]);
    expect(plan.totals.unplaced_people).toBe(8);
    expect(plan.warnings.some((w) => w.includes("no table"))).toBe(true);
    expect(plan.warnings.some((w) => w.includes("estimates") && w.includes("W1"))).toBe(true);
  });

  it("best fit picks the tightest extra table and keeps the team cap", () => {
    const layout = leftOnly(1, 2, [{ id: "W1", seats: 6 }, { id: "W2", seats: 2 }, { id: "W3", seats: 2 }]);
    const input: SeatingInput = {
      tracks: ["track_a", "track_b"],
      teams: [...teamsOf("track_a", [4, 2, 4, 2]), ...teamsOf("track_b", [2, 1, 1, 1, 1])],
    };
    const plan = seatTeams(input, layout, { shareBoundaries: false });
    checkPlan(input, layout, plan);
    const at = (id: string) => plan.tables.find((t) => t.table === id)?.teams.map((t) => t.size) ?? [];
    expect(at("W2")).toEqual([2]);
    expect(at("W3")).toEqual([1, 1]);
    expect(at("W1")).toEqual([1, 1]);
    expect(plan.unplaced).toEqual([]);
  });

  it("hardware teams keep a spare seat at extra tables too", () => {
    const layout = leftOnly(1, 1, [{ id: "W1", seats: 2 }, { id: "W2", seats: 3 }]);
    const input: SeatingInput = { tracks: ["track_a", "track_b"], teams: [...teamsOf("track_a", [3, 3]), ...teamsOf("track_b", ["2h", "1h"])] };
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    const at = (id: string) => plan.tables.find((t) => t.table === id)!.teams.map((t) => `${t.size}${t.hardware ? "h" : ""}`);
    expect(at("W2")).toEqual(["2h"]);
    expect(at("W1")).toEqual(["1h"]);
    expect(plan.hardware.off_section).toBe(2);
  });

  it("a track bigger than a half overflows instead of crossing the aisle", () => {
    const layout = room(2);
    const input: SeatingInput = {
      tracks: ["track_a", "track_b"],
      teams: [...teamsOf("track_a", repeat(3, 2 * (2 * P + 1))), ...teamsOf("track_b", [4])],
    };
    const plan = seatTeams(input, layout);
    checkPlan(input, layout, plan);
    expect(plan.halves.map((h) => [h.tracks, h.needed])).toEqual([[["track_a"], 2 * P + 1], [["track_b"], 1]]);
    expect(plan.tables.filter((t) => t.half === "right").every((t) => t.tracks.join() === "track_b")).toBe(true);
    expect(plan.unplaced.map((u) => u.track)).toEqual(["track_a", "track_a"]);
    expect(plan.warnings.some((w) => w.includes("can't cross the aisle"))).toBe(true);
    expect(plan.warnings.some((w) => w.startsWith("Too big for one half") && w.includes("track_a"))).toBe(true);
  });

  it("reports spare section tables at the end of each half", () => {
    const input: SeatingInput = { tracks: ["track_a"], teams: teamsOf("track_a", [4, 2, 3]) };
    const plan = seatTeams(input, PC_WEST_BALLROOM);
    const n = ROWS * P;
    expect(plan.totals.tables_needed).toBe(2);
    expect(plan.halves.map((h) => h.spare)).toEqual([n - 2, n]);
    expect(plan.totals.spare_tables.length).toBe(2 * n - 2);
    expect(plan.totals.spare_tables[0]).toBe("3");
    expect(plan.totals.spare_tables).toContain(String(n + 1));
    expect(plan.totals.spare_tables[2 * n - 3]).toBe(String(2 * n));
    expect(plan.totals.fill_pct).toBe(75);
  });
});

describe("performance", () => {
  it("170 teams over 5 tracks (52/40/34/26/18), 12% hardware, in under 1 s", () => {
    const input = simInput(1);
    for (const layout of [PC_WEST_BALLROOM, PC_WEST_BALLROOM_10_PER_ROW]) {
      const start = performance.now();
      const plan = seatTeams(input, layout);
      const ms = performance.now() - start;
      checkPlan(input, layout, plan);
      const t = plan.totals, hw = plan.hardware;
      console.log(
        `${layout.id} (${layout.tables.length} tables): 170 teams, ${t.people} people, ${hw.teams} hardware -> ` +
          `${t.tables_minimum} tables minimum (lower bound ${t.lower_bound}, gap ${t.gap}; ${t.tables_without_sharing} without sharing), ` +
          `${t.tables_needed} with solo hardware; halves ${plan.halves.map((h) => `${h.needed}/${h.tables} [${h.tracks.join(",")}]`).join(" | ")}; ` +
          `hardware solo ${hw.solo}, sharing ${hw.sharing}, edge ${hw.edge}, not edge ${hw.not_edge}, off section ${hw.off_section}; ` +
          `${t.extra_tables_used} wall tables, ${t.unplaced_teams} unplaced; ${ms.toFixed(0)} ms`,
      );
      expect(ms).toBeLessThan(1000);
    }
  });

  it("170 teams without hardware: exact sharing beats merging end tables", () => {
    const input = simInput(1, 0);
    const layout = leftOnly(40);
    const start = performance.now();
    const plan = seatTeams(input, layout);
    const ms = performance.now() - start;
    checkPlan(input, layout, plan);
    const byTrack = TRACKS.map((tr) => input.teams.filter((t) => t.track === tr).map((t) => t.size));
    const endMerge = endMergeTables(byTrack);
    console.log(
      `170 teams in one run of tables: ${plan.totals.tables_minimum} tables (lower bound ${plan.totals.lower_bound}; ` +
        `${plan.totals.tables_without_sharing} per track alone, ${endMerge} merging end tables); ${ms.toFixed(0)} ms`,
    );
    expect(plan.totals.tables_minimum).toBeLessThanOrEqual(endMerge);
    expect(ms).toBeLessThan(1000);
  });

  it("30% hardware teams still plans in under 2 s", () => {
    const input = simInput(1, 0.3);
    const start = performance.now();
    const plan = seatTeams(input, PC_WEST_BALLROOM_10_PER_ROW);
    const ms = performance.now() - start;
    checkPlan(input, PC_WEST_BALLROOM_10_PER_ROW, plan);
    expect(plan.warnings.some((w) => w.includes("in parts"))).toBe(false);
    console.log(`30% hardware: ${plan.totals.tables_minimum} tables minimum, ${plan.hardware.solo} solo hardware; ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(2000);
  });

  it("a single 240-team track still packs quickly", () => {
    const r = rng(5);
    const input: SeatingInput = {
      tracks: ["track_a"],
      teams: teamsOf("track_a", Array.from({ length: 240 }, () => SIZE_MIX[int(r, 0, SIZE_MIX.length - 1)])),
    };
    const layout = leftOnly(40);
    const start = performance.now();
    const plan = seatTeams(input, layout);
    const ms = performance.now() - start;
    checkPlan(input, layout, plan);
    console.log(`240 teams in one track: ${plan.totals.tables_needed} tables (lower bound ${plan.totals.lower_bound}); ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(5000);
  });
});

describe("extra teams for a what-if preview", () => {
  it("spreads them over the tracks in proportion to their team counts (largest remainder)", () => {
    const counts: [string, number][] = [["a", 52], ["b", 40], ["c", 34], ["d", 26], ["e", 18]];
    expect(spreadExtraTeams(10, counts)).toEqual([["a", 3], ["b", 2], ["c", 2], ["d", 2], ["e", 1]]);
    expect(spreadExtraTeams(1, [["a", 5], ["b", 5]])).toEqual([["a", 1]]);
    expect(spreadExtraTeams(3, [["a", 0], ["b", 9]])).toEqual([["b", 3]]);
  });

  it("spreads evenly when no track has teams, and gives nothing for 0 or no tracks", () => {
    expect(spreadExtraTeams(4, [["a", 0], ["b", 0], ["c", 0]])).toEqual([["a", 2], ["b", 1], ["c", 1]]);
    expect(spreadExtraTeams(0, [["a", 3]])).toEqual([]);
    expect(spreadExtraTeams(5, [])).toEqual([]);
  });

  it("makes placeholder teams of 4 that can't be mistaken for projects", () => {
    const xs = extraTeams(3, ["a", "b"], [{ track: "a" }, { track: "a" }, { track: "b" }]);
    expect(xs).toEqual([
      { id: "extra-001", track: "a", size: 4, hardware: false },
      { id: "extra-002", track: "a", size: 4, hardware: false },
      { id: "extra-003", track: "b", size: 4, hardware: false },
    ]);
    expect(xs.every((x) => isExtraTeamId(x.id))).toBe(true);
    expect(isExtraTeamId("3f1c2a9e-0000-4000-8000-000000000001")).toBe(false);
    expect(extraTeams(2, [], []).map((x) => x.track)).toEqual(["extra", "extra"]);
  });

  it("a preview with extra teams says whether they fit, and seats them as placeholders", () => {
    // One team of 4 per six-seat table: 50 teams + 10 extra fit in 80 tables, + 40 don't.
    const teams = [...teamsOf("track_a", repeat(4, 30)), ...teamsOf("track_b", repeat(4, 20))];
    const fits = seatTeams({ tracks: ["track_a", "track_b"], teams: [...teams, ...extraTeams(10, ["track_a", "track_b"], teams)] }, PC_WEST_BALLROOM);
    expect(fits.unplaced).toEqual([]);
    expect(fits.assignments.filter((a) => isExtraTeamId(a.team_id)).length).toBe(10);
    const over = seatTeams({ tracks: ["track_a", "track_b"], teams: [...teams, ...extraTeams(40, ["track_a", "track_b"], teams)] }, PC_WEST_BALLROOM);
    expect(over.unplaced.length).toBeGreaterThan(0);
  });
});

describe("seatNewTeams: seat late projects without moving anyone", () => {
  // 2 rows x (2 + 2), left to right, back row first: map view, stage at the bottom,
  //   row 1:  1 2 | 3 4
  //   row 2:  5 6 | 7 8
  const small = () => room(2, 2);
  const seatedAt = (id: string, track: string, spot: string, size = 4, more: Partial<SpottedTeam> = {}): SpottedTeam =>
    ({ id, track, spot, size, ...more });
  const base = () => [
    seatedAt("a1", "a", "1A", 4), seatedAt("a2", "a", "1B", 2), seatedAt("a3", "a", "2A", 4),
    seatedAt("b1", "b", "3A", 4), seatedAt("b2", "b", "3B", 1),
  ];

  it("reads spots: table number and letter, wall tables, and plain numbers", () => {
    expect(parseSpot("23A")).toEqual({ table: "23", letter: "A" });
    expect(parseSpot(" 07b ")).toEqual({ table: "7", letter: "B" });
    expect(parseSpot("12")).toEqual({ table: "12", letter: "" });
    expect(parseSpot("W3B")).toEqual({ table: "W3", letter: "B" });
    expect(parseSpot("Front")).toBeNull();
    expect(parseSpot("0A")).toBeNull();
    expect(parseSpot(null)).toBeNull();
  });

  it("takes an empty table next to the track's section, in its half", () => {
    const plan = seatNewTeams({ tracks: ["a", "b"], seated: base(), teams: [{ id: "n1", track: "a", size: 3 }, { id: "n2", track: "b", size: 2 }] }, small());
    expect(plan.placements.map((p) => [p.team_id, p.spot, p.reason, p.new_table])).toEqual([
      ["n2", "4A", "empty_near_track", true],
      ["n1", "5A", "empty_near_track", true],
    ]);
    expect(plan.tables).toEqual(["4", "5"]);
    expect(plan.unplaced).toEqual([]);
    expect(plan.totals).toMatchObject({ teams: 2, placed: 2, tables_before: 3, tables_after: 5, empty_tables: 3 });
  });

  it("prefers an empty table inside the section over one past its end", () => {
    // Track a at 1 and 6 (left half), tables 2 and 5 empty: 2 is inside the run.
    const seated = [seatedAt("a1", "a", "1A"), seatedAt("a2", "a", "6A"), seatedAt("b1", "b", "3A")];
    const plan = seatNewTeams({ tracks: ["a", "b"], seated, teams: [{ id: "n1", track: "a", size: 4 }] }, small());
    expect(plan.placements[0].spot).toBe("2A");
  });

  it("goes to the other half only when its own half has no empty table", () => {
    const seated = [seatedAt("a1", "a", "1A"), seatedAt("a2", "a", "2A"), seatedAt("a3", "a", "5A"), seatedAt("a4", "a", "6A"), seatedAt("b1", "b", "3A")];
    const plan = seatNewTeams({ tracks: ["a", "b"], seated, teams: [{ id: "n1", track: "a", size: 4 }] }, small());
    expect(plan.placements[0]).toMatchObject({ spot: "4A", reason: "empty_near_track" });
  });

  it("with no empty table: the tightest table that has the track, then any table with room", () => {
    const full = [
      seatedAt("a1", "a", "1A", 4), seatedAt("a2", "a", "2A", 3), seatedAt("a3", "a", "5A", 4), seatedAt("a4", "a", "6A", 4),
      seatedAt("b1", "b", "3A", 3), seatedAt("b2", "b", "4A", 4), seatedAt("b3", "b", "7A", 4), seatedAt("b4", "b", "8A", 4),
    ];
    const plan = seatNewTeams({ tracks: ["a", "b"], seated: full, teams: [{ id: "n1", track: "a", size: 2 }, { id: "n2", track: "a", size: 3 }] }, small());
    // n2 (3 people) first: only table 2 or 3 have 3 free seats; 2 has the track.
    // n1 (2 people): the a tables 1, 5, 6 have 2 free; the tightest, then table order.
    expect(plan.placements.map((p) => [p.team_id, p.spot, p.reason])).toEqual([
      ["n1", "1B", "with_track"],
      ["n2", "2B", "with_track"],
    ]);
    const other = seatNewTeams({ tracks: ["a", "b"], seated: full, teams: [{ id: "n3", track: "b", size: 3 }, { id: "n4", track: "b", size: 3 }] }, small());
    expect(other.placements.map((p) => [p.team_id, p.spot, p.reason])).toEqual([
      ["n4", "2B", "free_seats"],
      ["n3", "3B", "with_track"],
    ]);
  });

  it("a track with no seated teams takes free seats first, then an empty table", () => {
    const plan = seatNewTeams({ tracks: ["a", "b", "c"], seated: base(), teams: [{ id: "c1", track: "c", size: 2 }] }, small());
    // Tables 1 and 3 have room for 2; table 1 is left at 6/6 with a1 + a2, so 3 (5 used) can't; 2 has 4 used.
    expect(plan.placements[0]).toMatchObject({ spot: "2B", reason: "free_seats", new_table: false });
    const big = seatNewTeams({ tracks: ["a", "b", "c"], seated: base(), teams: [{ id: "c1", track: "c", size: 4 }] }, small());
    expect(big.placements[0]).toMatchObject({ spot: "5A", reason: "empty", new_table: true });
  });

  it("a hardware team takes an empty table, and keeps a spare seat if it must share", () => {
    const plan = seatNewTeams({ tracks: ["a", "b"], seated: base(), teams: [{ id: "h1", track: "b", size: 2, hardware: true }] }, small());
    expect(plan.placements[0]).toMatchObject({ spot: "4A", reason: "hardware_empty" });
    const packed = [
      seatedAt("a1", "a", "1A", 4), seatedAt("a2", "a", "2A", 4), seatedAt("a3", "a", "5A", 4), seatedAt("a4", "a", "6A", 3),
      seatedAt("b1", "b", "3A", 4), seatedAt("b2", "b", "4A", 4), seatedAt("b3", "b", "7A", 4), seatedAt("b4", "b", "8A", 4),
    ];
    // 2 people + a spare seat: only table 4 (3 used) has 3 free.
    const shared = seatNewTeams({ tracks: ["a", "b"], seated: packed, teams: [{ id: "h2", track: "b", size: 2, hardware: true }] }, small());
    expect(shared.placements[0]).toMatchObject({ spot: "6B", reason: "free_seats" });
    // A table that already has a hardware team keeps its spare seat for a new team too.
    const hwTable = packed.map((t) => (t.id === "a4" ? { ...t, hardware: true } : t));
    const none = seatNewTeams({ tracks: ["a", "b"], seated: hwTable, teams: [{ id: "n9", track: "a", size: 3 }] }, small());
    expect(none.unplaced.map((u) => u.team_id)).toEqual(["n9"]);
  });

  it("gives the first letter no project at the table uses, withdrawn ones included", () => {
    const seated = [
      seatedAt("a1", "a", "1A", 2), seatedAt("gone", "a", "1B", 2, { active: false }), seatedAt("a2", "a", "2A", 4),
      seatedAt("a3", "a", "5A", 4), seatedAt("a4", "a", "6A", 4), seatedAt("b1", "b", "3A", 4), seatedAt("b2", "b", "4A", 4),
      seatedAt("b3", "b", "7A", 4), seatedAt("b4", "b", "8A", 4),
    ];
    const plan = seatNewTeams({ tracks: ["a", "b"], seated, teams: [{ id: "n1", track: "a", size: 4 }] }, small());
    // The withdrawn team's seats are free, its letter isn't.
    expect(plan.placements[0].spot).toBe("1C");
  });

  it("keeps the team cap: at most 3 teams at a table", () => {
    const seated = [seatedAt("a1", "a", "1A", 1), seatedAt("a2", "a", "1B", 1), seatedAt("a3", "a", "1C", 1)];
    const layout = leftOnly(1, 1);
    const plan = seatNewTeams({ tracks: ["a"], seated, teams: [{ id: "n1", track: "a", size: 1 }] }, layout);
    expect(plan.unplaced.map((u) => u.team_id)).toEqual(["n1"]);
    expect(plan.warnings.join(" ")).toMatch(/1 team \(1 people\) has no table/);
  });

  it("seats the biggest teams first, so a 4 isn't left without a table", () => {
    const seated = [
      seatedAt("a1", "a", "1A", 4), seatedAt("a2", "a", "2A", 4), seatedAt("a3", "a", "5A", 4),
      seatedAt("b1", "b", "3A", 4), seatedAt("b2", "b", "4A", 4), seatedAt("b3", "b", "7A", 4), seatedAt("b4", "b", "8A", 4),
    ];
    const plan = seatNewTeams({ tracks: ["a", "b"], seated, teams: [{ id: "s1", track: "a", size: 1 }, { id: "f1", track: "a", size: 4 }] }, small());
    expect(plan.placements.map((p) => [p.team_id, p.spot])).toEqual([["s1", "1B"], ["f1", "6A"]]);
  });

  it("counts an unknown or odd size as given (clamped to 1-4), and is the same for any input order", () => {
    const teams = [{ id: "n1", track: "a", size: 9 }, { id: "n2", track: "b", size: 2 }, { id: "n3", track: "a", size: 1 }];
    const one = seatNewTeams({ tracks: ["a", "b"], seated: base(), teams }, small());
    const two = seatNewTeams({ tracks: ["a", "b"], seated: [...base()].reverse(), teams: [...teams].reverse() }, small());
    expect(two).toEqual(one);
    expect(one.size_adjusted).toEqual([{ team_id: "n1", given: 9, used: 4 }]);
  });

  it("keeps spots outside the room and says so; ignores names that aren't spots", () => {
    const seated = [...base(), seatedAt("far", "a", "95A"), seatedAt("named", "a", "Front desk"), seatedAt("wall", "a", "W2A")];
    const plan = seatNewTeams({ tracks: ["a", "b"], seated, teams: [{ id: "n1", track: "a", size: 2 }] }, small());
    expect(plan.placements[0].spot).toBe("5A");
    expect(plan.warnings).toContain("Spots outside this room were kept as they are: 95A.");
  });

  it("refuses bad input", () => {
    expect(() => seatNewTeams({ tracks: [], seated: [], teams: [{ id: "", track: "a", size: 2 }] }, small())).toThrow(SeatingInputError);
    expect(() => seatNewTeams({ tracks: [], seated: base(), teams: [{ id: "a1", track: "a", size: 2 }] }, small())).toThrow(/twice/);
    expect(() => seatNewTeams(null as unknown as Parameters<typeof seatNewTeams>[0], small())).toThrow(SeatingInputError);
  });

  it("on a real-size plan: seats late teams on free seats, and nobody else moves", () => {
    // A DH26-size event (120 teams), with 4 of them imported after seating.
    const input = { ...simInput(7), teams: simInput(7).teams.slice(0, 120) };
    const late = new Set(input.teams.filter((_, i) => i % 30 === 3).map((t) => t.id));
    const first = seatTeams({ tracks: input.tracks, teams: input.teams.filter((t) => !late.has(t.id)) }, PC_WEST_BALLROOM);
    expect(first.unplaced).toEqual([]);
    const seated = first.assignments.map((a): SpottedTeam => ({ id: a.team_id, track: a.track, size: a.size, hardware: a.hardware, spot: a.spot }));
    const plan = seatNewTeams({ tracks: input.tracks, seated, teams: input.teams.filter((t) => late.has(t.id)) }, PC_WEST_BALLROOM);
    expect(plan.unplaced).toEqual([]);
    expect(plan.placements.map((p) => p.team_id).sort()).toEqual([...late].sort());
    // Every spot is new and unique, and no table is over its seats or team cap.
    const spots = [...seated.map((s) => s.spot), ...plan.placements.map((p) => p.spot)];
    expect(new Set(spots).size).toBe(spots.length);
    const load = new Map<string, { people: number; teams: number; hw: boolean }>();
    for (const s of [...seated, ...plan.placements.map((p) => ({ ...p, id: p.team_id }))]) {
      const t = parseSpot(s.spot)!.table;
      const l = load.get(t) ?? { people: 0, teams: 0, hw: false };
      load.set(t, { people: l.people + (s.size ?? 4), teams: l.teams + 1, hw: l.hw || s.hardware === true });
    }
    for (const l of load.values()) {
      expect(l.teams).toBeLessThanOrEqual(3);
      expect(l.people).toBeLessThanOrEqual(l.hw ? 5 : 6);
    }
  });
});
