// Seating for judging (organizer console → Seating).
//
// Packs the imported teams onto the room's tables (seating.ts): each track gets
// its own run of tables in one half of the room, teams share tables to fill
// them, and hardware teams keep spare seats on aisle or section-end tables.
// A preview writes nothing; a commit saves every team's spot ("23A") as its
// table number with judging_set_tables, all at once, with the room (for the
// judges' floor map).
//
// POST { event_id, commit: boolean,
//        layout?: { rows?: 10, per_half_row?: 4 },   (Price Center West Ballroom)
//        track_order?: [track keys]                  (default: the event's track order)
//        solo_hardware?: boolean,                    (default true)
//        extra_teams?: 0-200,                        (preview only: placeholder teams of 4)
//        mode?: "full" | "new" }                     (default "full")
//      Authorization: the organizer's own session
//   mode "full" -> { mode, layout, plan, unknown_sizes, extra_teams, committed?: { updated } }
//      plan = seatTeams' plan: assignments (team_id = project id), sections, halves,
//             tables, unplaced, hardware, warnings, totals
//      extra_teams = { count, ids, by_track: [{ track, teams }] }: placeholder teams of 4,
//             spread over the tracks by their team counts, to see whether a later, bigger
//             export would still fit. They are in the plan under those ids and never saved:
//             a commit with extra_teams is refused (400).
//   mode "new" -> { mode, layout, room, placements, unplaced, tables, kept, unknown_sizes,
//                   warnings, totals, committed?: { updated } }
//      Seats only the active projects with no table yet (imported after seating) on free
//      seats (seatNewTeams); nobody else moves. The room is the saved one (settings.room).
//      A commit writes every active project's spot through judging_set_tables with no room,
//      so the saved room stays. Nothing to seat is a no-op (committed.updated = 0).
//   A commit when some teams don't fit is refused (409 doesnt_fit, with unplaced) and
//   writes nothing.
//   Errors are { error, code }: bad_request (400), method (405), not_organizer (403),
//   doesnt_fit (409), stale (409), db (500).
//
// Every check runs in the database as the caller (anon key + their token);
// nothing here uses the service role.
//
// SUPABASE_URL and SUPABASE_ANON_KEY are provided by Supabase.
// Deploy: supabase functions deploy judging-seat

import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import {
  extraTeams, type NewTeamsPlan, seatNewTeams, seatTeams, SeatingInputError, type SeatingPlan, type SeatingTeam,
} from "./seating.ts";
import { pcWestBallroom } from "./layouts/pc-west-ballroom.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const fail = (status: number, code: string, error: string, more: Record<string, unknown> = {}) =>
  json({ error, code, ...more }, status);

const notOrganizer = () => fail(403, "not_organizer", "This account isn't an organizer for this event.");

const isNotAuthorized = (error: { message?: string; code?: string }) =>
  error.code === "42501" || /not authorized|permission denied/i.test(error.message ?? "");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[a-z0-9][a-z0-9_]{0,59}$/;

type Input = {
  eventId: string;
  commit: boolean;
  mode: "full" | "new";
  rows: number;
  perHalfRow: number;
  trackOrder: string[] | null;
  soloHardware: boolean;
  extraTeams: number;
};

const MAX_EXTRA_TEAMS = 200;

const whole = (v: unknown, def: number, min: number, max: number): number | null => {
  if (v === undefined || v === null) return def;
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;
};

function readInput(body: unknown): Input | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "Send JSON { event_id, commit }.";
  const b = body as Record<string, unknown>;
  if (typeof b.event_id !== "string" || !UUID.test(b.event_id)) return "event_id must be a uuid.";
  if (b.commit !== undefined && typeof b.commit !== "boolean") return "commit must be true or false.";
  const layout = (b.layout ?? {}) as Record<string, unknown>;
  if (typeof layout !== "object" || Array.isArray(layout)) return "layout must be { rows, per_half_row }.";
  const rows = whole(layout.rows, 10, 1, 40);
  const perHalfRow = whole(layout.per_half_row, 4, 1, 12);
  if (rows === null || perHalfRow === null) return "layout.rows must be 1-40 and layout.per_half_row 1-12.";
  let trackOrder: string[] | null = null;
  if (b.track_order !== undefined && b.track_order !== null) {
    if (!Array.isArray(b.track_order) || b.track_order.length > 50 ||
        !b.track_order.every((k) => typeof k === "string" && KEY.test(k))) {
      return "track_order must be a list of track keys.";
    }
    trackOrder = b.track_order as string[];
  }
  if (b.solo_hardware !== undefined && typeof b.solo_hardware !== "boolean") return "solo_hardware must be true or false.";
  if (b.mode !== undefined && b.mode !== null && b.mode !== "full" && b.mode !== "new") return 'mode must be "full" or "new".';
  const mode = b.mode === "new" ? "new" : "full";
  const extra = whole(b.extra_teams, 0, 0, MAX_EXTRA_TEAMS);
  if (extra === null) return `extra_teams must be a whole number from 0 to ${MAX_EXTRA_TEAMS}.`;
  if (extra > 0 && b.commit === true) return "extra_teams is for previews only: they are placeholders and are never saved. Commit without it.";
  if (extra > 0 && mode === "new") return 'extra_teams only goes with a full seating preview, not mode "new".';
  return {
    eventId: b.event_id, commit: b.commit === true, mode, rows, perHalfRow, trackOrder,
    soloHardware: b.solo_hardware !== false, extraTeams: extra,
  };
}

