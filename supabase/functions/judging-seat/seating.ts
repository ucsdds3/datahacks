// Judging table seating: packs teams onto tables, one unbroken section of the room per track.
//
// Plain TypeScript with no Deno, Node or npm imports, so vitest tests it as is and an
// edge function can import it later.
//
//   seatTeams(input, layout, options) -> SeatingPlan
//
// The room has two halves split by a center aisle, with the stage at the front by the
// aisle. Row 1 is the back row, by the entry. Tables are numbered in reading order on the floor plan:
// left to right across the whole row (both halves), back row first, so row 1 is 1 to
// 2 * perHalfRow. Each half is walked in table-number order: back row first, west to
// east within a row. A track's section is an unbroken run of that walk in one half, and
// sections follow zone order from the back to the front; a track never crosses the aisle.
//
// How a plan is made:
//  1. Each track is packed exactly. A DP over the counts of 8 team types (sizes 4, 3, 2, 1,
//     each with or without hardware) finds the fewest tables, then the smallest load on the
//     lightest table (so spare seats pile into one table), then the fewest tables with 3 or
//     more teams. A team never splits, no table holds more than seatsPerTable people or
//     maxTeamsPerTable teams, and a table with a hardware team keeps hardwareSpareSeats
//     seats empty.
//  2. Boundaries (shareBoundaries, default on). Where two neighbouring tracks of the same
//     half meet, one table may hold teams of both. A DP over each half's tracks picks what
//     each side gives to that shared table, so each half uses the exact minimum with at
//     most one shared table per boundary. A shared table is used only when it saves one.
//  3. Halves. Every split of the tracks into the two halves (zone order kept in each) is
//     scored: fewest tables that don't fit, then fewest tables, then the most even spare
//     tables, then earlier tracks in the left half. Over 12 tracks only splits at one
//     point in zone order are tried.
//  4. Hardware (soloHardware, default on). While everything still fits, hardware teams get
//     a table to themselves, biggest first.
//  5. Placement. Within a section: [table shared with the previous track], own tables,
//     [table shared with the next track]. Hardware tables take the best spots first:
//     aisle tables, then the section's first/last table, then the wall end of a row, then
//     the middle. The other tables go in order: second-lightest, the rest heaviest first,
//     lightest. Teams past a half's last table go to the extra tables by best fit;
//     anything still left is unplaced, with a warning.
//
// Same input, same output: equal teams are taken in id order, and nothing depends on the
// order of input.teams.

// ---------- types ----------

export type SeatingTeam = { id: string; size: number; track: string; hardware?: boolean };
/** tracks is the zone order (the event's track list). */
export type SeatingInput = { tracks: string[]; teams: SeatingTeam[] };

export type Half = "left" | "right";
export type RoomSide = "top" | "bottom" | "left" | "right" | "center";
/**
 * A section table. row counts from 1 at the back (the row by the entry). pos is
 * physical: 0 is the west end of the half's row, the highest pos its east end. aisle marks
 * the table next to the center aisle (the left half's east end, the right half's west end).
 */
export type RoomTable = { id: string; half: Half; row: number; pos: number; seats: number; aisle: boolean };
/** A table outside the sections (wall tables). estimate = seat count still to confirm. */
export type ExtraTable = { id: string; seats: number; side?: RoomSide; pos?: number; estimate?: boolean };
export type Landmark = { name: string; side: RoomSide; note?: string };
export type RoomLayout = {
  id: string;
  name: string;
  /** Section tables, any order. Each half is walked in table-number order (halfOrder). */
  tables: RoomTable[];
  extra_tables: ExtraTable[];
  landmarks: Landmark[];
  notes?: string[];
};

export type SeatingOptions = {
  /** Default 3, so judges can find teams by letter A/B/C. */
  maxTeamsPerTable?: number;
  /** Let one table hold teams of two neighbouring tracks in the same half. Default true. */
  shareBoundaries?: boolean;
  /** People to seat per section table. Default: the smallest section table's seats (6 if none). */
  seatsPerTable?: number;
  /** Empty seats a table with a hardware team keeps. Default 1. */
  hardwareSpareSeats?: number;
  /** Give hardware teams their own table while spare tables allow. Default true. */
  soloHardware?: boolean;
};

/** Where a team sits: an aisle table, the first/last table of its section, the wall end of a row, the middle, or an extra table. */
export type SpotKind = "aisle" | "section_end" | "row_end" | "middle" | "extra";
export type SeatAssignment = {
  team_id: string;
  track: string;
  size: number;
  hardware: boolean;
  table: string;
  letter: string;
  /** table + letter, e.g. "23A". */
  spot: string;
  /** true when the team sits at an extra (wall) table instead of its section. */
  extra: boolean;
  position: SpotKind;
};
export type TableTeam = { team_id: string; track: string; size: number; hardware: boolean; letter: string };
export type TableReport = {
  table: string;
  kind: "section" | "extra";
  half: Half | null;
  row: number | null;
  pos: number | null;
  aisle: boolean;
  /** Zone order. Two tracks means a shared boundary table. */
  tracks: string[];
  shared: boolean;
  /** Holds a hardware team (so it keeps spare seats). */
  hardware: boolean;
  /** Letter order: biggest team first. */
  teams: TableTeam[];
  used: number;
  seats: number;
};
/** A track's run of section tables. Teams that overflowed to extra tables or unplaced are not counted here. */
export type SectionReport = {
  track: string;
  half: Half | null;
  first_table: string | null;
  last_table: string | null;
  tables: number;
  teams: number;
  people: number;
  /** Seats of the section's tables; a shared table counts for both of its tracks. */
  seats: number;
  shared_tables: string[];
  hardware_teams: number;
};
export type HalfReport = {
  half: Half;
  /** Section tables in this half. */
  tables: number;
  /** Tables the half's sections need (can exceed tables when the room is short). */
  needed: number;
  spare: number;
  /** Zone order, back to front. */
  tracks: string[];
};
export type HardwareReport = {
  teams: number;
  /** Alone at a section table. */
  solo: number;
  /** At a section table with other teams. */
  sharing: number;
  aisle: number;
  section_end: number;
  row_end: number;
  middle: number;
  /** aisle + section_end. */
  edge: number;
  /** row_end + middle. */
  not_edge: number;
  /** At an extra table or unplaced. */
  off_section: number;
};
export type UnplacedTeam = { team_id: string; track: string; size: number; hardware: boolean };
export type SizeAdjustment = { team_id: string; given: unknown; used: number };
export type SeatingTotals = {
  teams: number;
  people: number;
  /** Tables with at least one team (section + extra). */
  tables_used: number;
  section_tables_used: number;
  extra_tables_used: number;
  /** Seats of the tables used. */
  seats: number;
  /** People seated / seats of the tables used, in percent (one decimal). */
  fill_pct: number;
  /** Section tables the plan needs, solo hardware tables included. */
  tables_needed: number;
  /** Section tables the plan would need without solo hardware tables. */
  tables_minimum: number;
  /** tables_minimum with shareBoundaries off. */
  tables_without_sharing: number;
  shared_tables: number;
  /** ceil(people / seats per table): no packing can beat it. */
  lower_bound: number;
  /** tables_minimum - lower_bound. */
  gap: number;
  /** Section tables left empty: the end of each half, left half first. */
  spare_tables: string[];
  unplaced_teams: number;
  unplaced_people: number;
};
export type SeatingPlan = {
  /** Seated teams in table order (left half, right half, extra tables), then letter. */
  assignments: SeatAssignment[];
  /** One per track, in zone order. */
  sections: SectionReport[];
  halves: HalfReport[];
  /** Tables with at least one team, in the same order as assignments. */
  tables: TableReport[];
  unplaced: UnplacedTeam[];
  hardware: HardwareReport;
  warnings: string[];
  size_adjusted: SizeAdjustment[];
  totals: SeatingTotals;
  settings: {
    seats_per_table: number;
    max_teams_per_table: number;
    share_boundaries: boolean;
    hardware_spare_seats: number;
    solo_hardware: boolean;
  };
};

export class SeatingInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeatingInputError";
  }
}

// ---------- team types and table patterns ----------

/** Team types: regular sizes 4, 3, 2, 1, then hardware sizes 4, 3, 2, 1. */
const NT = 8;
const TYPE_SIZE = [4, 3, 2, 1, 4, 3, 2, 1];
const TYPE_HW = [false, false, false, false, true, true, true, true];
const typeOf = (size: number, hardware: boolean) => (hardware ? 4 : 0) + 4 - size;

/** One way to fill a table. counts is by team type; sizes and hardware run biggest team first. */
export type TablePattern = {
  counts: number[];
  sizes: number[];
  hardware: boolean[];
  load: number;
  teams: number;
  hardwareTeams: number;
};

/** A table with this many teams counts as crowded for the third tie-break. */
const CROWDED = 3;
/**
 * Above this many DP states a track is packed in parts. A state takes 4 bytes, so the cap
 * is about 32 MB. A 52-team track with 30% hardware teams is about 5.5M states.
 */
