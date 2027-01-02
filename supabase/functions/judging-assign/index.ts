// Judge assignments for judging (organizer console → Assignments).
//
// Reads judging_solver_input, runs the solver (solver.ts) and saves the proposal as
// a draft run with judging_save_run. Nothing goes live until the organizer publishes
// the run (judging_publish_run).
//
// POST { event_id, action: "initial" | "fill" | "reassign", attendee_id? }
//      Authorization: the organizer's own session
//      initial    a fresh plan for every checked-in judge (publishing replaces live rows)
//      fill       late judges and new projects; only adds rows
//      reassign   attendee_id's unscored rows go to other judges in the same track
//   -> { run_id, report, add_count, deactivate_count }
//      report = { tracks: [{ track, judges, projects, min_coverage, mean_load, max_load,
//                            anchors, connected }], warnings: [...] }
//   Errors are { error, code }: bad_request (400), method (405), not_organizer (403),
//   db (500), solver (500).
//
// Every check runs in the database as the caller (anon key + their token);
// nothing here uses the service role.
//
// SUPABASE_URL and SUPABASE_ANON_KEY are provided by Supabase.
// Deploy: supabase functions deploy judging-assign

import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { solveFill, solveInitial, solveReassign, SolverInputError, type Proposal, type SolverInput } from "./solver.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const fail = (status: number, code: string, error: string) => json({ error, code }, status);

const notOrganizer = () => fail(403, "not_organizer", "This account isn't an organizer for this event.");

// "Not authorized" comes from the organizer check; 42501 (permission denied)
// from a caller who isn't signed in, since the judging functions aren't granted to anon.
const isNotAuthorized = (error: { message?: string; code?: string }) =>
  error.code === "42501" || /not authorized|permission denied/i.test(error.message ?? "");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONS = ["initial", "fill", "reassign"] as const;
type Action = (typeof ACTIONS)[number];
type Input = { eventId: string; action: Action; attendeeId: string | null };

function readInput(body: unknown): Input | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "Send JSON { event_id, action }.";
  const b = body as Record<string, unknown>;
  if (typeof b.event_id !== "string" || !UUID.test(b.event_id)) return "event_id must be a uuid.";
  if (typeof b.action !== "string" || !(ACTIONS as readonly string[]).includes(b.action)) {
    return 'action must be "initial", "fill" or "reassign".';
  }
  const action = b.action as Action;
  if (action !== "reassign") return { eventId: b.event_id, action, attendeeId: null };
  if (typeof b.attendee_id !== "string" || !UUID.test(b.attendee_id)) return "reassign needs attendee_id, a uuid.";
  return { eventId: b.event_id, action, attendeeId: b.attendee_id };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail(405, "method", "POST only.");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail(400, "bad_request", "Send JSON { event_id, action }.");
  }
  const input = readInput(body);
  if (typeof input === "string") return fail(400, "bad_request", input);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: solverInput, error: inputError } = await db.rpc("judging_solver_input", { p_event_id: input.eventId });
  if (inputError) {
    if (isNotAuthorized(inputError)) return notOrganizer();
    console.error("judging_solver_input:", inputError.code ?? "", inputError.message ?? "");
    return fail(500, "db", "Couldn't read the judges and projects. Try again.");
  }

  const solverData = (solverInput ?? {}) as SolverInput;
  let proposal: Proposal;
  try {
    proposal = input.action === "initial"
      ? solveInitial(solverData)
      : input.action === "fill"
      ? solveFill(solverData)
      : solveReassign({ ...solverData, attendee_id: input.attendeeId! });
  } catch (e) {
    if (e instanceof SolverInputError) return fail(400, "bad_request", e.message);
    console.error("solver:", e instanceof Error ? e.message : String(e));
    return fail(500, "solver", "The solver failed. Nothing was saved.");
  }

  const { data: runId, error: saveError } = await db.rpc("judging_save_run", {
    p_event_id: input.eventId,
    p_kind: input.action,
    // A reassign records who left, so publishing it can take them out of later runs.
    p_config: input.action === "reassign"
      ? { ...(solverData.settings ?? {}), attendee_id: input.attendeeId }
      : solverData.settings,
    p_report: proposal.report,
    p_proposal: { add: proposal.add, deactivate: proposal.deactivate },
  });
  if (saveError) {
    if (isNotAuthorized(saveError)) return notOrganizer();
    console.error("judging_save_run:", saveError.code ?? "", saveError.message ?? "");
    return fail(500, "db", "Couldn't save the run. Nothing changed; try again.");
  }

  // judging_save_run returns the new run's id; accept { id } too
  const run = runId as string | { id?: string } | null;
  const run_id = typeof run === "string" ? run : run?.id ?? null;
  return json({
    run_id,
    report: proposal.report,
    proposal: { add: proposal.add, deactivate: proposal.deactivate },
    add_count: proposal.add.length,
    deactivate_count: proposal.deactivate.length,
  });
});