type ConsoleProject = {
  id: string; title: string; track: string; status: string; team_size: number | null; hardware: boolean | null;
  table_number: string | null;
};
type ConsoleData = {
  tracks?: { key: string }[];
  projects?: ConsoleProject[];
  settings?: { room?: { rows?: unknown; per_half_row?: unknown; seats?: unknown } | null };
};

/** settings.room when it's a room judging_set_tables would take, else null. */
function savedRoom(room: unknown): { rows: number; per_half_row: number; seats: number } | null {
  if (!room || typeof room !== "object" || Array.isArray(room)) return null;
  const r = room as Record<string, unknown>;
  const rows = whole(r.rows, -1, 1, 40);
  const perHalfRow = whole(r.per_half_row, -1, 1, 12);
  const seats = whole(r.seats, 6, 1, 20);
  if (rows === null || rows < 0 || perHalfRow === null || perHalfRow < 0 || seats === null) return null;
  return { rows, per_half_row: perHalfRow, seats };
}

const hasSpot = (p: ConsoleProject) => typeof p.table_number === "string" && p.table_number.trim() !== "";

/** The event's tracks in the asked order: asked ones first (if real), then the rest, then any track only projects use. */
function zoneOrder(eventTracks: string[], asked: string[] | null, projectTracks: string[]): string[] {
  const out: string[] = [];
  const add = (k: string) => { if (!out.includes(k)) out.push(k); };
  const real = new Set([...eventTracks, ...projectTracks]);
  for (const k of asked ?? []) if (real.has(k)) add(k);
  for (const k of eventTracks) add(k);
  for (const k of projectTracks) add(k);
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail(405, "method", "POST only.");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail(400, "bad_request", "Send JSON { event_id, commit }.");
  }
  const input = readInput(body);
  if (typeof input === "string") return fail(400, "bad_request", input);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await db.rpc("judging_console", { p_event_id: input.eventId });
  if (error) {
    if (isNotAuthorized(error)) return notOrganizer();
    console.error("judging_console:", error.code ?? "", error.message ?? "");
    return fail(500, "db", "Couldn't read the projects. Try again.");
  }
  const c = (data ?? {}) as ConsoleData;
  const all = c.projects ?? [];
  const projects = all.filter((p) => p.status === "active");
  const tracks = zoneOrder((c.tracks ?? []).map((t) => t.key), input.trackOrder, [...new Set(projects.map((p) => p.track))]);
  if (input.mode === "new") return seatNew(db, input, c, all, projects, tracks);

  const unknownSizes = projects.filter((p) => !p.team_size).length;
  // No team size on Devpost: seat for a full team of 4 rather than run out of chairs.
  const teams: SeatingTeam[] = projects.map((p) => ({ id: p.id, track: p.track, size: p.team_size || 4, hardware: p.hardware === true }));
  const extras = extraTeams(input.extraTeams, tracks, teams);

  const layout = pcWestBallroom({ rows: input.rows, perHalfRow: input.perHalfRow });
  let plan: SeatingPlan;
  try {
    plan = seatTeams({ tracks, teams: [...teams, ...extras] }, layout, { soloHardware: input.soloHardware });
  } catch (e) {
    if (e instanceof SeatingInputError) return fail(400, "bad_request", e.message);
    console.error("seating:", e instanceof Error ? e.message : String(e));
    return fail(500, "db", "Seating failed. Nothing was saved.");
  }

  const byTrack = new Map<string, number>();
  for (const x of extras) byTrack.set(x.track, (byTrack.get(x.track) ?? 0) + 1);
  const answer = {
    mode: "full",
    layout,
    plan,
    unknown_sizes: unknownSizes,
    extra_teams: { count: extras.length, ids: extras.map((x) => x.id), by_track: [...byTrack].map(([track, n]) => ({ track, teams: n })) },
  };
  if (!input.commit) return json(answer);
  if (plan.unplaced.length > 0) {
    return fail(409, "doesnt_fit",
      `${plan.unplaced.length} teams don't fit in this room. Nothing was saved; add tables or change the layout first.`);
  }
  if (plan.assignments.length === 0) return fail(400, "bad_request", "There are no active projects to seat.");

  const saved = await saveTables(
    db, input.eventId, plan.assignments.map((a) => ({ project_id: a.team_id, table_number: a.spot })),
    // Kept with the plan so the judge app draws the same room.
    { rows: input.rows, per_half_row: input.perHalfRow, seats: layout.tables[0]?.seats ?? 6 },
  );
  if (saved instanceof Response) return saved;
  return json({ ...answer, committed: { updated: saved } });
});