const MAX_STATES = 8_000_000;
/** Above this many tracks, halves are split at one point in zone order only. */
const MAX_SPLIT_TRACKS = 12;
const INF = 0x3fffffff;

function makePattern(counts: number[]): TablePattern {
  const items: [number, boolean][] = [];
  counts.forEach((n, t) => {
    for (let k = 0; k < n; k++) items.push([TYPE_SIZE[t], TYPE_HW[t]]);
  });
  items.sort((a, b) => b[0] - a[0] || Number(b[1]) - Number(a[1]));
  return {
    counts,
    sizes: items.map((i) => i[0]),
    hardware: items.map((i) => i[1]),
    load: items.reduce((s, i) => s + i[0], 0),
    teams: items.length,
    hardwareTeams: items.filter((i) => i[1]).length,
  };
}

/** Fullest first, then fewer teams, then fewer hardware teams, then bigger teams first. */
function byPattern(p: TablePattern, q: TablePattern): number {
  if (q.load !== p.load) return q.load - p.load;
  if (p.teams !== q.teams) return p.teams - q.teams;
  if (p.hardwareTeams !== q.hardwareTeams) return p.hardwareTeams - q.hardwareTeams;
  for (let t = 0; t < NT; t++) if (p.counts[t] !== q.counts[t]) return q.counts[t] - p.counts[t];
  return 0;
}

/**
 * Every way to fill one table: multisets of team sizes {4,3,2,1} with sum <= seats and at
 * most maxTeams teams, with any of them marked hardware. A table with a hardware team
 * holds at most seats - hardwareSpareSeats people.
 */
export function tablePatterns(seats: number, maxTeams: number, hardwareSpareSeats = 1): TablePattern[] {
  const out: TablePattern[] = [];
  for (let a = 0; a <= maxTeams && 4 * a <= seats; a++) {
    for (let b = 0; a + b <= maxTeams && 4 * a + 3 * b <= seats; b++) {
      for (let c = 0; a + b + c <= maxTeams && 4 * a + 3 * b + 2 * c <= seats; c++) {
        for (let d = 0; a + b + c + d <= maxTeams && 4 * a + 3 * b + 2 * c + d <= seats; d++) {
          if (a + b + c + d === 0) continue;
          const load = 4 * a + 3 * b + 2 * c + d;
          for (let ha = 0; ha <= a; ha++) {
            for (let hb = 0; hb <= b; hb++) {
              for (let hc = 0; hc <= c; hc++) {
                for (let hd = 0; hd <= d; hd++) {
                  if (ha + hb + hc + hd > 0 && load > seats - hardwareSpareSeats) continue;
                  out.push(makePattern([a - ha, b - hb, c - hc, d - hd, ha, hb, hc, hd]));
                }
              }
            }
          }
        }
      }
    }
  }
  return out.sort(byPattern);
}

// ---------- exact packing of one track ----------

type Score = { tables: number; lightest: number; crowded: number };

interface Packer {
  readonly full: number[];
  /** false when the track was too big for one DP and was packed in parts. */
  readonly exact: boolean;
  /** Best (tables, lightest, crowded) for any c <= full. */
  score(c: number[]): Score;
  /** The tables of that best packing, lightest first. */
  pack(c: number[]): TablePattern[];
}

const states = (c: number[]) => c.reduce((s, x) => s * (x + 1), 1);
const fitsIn = (p: number[], c: number[]) => p.every((x, t) => x <= c[t]);
const minus = (c: number[], p: number[]) => c.map((x, t) => x - p[t]);
const same = (a: number[], b: number[]) => a.every((x, t) => x === b[t]);
const NONE = new Array(NT).fill(0) as number[];

/**
 * Bottom-up DP over every sub-state of full, indexed in mixed radix so that s - pattern
 * always has a smaller index. T[s] = fewest tables; K[s] = fewest crowded tables among
 * packings with T[s] tables. Each state only branches on tables holding one team of its
 * first present type (in the order with the fewest patterns), which is enough: that team
 * sits at some table in every packing.
 *
 * The lightest-table tie-break needs no table of its own: in any packing with T[s] tables
 * the lightest table p leaves a rest that also uses the fewest tables, so the smallest
 * lightest load is min load(p) over patterns p with T[s - p] = T[s] - 1. Every table of
 * such a packing weighs at least that much, so the fewest crowded tables given that
 * lightest load is min over those p of crowded(p) + K[s - p]. All three criteria are exact.
 */
class ExactPacker implements Packer {
  readonly exact = true;
  private readonly pats: TablePattern[];
  private readonly stride: number[];
  private readonly offsets: number[];
  private readonly crowd: number[];
  private readonly T: Uint16Array;
  private readonly K: Uint16Array;

  constructor(readonly full: number[], allPats: TablePattern[]) {
    const pats = allPats.filter((p) => fitsIn(p.counts, full));
    this.pats = pats;
    const stride = new Array(NT).fill(1) as number[];
    for (let d = NT - 2; d >= 0; d--) stride[d] = stride[d + 1] * (full[d + 1] + 1);
    this.stride = stride;
    const total = stride[0] * (full[0] + 1);
    const offsets = pats.map((p) => p.counts.reduce((s, x, t) => s + x * stride[t], 0));
    const crowd = pats.map((p) => (p.teams >= CROWDED ? 1 : 0));
    this.offsets = offsets;
    this.crowd = crowd;

    // Branch order: present types, fewest patterns first.
    const present = [...Array(NT).keys()].filter((t) => full[t] > 0);
    const holding = (t: number) => pats.map((_, j) => j).filter((j) => pats[j].counts[t] > 0);
    const order = present.sort((a, b) => holding(a).length - holding(b).length || a - b);
    const byType = [...Array(NT).keys()].map(holding);
    const nzDims = pats.map((p) => p.counts.map((x, t) => (x > 0 ? t : -1)).filter((t) => t >= 0));
    const nzNeed = pats.map((p, j) => nzDims[j].map((t) => p.counts[t]));

    const T = new Uint16Array(total), K = new Uint16Array(total);
    const c = new Array(NT).fill(0) as number[];
    for (let idx = 1; idx < total; idx++) {
      for (let d = NT - 1; d >= 0; d--) {
        if (c[d] < full[d]) { c[d]++; break; }
        c[d] = 0;
      }
      let first = 0;
      for (let q = 0; q < order.length; q++) {
        if (c[order[q]] > 0) { first = order[q]; break; }
      }
      const list = byType[first];
      let bestT = 0xffff, bestK = 0xffff;
      for (let q = 0; q < list.length; q++) {
        const j = list[q], dims = nzDims[j], need = nzNeed[j];
        let ok = true;
        for (let e = 0; e < dims.length; e++) {
          if (need[e] > c[dims[e]]) { ok = false; break; }
        }
        if (!ok) continue;
        const r = idx - offsets[j];
        const t = T[r] + 1, k = K[r] + crowd[j];
        if (t < bestT || (t === bestT && k < bestK)) { bestT = t; bestK = k; }
      }
      T[idx] = bestT;
      K[idx] = bestK;
    }
    this.T = T;
    this.K = K;
  }

  private index(c: number[]): number {
    let idx = 0;
    for (let t = 0; t < NT; t++) idx += c[t] * this.stride[t];
    return idx;
  }

  /** The lightest table of the best packing of c, or -1 for no teams. */
  private lightestPattern(c: number[]): number {
    const idx = this.index(c), t = this.T[idx];
    if (t === 0) return -1;
    let best = -1, bestLoad = Infinity, bestK = Infinity;
    for (let j = 0; j < this.pats.length; j++) {
      const p = this.pats[j];
      if (!fitsIn(p.counts, c)) continue;
      const r = idx - this.offsets[j];
      if (this.T[r] !== t - 1) continue;
      const k = this.crowd[j] + this.K[r];
      if (p.load < bestLoad || (p.load === bestLoad && k < bestK)) { best = j; bestLoad = p.load; bestK = k; }
    }
    return best;
  }

  score(c: number[]): Score {
    const j = this.lightestPattern(c);
    if (j < 0) return { tables: 0, lightest: 0, crowded: 0 };
    const idx = this.index(c);
    return { tables: this.T[idx], lightest: this.pats[j].load, crowded: this.crowd[j] + this.K[idx - this.offsets[j]] };
  }

  pack(c: number[]): TablePattern[] {
    const first = this.lightestPattern(c);
    if (first < 0) return [];
    const out = [this.pats[first]];
    let cur = minus(c, this.pats[first].counts);
    let idx = this.index(cur);
    while (this.T[idx] > 0) {
      const t = this.T[idx], k = this.K[idx];
      let next = -1;
      for (let j = 0; j < this.pats.length && next < 0; j++) {
        if (!fitsIn(this.pats[j].counts, cur)) continue;
        const r = idx - this.offsets[j];
        if (this.T[r] === t - 1 && this.crowd[j] + this.K[r] === k) next = j;
      }
      out.push(this.pats[next]);
      cur = minus(cur, this.pats[next].counts);
      idx -= this.offsets[next];
    }
    return out;
  }
}

