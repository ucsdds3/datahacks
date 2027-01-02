// Devpost import for judging (organizer console → Import).
//
// The organizer uploads Devpost's projects export. A dry run shows what would
// be imported; a commit writes the projects with judging_import_projects.
//
// POST { event_id, csv, track_overrides?: { "<project title>": "<track key>" },
//        known_tracks?: [{ key, name }] (the event's tracks, from the console), commit: boolean }
//      Authorization: the organizer's own session
//      (a Submission Url also works as an override key, for repeated titles)
//   -> { summary: { rows, submitted, hidden, drafts, new, existing },
//        by_track: { social_good: n, ... },
//        tracks: [{ key, name, projects, new }]  (new: importing adds the track to the event),
//        problems: [{ row, title, code, message, blocking }],
//        preview: [{ devpost_url, title, track, track_name, table_number, challenges }],
//        blocked,
//        committed?: { inserted: [{ id, title, track, table_number }], skipped_existing } }
//   A dry run (commit false) writes nothing; new and existing are null until a commit.
//   A blocking problem (a missing track, an override that isn't a track, no url or title, a broken file)
//   makes a commit a no-op: the answer has the problems and no `committed`.
//   Errors are { error, code }: bad_request (400), too_big (413), method (405),
//   not_organizer (403), db (500).
//
// Every check runs in the database as the caller (anon key + their token);
// nothing here uses the service role. The parser is devpost.ts.
//
// SUPABASE_URL and SUPABASE_ANON_KEY are provided by Supabase.
// Deploy: supabase functions deploy judging-import

import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { parseDevpostCsv, type Track } from "./devpost.ts";

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_OVERRIDES = 2000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const fail = (status: number, code: string, error: string) => json({ error, code }, status);

const notOrganizer = () => fail(403, "not_organizer", "This account isn't an organizer for this event.");

/** The body, or null when it's over `max` bytes. Stops reading at the cap. */
async function readBody(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (declared > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

type Input = {
  eventId: string;
  csv: string;
  overrides: Record<string, string>;
  knownTracks: Track[] | undefined;
  commit: boolean;
};
const MAX_TRACKS = 50;

function readInput(body: unknown): Input | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "Send JSON { event_id, csv, commit }.";
  const b = body as Record<string, unknown>;
  if (typeof b.event_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.event_id)) {
    return "event_id must be a uuid.";
  }
  if (typeof b.csv !== "string" || b.csv.trim() === "") return "csv must be the export's text.";
  const overrides: Record<string, string> = {};
  if (b.track_overrides !== undefined && b.track_overrides !== null) {
    const o = b.track_overrides;
    if (typeof o !== "object" || Array.isArray(o)) return "track_overrides must be { title: track key }.";
    const entries = Object.entries(o as Record<string, unknown>);
    if (entries.length > MAX_OVERRIDES) return "Too many track_overrides.";
    for (const [title, track] of entries) {
      if (typeof track !== "string") return "Each track override must be a track key.";
      overrides[title] = track;
    }
  }
  let knownTracks: Track[] | undefined;
  if (b.known_tracks !== undefined && b.known_tracks !== null) {
    const k = b.known_tracks;
    if (!Array.isArray(k) || k.length > MAX_TRACKS) return "known_tracks must be a list of { key, name }.";
    knownTracks = [];
    for (const t of k) {
      const key = (t as Record<string, unknown>)?.key;
      const name = (t as Record<string, unknown>)?.name;
      if (typeof key !== "string" || !/^[a-z0-9][a-z0-9_]{0,59}$/.test(key)) return "Each known track needs a key.";
      knownTracks.push({ key, name: typeof name === "string" && name.trim() !== "" ? name.trim().slice(0, 80) : key });
    }
  }
  if (b.commit !== undefined && typeof b.commit !== "boolean") return "commit must be true or false.";
  return { eventId: b.event_id, csv: b.csv, overrides, knownTracks, commit: b.commit === true };
}

// "Not authorized" comes from the organizer check; 42501 (permission denied)
// from a caller who isn't signed in, since the judging functions aren't granted to anon.
const isNotAuthorized = (error: { message?: string; code?: string }) =>
  error.code === "42501" || /not authorized|permission denied/i.test(error.message ?? "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail(405, "method", "POST only.");

  const bytes = await readBody(req, MAX_BODY_BYTES);
  if (bytes === null) return fail(413, "too_big", "The upload is over 5 MB.");
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return fail(400, "bad_request", "Send JSON { event_id, csv, commit }.");
  }
  const input = readInput(body);
  if (typeof input === "string") return fail(400, "bad_request", input);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Organizers only, for the dry run too. judging_import_projects checks again.
  const { data: staff, error: staffError } = await db.rpc("is_event_staff", { eid: input.eventId });
  if (staffError) {
    console.error("is_event_staff:", staffError.code ?? "", staffError.message ?? "");
    return fail(500, "db", "Couldn't check who's asking. Try again.");
  }
  if (staff !== true) return notOrganizer();

  const parsed = parseDevpostCsv(input.csv, { trackOverrides: input.overrides, knownTracks: input.knownTracks });
  const answer = {
    summary: { ...parsed.summary, new: null as number | null, existing: null as number | null },
    by_track: parsed.byTrack,
    tracks: parsed.tracks,
    problems: parsed.problems,
    preview: parsed.projects.map((p) => ({
      devpost_url: p.devpost_url,
      title: p.title,
      track: p.track,
      track_name: p.track_name,
      table_number: p.table_number,
      challenges: p.challenges,
    })),
    blocked: parsed.blocked,
  };
  if (!input.commit || parsed.blocked) return json(answer);

  // Rows go in track order (the event's tracks, then new ones biggest first):
  // the database adds new tracks in the order it first meets them.
  const rank = new Map(parsed.tracks.map((t, i) => [t.key, i]));
  const rows = [...parsed.projects].sort((a, b) => (rank.get(a.track) ?? 0) - (rank.get(b.track) ?? 0));
  const { data, error } = await db.rpc("judging_import_projects", {
    p_event_id: input.eventId,
    p_rows: rows,
  });
  if (error) {
    if (isNotAuthorized(error)) return notOrganizer();
    console.error("judging_import_projects:", error.code ?? "", error.message ?? "");
    return fail(500, "db", "Couldn't save the projects. Nothing was imported; try again.");
  }
  const committed = (data ?? {}) as { inserted?: { id: string; title: string; track: string; table_number: number | null }[]; skipped_existing?: number };
  answer.summary.new = committed.inserted?.length ?? 0;
  answer.summary.existing = committed.skipped_existing ?? 0;
  return json({ ...answer, committed: { inserted: committed.inserted ?? [], skipped_existing: answer.summary.existing } });
});
