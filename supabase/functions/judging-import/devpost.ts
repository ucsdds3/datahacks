// Devpost "Projects data" export -> rows for judging_import_projects.
//
// Pure: no Deno, Node or network, so vitest runs it as is and the edge
// function (index.ts) imports it. Ported from the judging repo's
// pipeline/devpost_import.py and pipeline/tracks.py (DataHacks 2027 only),
// with the fixes listed in its docs/devpost-export-dh27.md.
//
// Rules:
//   Status   "Submitted…" is judged; "Submitted (Hidden)" and "Draft" are
//            counted and skipped; anything else is skipped with a warning.
//   Track    Read from what each team ticked, not from a fixed list: the track
//            question ("Which Track Are You Submitting To?", "Track (Judging
//            Category)", 2026's "What's The First Track…", or any other column
//            with "track" in its name), then a second-track question, then an
//            "<X> track" entry in Opt-In Prizes. Spellings of the five DH27
//            tracks keep their usual keys; any other name becomes a track of
//            its own (key from the name). A track the event doesn't have yet
//            is a warning, so the organizer sees it before importing. No track
//            at all blocks the import until the organizer picks one
//            (trackOverrides, keyed by title or url).
//   Table    A "Table Number" column, when filled, is kept; otherwise the
//            database numbers tables by track.
//   Url      "Submission Url" is the project's identity. Missing blocks; the
//            same url twice keeps the last row, with a warning.

export type TrackKey = "social_good" | "biotech_life_sciences" | "defense_cybersecurity" | "finance" | "entertainment";

export type Track = { key: string; name: string };

/** DataHacks 2027 tracks in floor (zone) order: the default when an event has no list of its own. */
export const TRACKS: readonly { key: TrackKey; name: string }[] = [
  { key: "social_good", name: "Social Good" },
  { key: "biotech_life_sciences", name: "Biotech & Life Sciences" },
  { key: "defense_cybersecurity", name: "Defense & Cybersecurity" },
  { key: "finance", name: "Finance" },
  { key: "entertainment", name: "Entertainment" },
];

/** One row for judging_import_projects(p_rows). Blank cells are null. */
export interface ImportRow {
  devpost_url: string;
  title: string;
  /** Track key: a DH27 key, or one made from the track's name (e.g. "ai_and_ml"). */
  track: string;
  /** The track's display name, for a track the event doesn't have yet. */
  track_name: string;
  /** From a "Table Number" column, when the export has one. */
  table_number: string | null;
  description: string | null;
  video_url: string | null;
  repo_url: string | null;
  try_it_url: string | null;
  challenges: string[];
  team_size: number | null;
  /** The team's answer to the hardware question: they bring hardware to their table. Null: not asked or blank. */
  hardware: boolean | null;
  submitted_at: string | null;
}

export type ProblemCode =
  | "unknown_track"
  | "missing_track"
  | "new_track"
  | "missing_url"
  | "missing_title"
  | "missing_column"
  | "bad_csv"
  | "duplicate_url"
  | "unknown_status";

export interface Problem {
  /** 1-based data row (the header isn't counted); 0 for the whole file. */
  row: number;
  title: string;
  code: ProblemCode;
  message: string;
  /** A blocking problem stops the whole import until it's fixed. */
  blocking: boolean;
}

export interface ParseSummary {
  /** Data rows in the file (blank lines aren't counted). */
  rows: number;
  /** Rows with a visible "Submitted" status, before de-duplication. */
  submitted: number;
  hidden: number;
  drafts: number;
}

export interface TrackCount extends Track {
  projects: number;
  /** Not one of the event's tracks yet: importing adds it. */
  new: boolean;
}

export interface ParseResult {
  projects: ImportRow[];
  summary: ParseSummary;
  /** Projects per track key, for every track with a project. */
  byTrack: Record<string, number>;
  /** Tracks with a project: the event's tracks first (in their order), then new ones, biggest first. */
  tracks: TrackCount[];
  problems: Problem[];
  /** True when any problem is blocking: nothing may be written. */
  blocked: boolean;
}

export interface ParseOptions {
  /**
   * Organizer fixes: { "<project title>": "<track key>" }. Wins over the CSV.
   * A Submission Url works as the key too, for two projects with the same title.
   */
  trackOverrides?: Record<string, string>;
  /** The event's tracks, in zone order. Default: the five DH27 tracks. */
  knownTracks?: readonly Track[];
}