/**
 * A track too big for one DP: its type counts are split into parts, each packed exactly.
 * Any c <= full is split the same way (each part takes what it can), so the result is a
 * valid packing but may use a few more tables than the minimum.
 */
class ChunkedPacker implements Packer {
  readonly exact = false;
  private readonly parts: ExactPacker[];

  constructor(readonly full: number[], pats: TablePattern[], n: number) {
    this.parts = Array.from({ length: n }, (_, j) => {
      const counts = full.map((x) => Math.floor(x / n) + (j < x % n ? 1 : 0));
      return new ExactPacker(counts, pats);
    });
  }

  private split(c: number[]): number[][] {
    const rest = [...c];
    return this.parts.map((p) =>
      p.full.map((x, t) => {
        const mine = Math.min(x, rest[t]);
        rest[t] -= mine;
        return mine;
      })
    );
  }

  score(c: number[]): Score {
    const cs = this.split(c);
    const s = this.parts.map((p, j) => p.score(cs[j])).filter((x) => x.tables > 0);
    return {
      tables: s.reduce((t, x) => t + x.tables, 0),
      lightest: s.length ? Math.min(...s.map((x) => x.lightest)) : 0,
      crowded: s.reduce((t, x) => t + x.crowded, 0),
    };
  }

  pack(c: number[]): TablePattern[] {
    const cs = this.split(c);
    return this.parts.flatMap((p, j) => p.pack(cs[j])).sort((p, q) => p.load - q.load);
  }
}

function makePacker(full: number[], pats: TablePattern[]): Packer {
  if (states(full) <= MAX_STATES) return new ExactPacker(full, pats);
  let n = 2;
  while (states(full.map((x) => Math.ceil(x / n))) > MAX_STATES) n++;
  return new ChunkedPacker(full, pats, n);
}

/** Order regular tables within a section: second-lightest, the rest heaviest first, lightest. */
function sectionOrder(tables: TablePattern[]): TablePattern[] {
  const sorted = [...tables].sort(byPattern);
  if (sorted.length < 2) return sorted;
  const n = sorted.length;
  return [sorted[n - 2], ...sorted.slice(0, n - 2), sorted[n - 1]];
}

function packOptions(options: { seatsPerTable?: number; maxTeamsPerTable?: number; hardwareSpareSeats?: number }) {
  const seats = options.seatsPerTable ?? 6;
  const maxTeams = options.maxTeamsPerTable ?? 3;
  const spare = options.hardwareSpareSeats ?? 1;
  if (!Number.isInteger(seats) || seats < 4) throw new SeatingInputError("seatsPerTable must be a whole number of at least 4.");
  if (!Number.isInteger(maxTeams) || maxTeams < 1 || maxTeams > 26) {
    throw new SeatingInputError("maxTeamsPerTable must be a whole number from 1 to 26.");
  }
  if (!Number.isInteger(spare) || spare < 0) throw new SeatingInputError("hardwareSpareSeats must be a whole number of at least 0.");
  return { seats, maxTeams, spare };
}

function checkHardwareFits(maxHardwareSize: number, seats: number, spare: number) {
  if (maxHardwareSize > seats - spare) {
    throw new SeatingInputError(`A hardware team of ${maxHardwareSize} can't keep ${spare} empty seat(s) at a ${seats}-seat table.`);
  }
}

export type PackedTable = { sizes: number[]; hardware: boolean[]; load: number };

/**
 * Exact minimum tables for one track's teams (sizes 1-4, optionally hardware), with the
 * tie-breaks above. Tables come back in section order (lightest last), biggest team first.
 */
export function packTrack(
  teams: (number | { size: number; hardware?: boolean })[],
  options: { seatsPerTable?: number; maxTeamsPerTable?: number; hardwareSpareSeats?: number } = {},
): { tables: PackedTable[]; lightest: number; crowded: number; exact: boolean } {
  const { seats, maxTeams, spare } = packOptions(options);
  const counts = new Array(NT).fill(0) as number[];
  let maxHw = 0;
  for (const t of teams) {
    const size = typeof t === "number" ? t : t.size;
    const hw = typeof t === "number" ? false : t.hardware === true;
    if (!Number.isInteger(size) || size < 1 || size > 4) throw new SeatingInputError("packTrack takes sizes from 1 to 4.");
    if (hw) maxHw = Math.max(maxHw, size);
    counts[typeOf(size, hw)]++;
  }
  checkHardwareFits(maxHw, seats, spare);
  const packer = makePacker(counts, tablePatterns(seats, maxTeams, spare));
  const sc = packer.score(counts);
  return {
    tables: sectionOrder(packer.pack(counts)).map((p) => ({ sizes: [...p.sizes], hardware: [...p.hardware], load: p.load })),
    lightest: sc.lightest,
    crowded: sc.crowded,
    exact: packer.exact,
  };
}

// ---------- sections, shared boundary tables and halves ----------

type Team = { id: string; size: number; hardware: boolean; track: number };
type Key = { t: number; s: number; k: number }; // tables, shared tables, crowded tables

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byTeam = (a: Team, b: Team) => b.size - a.size || a.track - b.track || cmpStr(a.id, b.id);

/**
 * What a side contributes to a shared table matters to its neighbour only through its
 * signature: load, team count and whether it has a hardware team.
 */
type Ctx = {
  pats: TablePattern[];
  seats: number;
  maxTeams: number;
  spare: number;
  share: boolean;
  /** Signature index of each pattern (1-based; 0 = no shared table). */
  sigOf: Map<TablePattern, number>;
  nSig: number;
  /** join[a * nSig + b]: -1 if sides with signatures a and b don't fit one table, else 1 if crowded, 0 if not. */
  join: Int8Array;
};

function makeCtx(pats: TablePattern[], seats: number, maxTeams: number, spare: number, share: boolean): Ctx {
  const sigs: { load: number; teams: number; hw: boolean }[] = [{ load: 0, teams: 0, hw: false }];
  const byKey = new Map<string, number>();
  const sigOf = new Map<TablePattern, number>();
  for (const p of pats) {
    const key = `${p.load}|${p.teams}|${p.hardwareTeams > 0 ? 1 : 0}`;
    if (!byKey.has(key)) {
      byKey.set(key, sigs.length);
      sigs.push({ load: p.load, teams: p.teams, hw: p.hardwareTeams > 0 });
    }
    sigOf.set(p, byKey.get(key)!);
  }
  const nSig = sigs.length;
  const join = new Int8Array(nSig * nSig).fill(-1);
  for (let a = 1; a < nSig; a++) {
    for (let b = 1; b < nSig; b++) {
      const A = sigs[a], B = sigs[b];
      const cap = seats - (A.hw || B.hw ? spare : 0);
      if (A.load + B.load <= cap && A.teams + B.teams <= maxTeams) join[a * nSig + b] = A.teams + B.teams >= CROWDED ? 1 : 0;
    }
  }
  return { pats, seats, maxTeams, spare, share, sigOf, nSig, join };
}

/** One track: its packer, its solo hardware teams, and its shared-table options. */
class TrackModel {
  solo: Team[] = [];
  base: number[] = NONE;
  packer!: Packer;
  /** sides[0] = nothing; the rest are what this track can give to a shared table. */
  sides: (TablePattern | null)[] = [null];
  /** trans*[sig * S + r]: best own tables + shared table on the left, given the left neighbour's side signature and this track's right side r. */
  tT = new Int32Array(0);
  tS = new Int32Array(0);
  tK = new Int32Array(0);
  tL = new Int16Array(0);
  /** Own tables with no shared tables, solo hardware included. */
  alone = 0;

  constructor(readonly track: number, readonly teams: Team[], readonly full: number[], private readonly ctx: Ctx) {
    this.packer = makePacker(full, ctx.pats);
    this.rebuild();
  }

  get exact(): boolean {
    return this.packer.exact;
  }