// What the handler uses of the client (judging_set_tables only).
type Db = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };

/** judging_set_tables: the number of projects updated, or the error response. */
async function saveTables(
  db: Db, eventId: string, tables: { project_id: string; table_number: string }[], room: Record<string, number> | null,
): Promise<number | null | Response> {
  const { data: saved, error: saveError } = await db.rpc("judging_set_tables", { p_event_id: eventId, p_tables: tables, p_room: room });
  if (saveError) {
    if (isNotAuthorized(saveError)) return notOrganizer();
    console.error("judging_set_tables:", saveError.code ?? "", saveError.message ?? "");
    // The plan checks (stale plan, a project left out) are meant for the organizer.
    if (saveError.code === "P0001") return fail(409, "stale", saveError.message ?? "The plan is out of date. Run seating again.");
    return fail(500, "db", "Couldn't save the seating. Nothing changed; try again.");
  }
  return (saved as { updated?: number } | null)?.updated ?? null;
}

/** mode "new": seat the active projects with no table on free seats, moving nobody. */
async function seatNew(
  db: Db, input: Input, c: ConsoleData, all: ConsoleProject[], projects: ConsoleProject[], tracks: string[],
): Promise<Response> {
  // The saved room, so the new spots are tables judges see on their map.
  const room = savedRoom(c.settings?.room) ?? { rows: input.rows, per_half_row: input.perHalfRow, seats: 6 };
  const layout = pcWestBallroom({ rows: room.rows, perHalfRow: room.per_half_row, seats: room.seats });
  const unseated = projects.filter((p) => !hasSpot(p));
  const title = new Map(all.map((p) => [p.id, p.title]));
  let plan: NewTeamsPlan;
  try {
    plan = seatNewTeams(
      {
        tracks,
        // Withdrawn projects keep their letter: their table card may be printed already.
        seated: all.filter(hasSpot).map((p) => ({
          id: p.id, track: p.track, size: p.team_size || 4, hardware: p.hardware === true, spot: p.table_number!,
          active: p.status === "active",
        })),
        teams: unseated.map((p) => ({ id: p.id, track: p.track, size: p.team_size || 4, hardware: p.hardware === true })),
      },
      layout,
    );
  } catch (e) {
    if (e instanceof SeatingInputError) return fail(400, "bad_request", e.message);
    console.error("seating new:", e instanceof Error ? e.message : String(e));
    return fail(500, "db", "Seating failed. Nothing was saved.");
  }
  const answer = {
    mode: "new",
    layout,
    room,
    placements: plan.placements.map((p) => ({ ...p, title: title.get(p.team_id) ?? null })),
    unplaced: plan.unplaced.map((u) => ({ ...u, title: title.get(u.team_id) ?? null })),
    tables: plan.tables,
    kept: projects.length - unseated.length,
    unknown_sizes: unseated.filter((p) => !p.team_size).length,
    warnings: plan.warnings,
    totals: plan.totals,
  };
  if (!input.commit) return json(answer);
  if (plan.unplaced.length > 0) {
    const names = answer.unplaced.map((u) => u.title ?? u.team_id);
    return fail(409, "doesnt_fit",
      `${names.length} ${names.length === 1 ? "team doesn't" : "teams don't"} fit on a free seat: ${names.join(", ")}. Nothing was saved.`,
      { unplaced: answer.unplaced });
  }
  if (plan.placements.length === 0) return json({ ...answer, committed: { updated: 0 } });

  const spot = new Map(plan.placements.map((p) => [p.team_id, p.spot]));
  const saved = await saveTables(
    db, input.eventId,
    // Every active project, as judging_set_tables wants: the seated ones at their own spot.
    projects.map((p) => ({ project_id: p.id, table_number: hasSpot(p) ? p.table_number!.trim() : spot.get(p.id)! })),
    null,
  );
  if (saved instanceof Response) return saved;
  return json({ ...answer, committed: { updated: saved } });
}