export const BLOCKING_CODES: ReadonlySet<ProblemCode> = new Set<ProblemCode>([
  "unknown_track",
  "missing_track",
  "missing_url",
  "missing_title",
  "missing_column",
  "bad_csv",
]);

export const COL = {
  title: "Project Title",
  url: "Submission Url",
  status: "Project Status",
  submittedAt: "Project Submitted At",
  about: "About The Project",
  tryIt: '"Try it out" Links',
  video: "Video Demo Link",
  prizes: "Opt-In Prizes",
  teamCount: "Additional Team Member Count",
  repo: "Public Git Hub Repository Link",
  track: "Which Track Are You Submitting To?",
  trackCategory: "Track (Judging Category)",
  table: "Table Number",
} as const;

/**
 * The hardware question (DH27 asks it on Devpost, required): the first column
 * whose header mentions hardware and isn't a track, prize or challenge column.
 * Seating keeps spare seats at hardware teams' tables.
 */
export function hardwareColumn(header: readonly string[]): string | null {
  const h = header.map((x) => x.trim()).find(
    (x) => /\bhardware\b/i.test(x) && !/\btracks?\b|sponsor|challenge|prize|built with/i.test(x)
  );
  return h ?? null;
}

/** Yes/No answers, as Devpost exports them. Anything else (blank, "Maybe"): unknown. */
export function yesNo(value: string | undefined): boolean | null {
  const v = (value ?? "").trim().toLowerCase();
  if (/^(yes|y|true|1)\b/.test(v)) return true;
  if (/^(no|n|false|0)\b/.test(v)) return false;
  return null;
}

/**
 * Track columns, best first: the 2027 question, the judging category, 2026's
 * first-track question, then any other column naming a track. Second-track
 * questions only fill in when the first is blank. Sponsor challenges and prize
 * columns aren't tracks.
 */
export function trackColumns(header: readonly string[]): { primary: string[]; secondary: string[] } {
  const names = header.map((h) => h.trim()).filter((h) => h !== "");
  const isTrack = (h: string) => /\btracks?\b/i.test(h) && !/sponsor|challenge|prize/i.test(h);
  const second = (h: string) => /\b(second|2nd|other|additional)\b/i.test(h);
  const rank = (h: string) =>
    h === COL.track ? 0 : h === COL.trackCategory ? 1 : /\b(first|1st|main|primary)\b/i.test(h) ? 2 : 3;
  const primary = names.filter((h) => isTrack(h) && !second(h)).sort((a, b) => rank(a) - rank(b));
  const secondary = names.filter((h) => isTrack(h) && second(h));
  return { primary: [...new Set(primary)], secondary: [...new Set(secondary)] };
}

const REQUIRED_COLUMNS = [COL.title, COL.url, COL.status];

// ---------------------------------------------------------------------------
// CSV (RFC 4180, lenient)

/** Rows of cells. Handles quotes, "" escapes, newlines in quotes, CRLF/LF/CR and a BOM. */
export function parseCsv(text: string): string[][] {
  return readCsv(text).rows;
}

function readCsv(text: string): { rows: string[][]; unterminated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === "") {
      quoted = true;
      i++;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      i++;
    } else if (ch === "\r" || ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else {
      // A stray quote mid-cell, or text after a closing quote, is kept as is.
      cell += ch;
      i++;
    }
  }
  // Last record, when the file doesn't end with a newline.
  if (cell !== "" || row.length > 0 || quoted) {
    row.push(cell);
    rows.push(row);
  }
  return { rows, unterminated: quoted };
}

// ---------------------------------------------------------------------------
// Cells

const NOTHING = new Set(["", "-", "n/a", "na", "none", "null"]);

/** Trimmed text, or null for blank and placeholder values ("N/A", "-"). */
function blank(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  return NOTHING.has(v.toLowerCase()) ? null : v;
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "" && !NOTHING.has(s.toLowerCase()));
}

function firstUrl(value: string | undefined): string | null {
  const m = /https?:\/\/[^\s,]+/i.exec(value ?? "");
  return m ? m[0] : null;
}

function teamSize(value: string | undefined): number | null {
  const v = (value ?? "").trim();
  if (!/^\d+$/.test(v)) return null;
  return Number(v) + 1;
}

// ---------------------------------------------------------------------------
// Tracks