  rebuild() {
    const ctx = this.ctx;
    const soloCounts = new Array(NT).fill(0) as number[];
    for (const t of this.solo) soloCounts[typeOf(t.size, t.hardware)]++;
    this.base = minus(this.full, soloCounts);
    this.sides = [null, ...(ctx.share ? ctx.pats.filter((p) => fitsIn(p.counts, this.base)) : [])];
    const S = this.sides.length, nSig = ctx.nSig, extra = this.solo.length;
    const cnt = (i: number) => this.sides[i]?.counts ?? NONE;

    const pairs: (Score | null)[] = new Array(S * S).fill(null);
    for (let l = 0; l < S; l++) {
      const afterL = minus(this.base, cnt(l));
      for (let r = 0; r < S; r++) {
        if (!fitsIn(cnt(r), afterL)) continue;
        pairs[l * S + r] = this.packer.score(minus(afterL, cnt(r)));
      }
    }
    this.alone = pairs[0]!.tables + extra;

    const tT = new Int32Array(nSig * S).fill(INF), tS = new Int32Array(nSig * S), tK = new Int32Array(nSig * S);
    const tL = new Int16Array(nSig * S);
    for (let r = 0; r < S; r++) {
      const sc = pairs[r];
      if (sc) { tT[r] = sc.tables + extra; tS[r] = 0; tK[r] = sc.crowded; }
    }
    for (let sig = 1; sig < nSig; sig++) {
      for (let l = 1; l < S; l++) {
        const j = ctx.join[sig * nSig + ctx.sigOf.get(this.sides[l]!)!];
        if (j < 0) continue;
        for (let r = 0; r < S; r++) {
          const sc = pairs[l * S + r];
          if (!sc) continue;
          const i = sig * S + r, t = sc.tables + extra + 1, k = sc.crowded + j;
          if (t < tT[i] || (t === tT[i] && k < tK[i])) { tT[i] = t; tS[i] = 1; tK[i] = k; tL[i] = l; }
        }
      }
    }
    this.tT = tT; this.tS = tS; this.tK = tK; this.tL = tL;
  }
}

/** Best key per signature of the last track's right side (0 = none). */
type SeqState = { t: Int32Array; s: Int32Array; k: Int32Array };
type Back = { prev: Int16Array; r: Int16Array };

function startState(nSig: number): SeqState {
  const st = { t: new Int32Array(nSig).fill(INF), s: new Int32Array(nSig), k: new Int32Array(nSig) };
  st.t[0] = 0;
  return st;
}

function extend(st: SeqState, m: TrackModel, ctx: Ctx, back?: Back): SeqState {
  const nSig = ctx.nSig, S = m.sides.length;
  const out = { t: new Int32Array(nSig).fill(INF), s: new Int32Array(nSig), k: new Int32Array(nSig) };
  const sigR = m.sides.map((p) => (p ? ctx.sigOf.get(p)! : 0));
  for (let sig = 0; sig < nSig; sig++) {
    if (st.t[sig] >= INF) continue;
    for (let r = 0; r < S; r++) {
      const i = sig * S + r;
      if (m.tT[i] >= INF) continue;
      const t = st.t[sig] + m.tT[i], s = st.s[sig] + m.tS[i], k = st.k[sig] + m.tK[i];
      const to = sigR[r];
      if (t < out.t[to] || (t === out.t[to] && (s < out.s[to] || (s === out.s[to] && k < out.k[to])))) {
        out.t[to] = t; out.s[to] = s; out.k[to] = k;
        if (back) { back.prev[to] = sig; back.r[to] = r; }
      }
    }
  }
  return out;
}

const finalKey = (st: SeqState): Key => ({ t: st.t[0], s: st.s[0], k: st.k[0] });

type Split = { mask: number; left: Key; right: Key; overflow: number; total: number; imbalance: number; pref: number };

/** Pick which tracks (by bit, zone order) go in the left half. */
function chooseSplit(models: TrackModel[], ctx: Ctx, capL: number, capR: number): Split {
  const n = models.length;
  const all = n >= 31 ? -1 : (1 << n) - 1;
  const score = (mask: number, left: Key, right: Key, pref: number): Split => ({
    mask, left, right, pref,
    overflow: Math.max(0, left.t - capL) + Math.max(0, right.t - capR),
    total: left.t + right.t,
    imbalance: Math.abs((capL - left.t) - (capR - right.t)),
  });
  const better = (a: Split, b: Split | null) => {
    if (!b) return true;
    const ka = [a.overflow, a.total, a.imbalance, a.left.s + a.right.s, a.left.k + a.right.k, -a.pref];
    const kb = [b.overflow, b.total, b.imbalance, b.left.s + b.right.s, b.left.k + b.right.k, -b.pref];
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] < kb[i];
    return false;
  };
  let best: Split | null = null;
  if (n <= MAX_SPLIT_TRACKS) {
    const seq: SeqState[] = new Array(1 << n);
    seq[0] = startState(ctx.nSig);
    for (let mask = 1; mask < 1 << n; mask++) {
      const hb = 31 - Math.clz32(mask);
      seq[mask] = extend(seq[mask & ~(1 << hb)], models[hb], ctx);
    }
    for (let mask = 0; mask < 1 << n; mask++) {
      let pref = 0;
      for (let i = 0; i < n; i++) if (mask & (1 << i)) pref += 2 ** (n - 1 - i);
      const s = score(mask, finalKey(seq[mask]), finalKey(seq[all ^ mask]), pref);
      if (better(s, best)) best = s;
    }
  } else {
    // Left half = the first k tracks.
    const prefix: SeqState[] = [startState(ctx.nSig)];
    for (let i = 0; i < n; i++) prefix.push(extend(prefix[i], models[i], ctx));
    const suffix: SeqState[] = new Array(n + 1);
    for (let k = 0; k <= n; k++) {
      let st = startState(ctx.nSig);
      for (let i = k; i < n; i++) st = extend(st, models[i], ctx);
      suffix[k] = st;
    }
    for (let k = 0; k <= n; k++) {
      const s = score(k, finalKey(prefix[k]), finalKey(suffix[k]), k);
      if (better(s, best)) best = s;
    }
  }
  return best!;
}

/** The tracks of each half for a split, in zone order. */
function halvesOf(split: Split, n: number): [number[], number[]] {
  const idx = [...Array(n).keys()];
  if (n > MAX_SPLIT_TRACKS) return [idx.slice(0, split.mask), idx.slice(split.mask)];
  return [idx.filter((i) => split.mask & (1 << i)), idx.filter((i) => !(split.mask & (1 << i)))];
}

type SectionPlan = { left: TablePattern | null; own: TablePattern[]; right: TablePattern | null };

/** Rebuild the chosen shared sides for one half's tracks, then pack each track's own tables. */
function planHalf(models: TrackModel[], ctx: Ctx): SectionPlan[] {
  const n = models.length;
  const backs: Back[] = [];
  let st = startState(ctx.nSig);
  for (const m of models) {
    const back = { prev: new Int16Array(ctx.nSig).fill(-1), r: new Int16Array(ctx.nSig).fill(-1) };
    st = extend(st, m, ctx, back);
    backs.push(back);
  }
  const plans: SectionPlan[] = new Array(n);
  let sig = 0;
  for (let i = n - 1; i >= 0; i--) {
    const m = models[i], S = m.sides.length;
    const prev = backs[i].prev[sig], r = backs[i].r[sig];
    const l = prev > 0 ? m.tL[prev * S + r] : 0;
    const L = m.sides[l], R = m.sides[r];
    const rest = minus(minus(m.base, L?.counts ?? NONE), R?.counts ?? NONE);
    plans[i] = { left: L, own: m.packer.pack(rest), right: R };
    sig = prev;
  }
  return plans;
}

// ---------- room layouts ----------

/**
 * Section tables for a room split by a center aisle into two halves of rows x perHalfRow
 * tables, row 1 at the back. Numbered left to right (west to east) across the whole row,
 * back row first: row 1 is 1 (west wall) to 2 * perHalfRow (east wall), row 2 carries on
 * from the west wall, and so on. The table next to the aisle has aisle: true (the left
 * half's highest pos, the right half's pos 0). Returned in table-number order.
 */
export function twoHalfTables(opts: { rows: number; perHalfRow: number; seats: number }): RoomTable[] {
  const out: RoomTable[] = [];
  let id = 1;
  for (let row = 1; row <= opts.rows; row++) {
    for (const half of ["left", "right"] as const) {
      for (let pos = 0; pos < opts.perHalfRow; pos++) {
        out.push({ id: String(id++), half, row, pos, seats: opts.seats, aisle: pos === (half === "left" ? opts.perHalfRow - 1 : 0) });
      }
    }
  }
  return out;
}

/** A half's tables in table-number order: row ascending (back first), then west to east. */
export function halfOrder(tables: RoomTable[], half: Half): RoomTable[] {
  return tables.filter((t) => t.half === half).sort((a, b) => a.row - b.row || a.pos - b.pos);
}

function checkLayout(layout: RoomLayout) {
  if (!layout || !Array.isArray(layout.tables) || !Array.isArray(layout.extra_tables)) {
    throw new SeatingInputError("layout needs tables and extra_tables arrays.");
  }
  const ids = new Set<string>();
  const cells = new Set<string>();
  for (const t of [...layout.tables, ...layout.extra_tables]) {
    if (typeof t.id !== "string" || t.id === "") throw new SeatingInputError("Every layout table needs an id.");
    if (ids.has(t.id)) throw new SeatingInputError(`Layout table id ${t.id} appears twice.`);
    ids.add(t.id);
    if (!Number.isInteger(t.seats) || t.seats < 1) throw new SeatingInputError(`Layout table ${t.id} needs a whole number of seats.`);
  }
  for (const t of layout.tables) {
    if (t.half !== "left" && t.half !== "right") throw new SeatingInputError(`Table ${t.id} needs half "left" or "right".`);
    if (!Number.isInteger(t.row) || !Number.isInteger(t.pos)) throw new SeatingInputError(`Table ${t.id} needs whole-number row and pos.`);
    const cell = `${t.half}|${t.row}|${t.pos}`;
    if (cells.has(cell)) throw new SeatingInputError(`Two tables sit at ${t.half} half, row ${t.row}, pos ${t.pos}.`);
    cells.add(cell);
  }
}