function trackKey(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[&+/]/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

// Normalized spellings (see trackKey) -> key. "&", "and", "/" and "+" are the
// same; so are case, spacing and the key itself ("finance", "social_good").
const TRACK_ALIASES: Record<string, TrackKey> = {};
for (const [key, names] of Object.entries({
  social_good: ["Social Good"],
  biotech_life_sciences: [
    "Biotech & Life Sciences",
    "Biotech Life Sciences",
    "Biotechnology & Life Sciences",
    "Bio Tech & Life Sciences",
    "Biotech & Life Science",
  ],
  defense_cybersecurity: [
    "Defense & Cybersecurity",
    "Defense Cybersecurity",
    "Defence & Cybersecurity",
    "Defense & Cyber Security",
    "Defence & Cyber Security",
  ],
  finance: ["Finance"],
  entertainment: ["Entertainment"],
} as Record<TrackKey, string[]>)) {
  for (const name of names) TRACK_ALIASES[trackKey(name)] = key as TrackKey;
}

/** A track name or key -> its key, or null when it isn't a DataHacks 2027 track. */
export function normalizeTrack(value: string | null | undefined): TrackKey | null {
  if (!value) return null;
  return TRACK_ALIASES[trackKey(value)] ?? null;
}

/**
 * Any track name -> its key: a DH27 spelling keeps its DH27 key, a known
 * track's name or key maps to that track, anything else gets a key made from
 * the name ("AI/ML" -> "ai_and_ml"; "Hardware & IoT" and "Hardware + IoT" both
 * -> "hardware_and_iot"). Null when there's no name in it.
 */
export function trackKeyFor(value: string | null | undefined, known: readonly Track[] = TRACKS): string | null {
  const norm = trackKey(value ?? "");
  if (!norm) return null;
  const dh27 = TRACK_ALIASES[norm];
  if (dh27) return dh27;
  for (const t of known) if (trackKey(t.name) === norm || trackKey(t.key) === norm) return t.key;
  const slug = norm.replace(/ /g, "_").slice(0, 60).replace(/_+$/, "");
  return /^[a-z0-9]/.test(slug) ? slug : null;
}

// " (1st place)" or " – 1st Place" at the end of a prize name.
const PLACE = /\s*(?:\(\s*\d+\s*(?:st|nd|rd|th)\s+place\s*\)|[–—-]\s*\d+\s*(?:st|nd|rd|th)\s+place)\s*$/i;

/**
 * A track named by an opt-in prize, or null: "Data Analytics track" (2026) and
 * "[Track] Finance – 1st Place" (2027's labels) both name one.
 */
function prizeTrack(prize: string): string | null {
  const p = prize.trim();
  const labelled = /^\[\s*track\s*\]\s*(.*)$/i.exec(p);
  const name = labelled ? labelled[1].replace(PLACE, "") : /^(.*?)\s+track$/i.exec(p)?.[1];
  return name?.trim() || null;
}

/** Tracks listed among the opt-in prizes, in order. */
function prizeTracks(value: string): string[] {
  return list(value).map(prizeTrack).filter((t): t is string => t !== null);
}

/**
 * The sponsor challenges a team opted into: track prizes left out, the
 * "[Challenge]" label and the place dropped, one entry per challenge.
 * "[Challenge] Qualcomm: Edge AI (1st place), [Challenge] Qualcomm: Edge AI (2nd place)"
 * -> ["Qualcomm: Edge AI"].
 */
export function prizeChallenges(value: string | undefined): string[] {
  const out: string[] = [];
  for (const prize of list(value)) {
    if (prizeTrack(prize) !== null) continue;
    const name = prize.replace(/^\[\s*challenge\s*\]\s*/i, "").replace(PLACE, "").trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** "Biotech & Life Sciences" for "biotech_life_sciences". */
export const trackName = (key: TrackKey): string => TRACKS.find((t) => t.key === key)!.name;

// ---------------------------------------------------------------------------
// Description

const TEMPLATE_HEADING =
  /^(inspiration|what it does|how we built it|challenges we ran into|accomplishments that we['’]re proud of|what we learned|what['’]s next for\b.*)$/i;

/**
 * "About The Project" without Devpost's empty template headings. Devpost
 * pre-fills "## Inspiration" … "## What's next for <title>"; teams that type
 * below them export with the empty template first. Headings with a body stay.
 */
export function cleanDescription(about: string | undefined): string | null {
  const lines = (about ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const heading = /^##[ \t]+(.*?)[ \t]*$/.exec(lines[i]);
    if (!heading) {
      out.push(lines[i]);
      i++;
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !/^##[ \t]/.test(lines[end])) end++;
    const body = lines.slice(i + 1, end);
    const empty = body.every((l) => l.trim() === "");
    if (!(empty && TEMPLATE_HEADING.test(heading[1]))) out.push(...lines.slice(i, end));
    i = end;
  }
  const text = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return text === "" ? null : text;
}

// ---------------------------------------------------------------------------
// Time

/** Day of month of the nth Sunday (n >= 1) of a month (1-12). */
function nthSunday(year: number, month: number, n: number): number {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((7 - first) % 7) + 7 * (n - 1);
}

/** US Eastern offset for a local wall time: EDT from 2 AM on March's 2nd Sunday to 2 AM on November's 1st. */
function easternOffset(y: number, mo: number, d: number, h: number): string {
  const start = nthSunday(y, 3, 2);
  const end = nthSunday(y, 11, 1);
  const afterStart = mo > 3 || (mo === 3 && (d > start || (d === start && h >= 2)));
  const beforeEnd = mo < 11 || (mo === 11 && (d < end || (d === end && h < 2)));
  return afterStart && beforeEnd ? "-04:00" : "-05:00";
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/**
 * Devpost's "MM/DD/YYYY HH:MM:SS" (always US Eastern) -> ISO 8601 with the
 * offset, e.g. "01/17/2027 14:17:48" -> "2027-01-17T14:17:48-05:00". Null if blank or invalid.
 */
export function easternToIso(value: string | undefined): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec((value ?? "").trim());
  if (!m) return null;
  const [mo, d, y, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number);
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return null;
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d < 1 || d > daysInMonth) return null;
  return `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}${easternOffset(y, mo, d, h)}`;
}

// ---------------------------------------------------------------------------
// The import

export function parseDevpostCsv(text: string, opts: ParseOptions = {}): ParseResult {
  const problems: Problem[] = [];
  const add = (row: number, title: string, code: ProblemCode, message: string) =>
    problems.push({ row, title, code, message, blocking: BLOCKING_CODES.has(code) });
  const summary: ParseSummary = { rows: 0, submitted: 0, hidden: 0, drafts: 0 };
  const known = opts.knownTracks ?? TRACKS;
  const done = (projects: ImportRow[]): ParseResult => {
    const counts = new Map<string, { name: string; projects: number }>();
    for (const p of projects) {
      const c = counts.get(p.track) ?? { name: p.track_name, projects: 0 };
      c.projects++;
      counts.set(p.track, c);
    }
    const order = new Map(known.map((t, i) => [t.key, i]));
    const tracks: TrackCount[] = [...counts.entries()]
      .map(([key, c]) => ({ key, name: known.find((t) => t.key === key)?.name ?? c.name, projects: c.projects, new: !order.has(key) }))
      .sort((a, b) =>
        (order.get(a.key) ?? Infinity) - (order.get(b.key) ?? Infinity) ||
        b.projects - a.projects ||
        a.name.localeCompare(b.name));
    for (const t of tracks.filter((t) => t.new)) {
      add(0, "", "new_track",
        `"${t.name}" isn't one of this event's tracks yet. Importing adds it as a track (${t.projects} project${t.projects === 1 ? "" : "s"}).`);
    }
    const byTrack = Object.fromEntries(tracks.map((t) => [t.key, t.projects]));
    return { projects, summary, byTrack, tracks, problems, blocked: problems.some((p) => p.blocking) };
  };

  const csv = readCsv(text);
  const [header = [], ...body] = csv.rows;
  const records = body.filter((r) => r.some((c) => c.trim() !== ""));
  summary.rows = records.length;
  if (csv.unterminated) {
    add(records.length, "", "bad_csv", "A quoted cell never closes, so the file looks cut off. Download the export again.");
  }

  const index = new Map<string, number>();
  header.forEach((name, i) => {
    const key = name.trim();
    if (!index.has(key)) index.set(key, i);
  });
  const missing = REQUIRED_COLUMNS.filter((c) => !index.has(c));
  if (missing.length > 0) {
    for (const c of missing) {
      add(0, "", "missing_column", `The file has no "${c}" column. Upload Devpost's projects export.`);
    }
    return done([]);
  }
  const cell = (r: string[], col: string) => {
    const i = index.get(col);
    return i === undefined ? "" : (r[i] ?? "");
  };

  const cols = trackColumns(header);
  const hardwareCol = hardwareColumn(header);
  // Each track key's most common spelling in this file, for its name.
  const spellings = new Map<string, Map<string, number>>();
  const resolve = (raw: string): string | null => {
    const key = trackKeyFor(raw, known);
    if (key) {
      const m = spellings.get(key) ?? new Map<string, number>();
      m.set(raw, (m.get(raw) ?? 0) + 1);
      spellings.set(key, m);
    }
    return key;
  };
  const nameOf = (key: string): string => {
    const k = known.find((t) => t.key === key) ?? TRACKS.find((t) => t.key === key);
    if (k) return k.name;
    const m = [...(spellings.get(key) ?? new Map<string, number>()).entries()];
    m.sort((a, b) => b[1] - a[1]);
    return (m[0]?.[0] ?? key).slice(0, 80);
  };

  const overrides = new Map<string, string>();
  for (const [title, track] of Object.entries(opts.trackOverrides ?? {})) overrides.set(title.trim(), track);

  // 1. Status. Only visible submissions go on.
  const judged: { row: number; r: string[] }[] = [];
  records.forEach((r, i) => {
    const row = i + 1;
    const status = cell(r, COL.status).trim();
    const s = status.toLowerCase();
    if (s.startsWith("submitted")) {
      if (s.includes("(hidden)")) summary.hidden++;
      else {
        summary.submitted++;
        judged.push({ row, r });
      }
    } else if (s === "draft") {
      summary.drafts++;
    } else {
      add(row, cell(r, COL.title).trim(), "unknown_status", `Status "${status}" isn't Submitted or Draft, so this row was skipped.`);
    }
  });

  // 2. The same Submission Url twice: the last row wins.
  const lastRowFor = new Map<string, number>();
  for (const { row, r } of judged) {
    const url = cell(r, COL.url).trim();
    if (url) lastRowFor.set(url, row);
  }

  // 3. Each remaining row.
  const projects: ImportRow[] = [];
  const overridden: { row: number; title: string; picked: string; project: ImportRow }[] = [];
  for (const { row, r } of judged) {
    const title = cell(r, COL.title).trim();
    const url = cell(r, COL.url).trim();
    if (url && lastRowFor.get(url) !== row) {
      const kept = lastRowFor.get(url)!;
      add(row, title, "duplicate_url", `Same Submission Url as row ${kept}; row ${kept} was kept.`);
      continue;
    }

    let ok = true;
    if (!title) {
      add(row, title, "missing_title", "This submission has no project title.");
      ok = false;
    }
    if (!url) {
      add(row, title, "missing_url", "This submission has no Submission Url.");
      ok = false;
    }

    let track: string | null = null;
    let picked: string | null = null;
    const override = overrides.get(url) ?? overrides.get(title);
    if (override !== undefined) {
      track = trackKeyFor(override, known);
      picked = override;
      if (!track) add(row, title, "unknown_track", `The track picked for this project ("${override}") isn't a track.`);
    } else {
      const raw =
        [...cols.primary, ...cols.secondary].map((c) => cell(r, c).trim()).find((v) => v !== "") ??
        prizeTracks(cell(r, COL.prizes))[0] ?? "";
      if (!raw) add(row, title, "missing_track", "No track given. Pick one for this project.");
      else track = resolve(raw);
    }
    if (!ok || !track) continue;

    const project: ImportRow = {
      devpost_url: url,
      title,
      track,
      track_name: track,
      table_number: blank(cell(r, COL.table))?.slice(0, 20) ?? null,
      description: cleanDescription(cell(r, COL.about)),
      video_url: blank(cell(r, COL.video)),
      repo_url: blank(cell(r, COL.repo)),
      try_it_url: firstUrl(cell(r, COL.tryIt)),
      challenges: prizeChallenges(cell(r, COL.prizes)),
      team_size: teamSize(cell(r, COL.teamCount)),
      hardware: hardwareCol ? yesNo(cell(r, hardwareCol)) : null,
      submitted_at: easternToIso(cell(r, COL.submittedAt)),
    };
    projects.push(project);
    if (picked !== null) overridden.push({ row, title, picked, project });
  }

  // An override must name a real track: one the event has, a DH27 track, or one a team in this file ticked.
  const real = new Set<string>([...known.map((t) => t.key), ...TRACKS.map((t) => t.key), ...spellings.keys()]);
  const dropped = new Set<ImportRow>();
  for (const o of overridden) {
    if (real.has(o.project.track)) continue;
    add(o.row, o.title, "unknown_track", `The track picked for this project ("${o.picked}") isn't one of the tracks.`);
    dropped.add(o.project);
  }
  const kept = projects.filter((p) => !dropped.has(p));
  for (const p of kept) p.track_name = nameOf(p.track);
  return done(kept);
}