// ---------- seatTeams ----------

/** A table in a half's plan: one part per track (two on a shared table). */
type SlotPart = { track: number; pattern: TablePattern | null; solo: Team | null };
type Slot = { parts: SlotPart[]; hardware: boolean };
type HalfSlot = { table: RoomTable; outer: boolean };
type Seated = { team: Team; letter: string; position: SpotKind };
type Placed = { kind: "section" | "extra"; room: RoomTable | null; extra: ExtraTable | null; seated: Seated[] };

const letterOf = (k: number) => String.fromCharCode(65 + k);
const maxHwSize = (s: Slot) =>
  Math.max(0, ...s.parts.flatMap((p) => (p.solo ? [p.solo.size] : p.pattern!.sizes.filter((_, i) => p.pattern!.hardware[i]))));

function readSize(given: unknown): number {
  const n = typeof given === "number" ? given : typeof given === "string" && given.trim() !== "" ? Number(given) : NaN;
  if (!Number.isFinite(n)) return 1;
  return Math.min(4, Math.max(1, Math.round(n)));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function listSome(items: string[], max = 5): string {
  return items.length <= max ? items.join(", ") : `${items.slice(0, max).join(", ")} and ${items.length - max} more`;
}

/** Seat every team: exact packing per track, halves, shared boundary tables, hardware, overflow. */
export function seatTeams(input: SeatingInput, layout: RoomLayout, options: SeatingOptions = {}): SeatingPlan {
  if (!input || !Array.isArray(input.tracks) || !Array.isArray(input.teams)) {
    throw new SeatingInputError("Send { tracks: string[], teams: { id, size, track, hardware? }[] }.");
  }
  checkLayout(layout);
  const warnings: string[] = [];
  const share = options.shareBoundaries ?? true;
  const soloHardware = options.soloHardware ?? true;
  const sectionSeats = layout.tables.map((t) => t.seats);
  const minSeats = sectionSeats.length ? Math.min(...sectionSeats) : 6;
  if (minSeats < 4 && options.seatsPerTable === undefined) {
    throw new SeatingInputError("Section tables need at least 4 seats, since a team can have 4 people.");
  }
  const { seats, maxTeams, spare } = packOptions({
    seatsPerTable: options.seatsPerTable ?? minSeats,
    maxTeamsPerTable: options.maxTeamsPerTable,
    hardwareSpareSeats: options.hardwareSpareSeats,
  });
  if (seats > minSeats && sectionSeats.length) {
    throw new SeatingInputError(`seatsPerTable is ${seats} but the smallest section table has ${minSeats} seats.`);
  }
  if (sectionSeats.some((s) => s !== minSeats)) {
    warnings.push(`Section tables have ${minSeats}-${Math.max(...sectionSeats)} seats; each is filled to at most ${seats}.`);
  }

  // Tracks in zone order; tracks only teams mention go at the end, sorted.
  const tracks: string[] = [];
  const trackIndex = new Map<string, number>();
  const dupTracks: string[] = [];
  for (const t of input.tracks) {
    if (typeof t !== "string") throw new SeatingInputError("tracks must be strings.");
    if (trackIndex.has(t)) { dupTracks.push(t); continue; }
    trackIndex.set(t, tracks.length);
    tracks.push(t);
  }
  if (dupTracks.length) warnings.push(`Repeated in the track list (kept the first): ${listSome(dupTracks)}.`);

  const seen = new Set<string>();
  const extraTracks = new Set<string>();
  for (const t of input.teams) {
    if (!t || typeof t.id !== "string" || t.id === "") throw new SeatingInputError("Every team needs an id (a non-empty string).");
    if (seen.has(t.id)) throw new SeatingInputError(`Team ${t.id} appears twice.`);
    seen.add(t.id);
    if (typeof t.track !== "string") throw new SeatingInputError(`Team ${t.id} needs a track (a string).`);
    if (!trackIndex.has(t.track)) extraTracks.add(t.track);
  }
  const added = [...extraTracks].sort(cmpStr);
  for (const t of added) {
    trackIndex.set(t, tracks.length);
    tracks.push(t);
  }
  if (added.length) warnings.push(`Teams name tracks missing from the track list; added at the end: ${listSome(added)}.`);

  const sizeAdjusted: SizeAdjustment[] = [];
  const teams: Team[] = input.teams.map((t) => {
    const size = readSize(t.size);
    if (size !== t.size) sizeAdjusted.push({ team_id: t.id, given: t.size, used: size });
    return { id: t.id, size, hardware: t.hardware === true, track: trackIndex.get(t.track)! };
  });
  sizeAdjusted.sort((a, b) => cmpStr(a.team_id, b.team_id));
  if (sizeAdjusted.length) {
    warnings.push(`Team sizes outside 1-4 were clamped: ${listSome(sizeAdjusted.map((s) => `${s.team_id} (${String(s.given)} -> ${s.used})`))}.`);
  }
  checkHardwareFits(Math.max(0, ...teams.filter((t) => t.hardware).map((t) => t.size)), seats, spare);

  const byTrack = tracks.map(() => [] as Team[]);
  for (const t of teams) byTrack[t.track].push(t);
  byTrack.forEach((list) => list.sort(byTeam));

  // 1-3. Pack each non-empty track, then split the tracks over the halves.
  const pats = tablePatterns(seats, maxTeams, spare);
  const ctx = makeCtx(pats, seats, maxTeams, spare, share);
  const active = tracks.map((_, i) => i).filter((i) => byTrack[i].length > 0);
  const models = active.map((i) => {
    const full = new Array(NT).fill(0) as number[];
    for (const t of byTrack[i]) full[typeOf(t.size, t.hardware)]++;
    return new TrackModel(i, byTrack[i], full, ctx);
  });
  models.forEach((m) => {
    if (!m.exact) {
      warnings.push(`Track ${tracks[m.track]} has ${m.teams.length} teams, too many to pack in one pass; it was packed in parts and may use a few more tables than the minimum.`);
    }
  });
  if (active.length > MAX_SPLIT_TRACKS) {
    warnings.push(`With more than ${MAX_SPLIT_TRACKS} tracks, the halves are split at one point in zone order.`);
  }
  const halfSlots = (["left", "right"] as const).map((half) => {
    const list = halfOrder(layout.tables, half);
    return list.map((table): HalfSlot => {
      const row = list.filter((x) => x.row === table.row).map((x) => x.pos);
      return { table, outer: half === "left" ? table.pos === Math.min(...row) : table.pos === Math.max(...row) };
    });
  });
  const [capL, capR] = [halfSlots[0].length, halfSlots[1].length];
  let split = chooseSplit(models, ctx, capL, capR);
  const tablesMinimum = split.total;
  const withoutSharing = models.reduce((s, m) => s + m.alone, 0);

  // 4. Solo hardware tables while everything still fits, biggest first.
  const hardwareTeams = teams.filter((t) => t.hardware).sort(byTeam);
  if (soloHardware && hardwareTeams.length && split.overflow === 0) {
    const modelOf = new Map(models.map((m) => [m.track, m]));
    for (const team of hardwareTeams) {
      const m = modelOf.get(team.track)!;
      m.solo.push(team);
      m.rebuild();
      const trial = chooseSplit(models, ctx, capL, capR);
      if (trial.overflow === 0) {
        split = trial;
      } else {
        m.solo.pop();
        m.rebuild();
      }
    }
  }

  // 5. Lay out each half in table-number order: sections back to front, hardware tables
  //    on the best spots.
  const halfTracks = halvesOf(split, models.length);
  const sectionHalf = new Map<number, Half>();
  const sectionRange = new Map<number, { half: number; start: number; end: number }>();
  const halfPlans: Slot[][] = [[], []];
  for (let h = 0; h < 2; h++) {
    const ms = halfTracks[h].map((k) => models[k]);
    const plans = planHalf(ms, ctx);
    const slots = halfSlots[h], cap = slots.length, out = halfPlans[h];
    let pos = 0;
    ms.forEach((m, k) => {
      const plan = plans[k];
      sectionHalf.set(m.track, h === 0 ? "left" : "right");
      const own: Slot[] = [
        ...m.solo.map((team): Slot => ({ parts: [{ track: m.track, pattern: null, solo: team }], hardware: true })),
        ...plan.own.map((p): Slot => ({ parts: [{ track: m.track, pattern: p, solo: null }], hardware: p.hardwareTeams > 0 })),
      ];
      const start = plan.left ? pos - 1 : pos;
      const end = pos + own.length - (plan.right ? 0 : 1);
      sectionRange.set(m.track, { half: h, start, end });
      const rank = (i: number) => {
        if (i >= cap) return 9;
        if (slots[i].table.aisle) return 0;
        if (i === start || i === end) return 1;
        return slots[i].outer ? 2 : 3;
      };
      const ownIdx = own.map((_, q) => pos + q);
      const hw = own.filter((s) => s.hardware).sort((a, b) =>
        maxHwSize(b) - maxHwSize(a) ||
        Number(b.parts[0].solo !== null) - Number(a.parts[0].solo !== null) ||
        (a.parts[0].solo && b.parts[0].solo ? cmpStr(a.parts[0].solo.id, b.parts[0].solo.id) : 0) ||
        (a.parts[0].pattern && b.parts[0].pattern ? byPattern(a.parts[0].pattern, b.parts[0].pattern) : 0)
      );
      const best = [...ownIdx].sort((a, b) => rank(a) - rank(b) || a - b);
      hw.forEach((s, q) => (out[best[q]] = s));
      const free = ownIdx.filter((i) => !out[i]);
      sectionOrder(own.filter((s) => !s.hardware).map((s) => s.parts[0].pattern!)).forEach((p, q) => {
        out[free[q]] = { parts: [{ track: m.track, pattern: p, solo: null }], hardware: false };
      });
      pos += own.length;
      if (plan.right) {
        const next = plans[k + 1];
        out[pos] = {
          parts: [{ track: m.track, pattern: plan.right, solo: null }, { track: ms[k + 1].track, pattern: next.left!, solo: null }],
          hardware: plan.right.hardwareTeams + next.left!.hardwareTeams > 0,
        };
        pos++;
      }
    });
  }

  // Hand out team ids along each half: per track and type, in id order; solo teams are fixed.
  const soloIds = new Set(models.flatMap((m) => m.solo.map((t) => t.id)));
  const queues = tracks.map((_, i) => {
    const q: Team[][] = Array.from({ length: NT }, () => []);
    for (const t of byTrack[i]) if (!soloIds.has(t.id)) q[typeOf(t.size, t.hardware)].push(t);
    return q;
  });
  const placed: Placed[] = [];
  const overflow: Team[] = [];
  for (let h = 0; h < 2; h++) {
    const slots = halfSlots[h];
    halfPlans[h].forEach((slot, i) => {
      const list: Team[] = [];
      for (const part of slot.parts) {
        if (part.solo) { list.push(part.solo); continue; }
        part.pattern!.counts.forEach((n, t) => {
          for (let c = 0; c < n; c++) list.push(queues[part.track][t].shift()!);
        });
      }
      list.sort(byTeam);
      if (i >= slots.length) { overflow.push(...list); return; }
      const table = slots[i].table;
      const kindFor = (team: Team): SpotKind => {
        if (table.aisle) return "aisle";
        const r = sectionRange.get(team.track)!;
        if (i === r.start || i === r.end) return "section_end";
        return slots[i].outer ? "row_end" : "middle";
      };
      placed.push({ kind: "section", room: table, extra: null, seated: list.map((team, j) => ({ team, letter: letterOf(j), position: kindFor(team) })) });
    });
  }

  // Overflow: extra tables by best fit (hardware tables keep their spare seats), then unplaced.
  overflow.sort(byTeam);
  const extras = layout.extra_tables.map((e) => ({ table: e, seated: [] as Team[], free: e.seats, hw: false }));
  const unplacedTeams: Team[] = [];
  for (const team of overflow) {
    let best: (typeof extras)[number] | null = null;
    for (const e of extras) {
      if (e.free < team.size || e.seated.length >= maxTeams) continue;
      if ((team.hardware || e.hw) && e.free - team.size < spare) continue;
      if (best === null || e.free < best.free) best = e;
    }
    if (!best) { unplacedTeams.push(team); continue; }
    best.seated.push(team);
    best.free -= team.size;
    best.hw ||= team.hardware;
  }
  const usedExtras = extras.filter((e) => e.seated.length > 0);
  for (const e of usedExtras) {
    placed.push({
      kind: "extra", room: null, extra: e.table,
      seated: [...e.seated].sort(byTeam).map((team, j) => ({ team, letter: letterOf(j), position: "extra" as const })),
    });
  }
  const needed = [halfPlans[0].length, halfPlans[1].length];
  if (overflow.length) {
    const people = overflow.reduce((s, t) => s + t.size, 0);
    const short = (["left", "right"] as const)
      .map((half, h) => ({ half, need: needed[h], have: halfSlots[h].length }))
      .filter((x) => x.need > x.have)
      .map((x) => `${x.half === "left" ? "Left" : "Right"} half needs ${x.need} tables and has ${x.have}`);
    const spareElsewhere = needed[0] + needed[1] <= capL + capR;
    warnings.push(
      `${short.join("; ")}${spareElsewhere ? " (a track can't cross the aisle)" : ""}. ` +
        `${plural(overflow.length, "team")} (${people} people) ${overflow.length === 1 ? "doesn't" : "don't"} fit in their sections.`,
    );
    const maxHalf = Math.max(capL, capR);
    const tooBig = models.filter((m) => m.alone > maxHalf).map((m) => tracks[m.track]);
    if (tooBig.length) warnings.push(`Too big for one half (${maxHalf} tables): ${listSome(tooBig)}.`);
    const onExtra = overflow.length - unplacedTeams.length;
    if (onExtra) warnings.push(`${onExtra} of them sit at extra tables: ${usedExtras.map((e) => e.table.id).join(", ")}.`);
    const guesses = usedExtras.filter((e) => e.table.estimate).map((e) => e.table.id);
    if (guesses.length) warnings.push(`Seat counts for ${guesses.join(", ")} are estimates; confirm them with the venue.`);
  }
  if (unplacedTeams.length) {
    const people = unplacedTeams.reduce((s, t) => s + t.size, 0);
    warnings.push(`${plural(unplacedTeams.length, "team")} (${people} people) ${unplacedTeams.length === 1 ? "has" : "have"} no table; add tables to the layout.`);
  }

  // Reports.
  const assignments: SeatAssignment[] = [];
  const tableReports: TableReport[] = [];
  for (const p of placed) {
    const trackIds = [...new Set(p.seated.map((s) => s.team.track))].sort((a, b) => a - b);
    const id = p.room ? p.room.id : p.extra!.id;
    tableReports.push({
      table: id,
      kind: p.kind,
      half: p.room?.half ?? null,
      row: p.room?.row ?? null,
      pos: p.room?.pos ?? null,
      aisle: p.room?.aisle ?? false,
      tracks: trackIds.map((i) => tracks[i]),
      shared: p.kind === "section" && trackIds.length > 1,
      hardware: p.seated.some((s) => s.team.hardware),
      teams: p.seated.map((s) => ({ team_id: s.team.id, track: tracks[s.team.track], size: s.team.size, hardware: s.team.hardware, letter: s.letter })),
      used: p.seated.reduce((s, x) => s + x.team.size, 0),
      seats: p.room ? p.room.seats : p.extra!.seats,
    });
    for (const s of p.seated) {
      assignments.push({
        team_id: s.team.id, track: tracks[s.team.track], size: s.team.size, hardware: s.team.hardware,
        table: id, letter: s.letter, spot: `${id}${s.letter}`, extra: p.kind === "extra", position: s.position,
      });
    }
  }

  const sections: SectionReport[] = tracks.map((track, i) => {
    const mine = tableReports.filter((t) => t.kind === "section" && t.tracks.includes(track));
    const seated = mine.flatMap((t) => t.teams.filter((x) => x.track === track));
    return {
      track,
      half: sectionHalf.get(i) ?? null,
      first_table: mine.length ? mine[0].table : null,
      last_table: mine.length ? mine[mine.length - 1].table : null,
      tables: mine.length,
      teams: seated.length,
      people: seated.reduce((s, x) => s + x.size, 0),
      seats: mine.reduce((s, t) => s + t.seats, 0),
      shared_tables: mine.filter((t) => t.shared).map((t) => t.table),
      hardware_teams: seated.filter((x) => x.hardware).length,
    };
  });

  const halves: HalfReport[] = (["left", "right"] as const).map((half, h) => ({
    half,
    tables: halfSlots[h].length,
    needed: needed[h],
    spare: Math.max(0, halfSlots[h].length - needed[h]),
    tracks: halfTracks[h].map((k) => tracks[models[k].track]),
  }));

  const hwSeats = assignments.filter((a) => a.hardware && !a.extra);
  const tableOf = new Map(tableReports.map((t) => [t.table, t]));
  const count = (kind: SpotKind) => hwSeats.filter((a) => a.position === kind).length;
  const hardware: HardwareReport = {
    teams: hardwareTeams.length,
    solo: hwSeats.filter((a) => tableOf.get(a.table)!.teams.length === 1).length,
    sharing: hwSeats.filter((a) => tableOf.get(a.table)!.teams.length > 1).length,
    aisle: count("aisle"),
    section_end: count("section_end"),
    row_end: count("row_end"),
    middle: count("middle"),
    edge: count("aisle") + count("section_end"),
    not_edge: count("row_end") + count("middle"),
    off_section: hardwareTeams.length - hwSeats.length,
  };
  if (hardware.not_edge) {
    warnings.push(`${plural(hardware.not_edge, "hardware team")} ${hardware.not_edge === 1 ? "is" : "are"} not at an aisle or section-end table; their sections have more hardware tables than edge tables.`);
  }
  if (soloHardware && hardware.solo < hardware.teams) {
    warnings.push(`${hardware.solo} of ${plural(hardware.teams, "hardware team")} ${hardware.solo === 1 ? "has" : "have"} a table to themselves; there were no spare tables for the rest.`);
  }

  const people = teams.reduce((s, t) => s + t.size, 0);
  const seatedPeople = tableReports.reduce((s, t) => s + t.used, 0);
  const usedSeats = tableReports.reduce((s, t) => s + t.seats, 0);
  const lowerBound = Math.ceil(people / seats);
  return {
    assignments,
    sections,
    halves,
    tables: tableReports,
    unplaced: unplacedTeams.map((t) => ({ team_id: t.id, track: tracks[t.track], size: t.size, hardware: t.hardware })),
    hardware,
    warnings,
    size_adjusted: sizeAdjusted,
    totals: {
      teams: teams.length,
      people,
      tables_used: tableReports.length,
      section_tables_used: tableReports.filter((t) => t.kind === "section").length,
      extra_tables_used: usedExtras.length,
      seats: usedSeats,
      fill_pct: usedSeats ? Math.round((1000 * seatedPeople) / usedSeats) / 10 : 0,
      tables_needed: needed[0] + needed[1],
      tables_minimum: tablesMinimum,
      tables_without_sharing: withoutSharing,
      shared_tables: halfPlans.flat().filter((s) => s.parts.length > 1).length,
      lower_bound: lowerBound,
      gap: tablesMinimum - lowerBound,
      spare_tables: halfSlots.flatMap((slots, h) => slots.slice(needed[h]).map((s) => s.table.id)),
      unplaced_teams: unplacedTeams.length,
      unplaced_people: unplacedTeams.reduce((s, t) => s + t.size, 0),
    },
    settings: {
      seats_per_table: seats,
      max_teams_per_table: maxTeams,
      share_boundaries: share,
      hardware_spare_seats: spare,
      solo_hardware: soloHardware,
    },
  };
}

// ---------- extra teams for a what-if preview ----------

/**
 * n placeholder teams spread over the tracks in proportion to their team counts
 * (largest remainder; ties go to the bigger track, then the earlier one). With no
 * teams anywhere, they're spread evenly. Returns [track, count] in the given order,
 * tracks that get none left out.
 */
export function spreadExtraTeams(n: number, counts: [string, number][]): [string, number][] {
  if (!Number.isInteger(n) || n <= 0 || counts.length === 0) return [];
  const total = counts.reduce((s, [, c]) => s + Math.max(0, c), 0);
  const weight = (c: number) => (total > 0 ? Math.max(0, c) : 1);
  const sum = total > 0 ? total : counts.length;
  const rows = counts.map(([track, c], i) => {
    const exact = (n * weight(c)) / sum;
    return { track, c: Math.max(0, c), i, give: Math.floor(exact), rest: exact - Math.floor(exact) };
  });
  let left = n - rows.reduce((s, r) => s + r.give, 0);
  const byRest = [...rows].sort((a, b) => b.rest - a.rest || b.c - a.c || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % byRest.length, left--) byRest[k].give++;
  return rows.filter((r) => r.give > 0).map((r) => [r.track, r.give]);
}

/** Placeholder ids for extra teams: never a uuid, so never a project. */
export const extraTeamId = (i: number) => `extra-${String(i + 1).padStart(3, "0")}`;
export const isExtraTeamId = (id: string) => /^extra-\d{3,}$/.test(id);

/**
 * n placeholder teams of 4 (ids extra-001, ...) spread over the tracks by how many
 * teams each has now (spreadExtraTeams). No tracks: one track named "extra".
 */
export function extraTeams(n: number, tracks: string[], teams: { track: string }[]): SeatingTeam[] {
  const count = new Map<string, number>();
  for (const t of teams) count.set(t.track, (count.get(t.track) ?? 0) + 1);
  const keys = tracks.length ? [...new Set(tracks)] : ["extra"];
  const out: SeatingTeam[] = [];
  for (const [track, k] of spreadExtraTeams(n, keys.map((t): [string, number] => [t, count.get(t) ?? 0]))) {
    for (let j = 0; j < k; j++) out.push({ id: extraTeamId(out.length), track, size: 4, hardware: false });
  }
  return out;
}

// ---------- seating new teams without moving anyone ----------
//
//   seatNewTeams(input, layout, options) -> NewTeamsPlan
//
// For projects imported after seating was saved. Every seated team keeps its spot;
// each table's used seats come from the spots already handed out ("23A" = table 23).
// Teams are placed biggest first:
//  - a hardware team takes an empty table first (nearest its track's section);
//  - then an empty table inside or nearest the track's section, in the section's half
//    first (a track with no seated teams has no section: skipped);
//  - then the tightest table that already has the track and enough free seats;
//  - then any table with enough free seats, nearest the section first;
//  - then any empty table.
// A table holds at most seatsPerTable people and maxTeamsPerTable teams, and a table
// with a hardware team keeps hardwareSpareSeats empty. Each new team gets the first
// letter no project at that table uses (withdrawn ones included, since their card may
// already be printed). Only section tables are used, never wall tables.

/** A project that already has a spot. Inactive ones only reserve their letter. */
export type SpottedTeam = { id: string; track: string; size?: number | null; hardware?: boolean; spot: string; active?: boolean };
export type NewTeamsInput = { tracks: string[]; seated: SpottedTeam[]; teams: SeatingTeam[] };
/** How the table was picked: see the list above. */
export type NewTeamReason = "hardware_empty" | "empty_near_track" | "with_track" | "free_seats" | "empty";
export type NewTeamPlacement = {
  team_id: string;
  track: string;
  size: number;
  hardware: boolean;
  table: string;
  letter: string;
  spot: string;
  /** The table had no teams before this run. */
  new_table: boolean;
  reason: NewTeamReason;
};
export type NewTeamsPlan = {
  /** In table order, then letter. */
  placements: NewTeamPlacement[];
  unplaced: UnplacedTeam[];
  /** Tables that got a new team, in table order: the table cards to print again. */
  tables: string[];
  warnings: string[];
  size_adjusted: SizeAdjustment[];
  totals: {
    teams: number;
    placed: number;
    unplaced: number;
    /** Tables with teams before this run (section tables of the layout). */
    tables_before: number;
    tables_after: number;
    /** Empty section tables left. */
    empty_tables: number;
  };
  settings: { seats_per_table: number; max_teams_per_table: number; hardware_spare_seats: number };
};

/** "23A" -> { table: "23", letter: "A" }; "12" -> { table: "12", letter: "" }; "W3B" -> { table: "W3", letter: "B" }. */
export function parseSpot(spot: unknown): { table: string; letter: string } | null {
  if (typeof spot !== "string") return null;
  const s = spot.trim();
  let m = /^(\d{1,5})([A-Za-z]{0,2})$/.exec(s);
  if (m && Number(m[1]) >= 1) return { table: String(Number(m[1])), letter: m[2].toUpperCase() };
  m = /^W(\d{1,3})([A-Za-z]{0,2})$/i.exec(s);
  if (m && Number(m[1]) >= 1) return { table: `W${Number(m[1])}`, letter: m[2].toUpperCase() };
  return null;
}

type Desk = {
  table: RoomTable;
  /** Table-number order within its half. */
  idx: number;
  order: number;
  used: number;
  teams: number;
  hardware: boolean;
  tracks: Map<string, number>;
  letters: Set<string>;
  before: boolean;
};

export function seatNewTeams(
  input: NewTeamsInput,
  layout: RoomLayout,
  options: { seatsPerTable?: number; maxTeamsPerTable?: number; hardwareSpareSeats?: number } = {},
): NewTeamsPlan {
  if (!input || !Array.isArray(input.tracks) || !Array.isArray(input.seated) || !Array.isArray(input.teams)) {
    throw new SeatingInputError("Send { tracks, seated: { id, track, size, hardware, spot }[], teams: { id, size, track, hardware? }[] }.");
  }
  checkLayout(layout);
  const sectionSeats = layout.tables.map((t) => t.seats);
  const minSeats = sectionSeats.length ? Math.min(...sectionSeats) : 6;
  const { seats, maxTeams, spare } = packOptions({
    seatsPerTable: options.seatsPerTable ?? Math.max(4, minSeats),
    maxTeamsPerTable: options.maxTeamsPerTable,
    hardwareSpareSeats: options.hardwareSpareSeats,
  });
  const warnings: string[] = [];

  // Tables in table-number order per half; order = left half first.
  const desks = new Map<string, Desk>();
  let order = 0;
  for (const half of ["left", "right"] as const) {
    halfOrder(layout.tables, half).forEach((table, idx) => {
      desks.set(table.id, {
        table, idx, order: order++, used: 0, teams: 0, hardware: false, tracks: new Map(), letters: new Set(), before: false,
      });
    });
  }
  const cap = (d: Desk) => Math.min(seats, d.table.seats);

  const zone = new Map<string, number>();
  for (const t of input.tracks) if (typeof t === "string" && !zone.has(t)) zone.set(t, zone.size);
  const zoneOf = (t: string) => zone.get(t) ?? zone.size;

  // What's already there.
  const seen = new Set<string>();
  const outside: string[] = [];
  for (const s of input.seated) {
    if (!s || typeof s.id !== "string" || s.id === "") throw new SeatingInputError("Every seated team needs an id.");
    if (seen.has(s.id)) throw new SeatingInputError(`Team ${s.id} appears twice.`);
    seen.add(s.id);
    const p = parseSpot(s.spot);
    if (!p) continue;
    const d = desks.get(p.table);
    if (!d) {
      if (s.active !== false && !p.table.startsWith("W")) outside.push(String(s.spot).trim());
      continue;
    }
    if (p.letter) d.letters.add(p.letter);
    if (s.active === false) continue;
    d.used += readSize(s.size ?? 4);
    d.teams += 1;
    d.hardware ||= s.hardware === true;
    d.tracks.set(s.track, (d.tracks.get(s.track) ?? 0) + 1);
    d.before = true;
  }
  if (outside.length) warnings.push(`Spots outside this room were kept as they are: ${listSome(outside.sort(cmpStr))}.`);

  const sizeAdjusted: SizeAdjustment[] = [];
  const teams = input.teams.map((t) => {
    if (!t || typeof t.id !== "string" || t.id === "") throw new SeatingInputError("Every team needs an id (a non-empty string).");
    if (seen.has(t.id)) throw new SeatingInputError(`Team ${t.id} appears twice.`);
    seen.add(t.id);
    if (typeof t.track !== "string") throw new SeatingInputError(`Team ${t.id} needs a track (a string).`);
    const size = readSize(t.size);
    if (size !== t.size) sizeAdjusted.push({ team_id: t.id, given: t.size, used: size });
    return { id: t.id, track: t.track, size, hardware: t.hardware === true };
  });
  sizeAdjusted.sort((a, b) => cmpStr(a.team_id, b.team_id));
  if (sizeAdjusted.length) {
    warnings.push(`Team sizes outside 1-4 were clamped: ${listSome(sizeAdjusted.map((s) => `${s.team_id} (${String(s.given)} -> ${s.used})`))}.`);
  }
  teams.sort((a, b) =>
    b.size - a.size || Number(b.hardware) - Number(a.hardware) || zoneOf(a.track) - zoneOf(b.track) ||
    cmpStr(a.track, b.track) || cmpStr(a.id, b.id)
  );

  const all = [...desks.values()];
  const tablesBefore = all.filter((d) => d.before).length;
  const nextLetter = (d: Desk) => {
    for (let k = 0; k < 26; k++) if (!d.letters.has(letterOf(k))) return letterOf(k);
    return null;
  };
  const fits = (d: Desk, t: { size: number; hardware: boolean }) =>
    d.teams < maxTeams && nextLetter(d) !== null &&
    d.used + t.size <= cap(d) - (t.hardware || d.hardware ? spare : 0);

  /** The track's section: its tables' table-number-order range in each half, and the half with most of its teams. */
  const sectionOf = (track: string) => {
    const range: Record<Half, [number, number] | null> = { left: null, right: null };
    const count: Record<Half, number> = { left: 0, right: 0 };
    for (const d of all) {
      const n = d.tracks.get(track) ?? 0;
      if (n === 0) continue;
      const h = d.table.half;
      count[h] += n;
      const r = range[h];
      range[h] = r ? [Math.min(r[0], d.idx), Math.max(r[1], d.idx)] : [d.idx, d.idx];
    }
    if (!range.left && !range.right) return null;
    const main: Half = count.right > count.left ? "right" : "left";
    return { range, main };
  };
  type Section = NonNullable<ReturnType<typeof sectionOf>>;
  /** [other half, distance in table-number order] to the section: 0 inside it. */
  const near = (d: Desk, sec: Section): [number, number] => {
    const r = sec.range[d.table.half] ?? sec.range[sec.main]!;
    const dist = d.idx < r[0] ? r[0] - d.idx : d.idx > r[1] ? d.idx - r[1] : 0;
    return [d.table.half === sec.main ? 0 : 1, dist];
  };
  const pick = (list: Desk[], key: (d: Desk) => number[]) => {
    let best: Desk | null = null;
    let bestKey: number[] = [];
    for (const d of list) {
      const k = key(d);
      let better = best === null;
      for (let i = 0; !better && i < k.length; i++) {
        if (k[i] !== bestKey[i]) { better = k[i] < bestKey[i]; break; }
      }
      if (better) { best = d; bestKey = k; }
    }
    return best;
  };

  const placements: NewTeamPlacement[] = [];
  const unplaced: UnplacedTeam[] = [];
  for (const t of teams) {
    const sec = sectionOf(t.track);
    const empty = all.filter((d) => d.teams === 0 && fits(d, t));
    const taken = all.filter((d) => d.teams > 0 && fits(d, t));
    const nearKey = (d: Desk) => (sec ? near(d, sec) : []);
    const freeAfter = (d: Desk) => cap(d) - d.used - t.size;
    let desk: Desk | null = null;
    let reason: NewTeamReason = "empty";
    if (t.hardware) {
      desk = pick(empty, (d) => [...nearKey(d), d.order]);
      reason = "hardware_empty";
    }
    if (!desk && sec) {
      desk = pick(empty, (d) => [...near(d, sec), d.order]);
      reason = "empty_near_track";
    }
    if (!desk) {
      desk = pick(taken.filter((d) => (d.tracks.get(t.track) ?? 0) > 0), (d) => [freeAfter(d), ...nearKey(d), d.order]);
      reason = "with_track";
    }
    if (!desk) {
      desk = pick(taken, (d) => [...nearKey(d), freeAfter(d), d.order]);
      reason = "free_seats";
    }
    if (!desk) {
      desk = pick(empty, (d) => [d.order]);
      reason = "empty";
    }
    if (!desk) {
      unplaced.push({ team_id: t.id, track: t.track, size: t.size, hardware: t.hardware });
      continue;
    }
    const letter = nextLetter(desk)!;
    placements.push({
      team_id: t.id, track: t.track, size: t.size, hardware: t.hardware, table: desk.table.id, letter,
      spot: `${desk.table.id}${letter}`, new_table: desk.teams === 0 && !desk.before, reason,
    });
    desk.used += t.size;
    desk.teams += 1;
    desk.hardware ||= t.hardware;
    desk.tracks.set(t.track, (desk.tracks.get(t.track) ?? 0) + 1);
    desk.letters.add(letter);
  }

  // Listed in the room's table-number order, across both halves.
  const listed = new Map(layout.tables.map((t, i) => [t.id, i]));
  const orderOf = (id: string) => listed.get(id)!;
  placements.sort((a, b) => orderOf(a.table) - orderOf(b.table) || cmpStr(a.letter, b.letter));
  // A table a team joined this run counts as new only if nobody sat there before.
  const firstRun = new Set(placements.filter((p) => !desks.get(p.table)!.before).map((p) => p.table));
  for (const p of placements) p.new_table = firstRun.has(p.table);
  if (unplaced.length) {
    const people = unplaced.reduce((s, t) => s + t.size, 0);
    warnings.push(`${plural(unplaced.length, "team")} (${people} people) ${unplaced.length === 1 ? "has" : "have"} no table: no table has enough free seats.`);
  }
  const tables = [...new Set(placements.map((p) => p.table))].sort((a, b) => orderOf(a) - orderOf(b));
  return {
    placements,
    unplaced,
    tables,
    warnings,
    size_adjusted: sizeAdjusted,
    totals: {
      teams: teams.length,
      placed: placements.length,
      unplaced: unplaced.length,
      tables_before: tablesBefore,
      tables_after: all.filter((d) => d.teams > 0).length,
      empty_tables: all.filter((d) => d.teams === 0).length,
    },
    settings: { seats_per_table: seats, max_teams_per_table: maxTeams, hardware_spare_seats: spare },
  };
}
