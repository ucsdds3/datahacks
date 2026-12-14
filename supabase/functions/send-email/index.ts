// Sends email from the organizer console through the DataHacks Gmail account.
//
// POST { eventId, applicationIds, subject, body, kind, expectStatus? }
//   ->  { sent, skipped: [{ id, reason }], failed: [{ id, error }], remaining: [id],
//         stopped, unrecorded: [id], quota: { used, limit, remaining } }
//
// Only organizers of the event can call it, and it only writes to applications
// in that event: the browser picks who, by application id, but the addresses
// come from the database. So the Gmail password never reaches the browser, and
// the console can't be used to email arbitrary people.
//
// kind
//   decision  a released decision; expectStatus (accepted, waitlisted or
//             rejected) skips anyone whose released status is different, so a
//             template can't reach the wrong group. Marks decision_emailed_at.
//   offer     an event-day spot offer (a decision too); also marks
//             waitlist_offer_emailed_at.
//   blast     anything else. Never to unsubmitted drafts. The same subject and
//             body reach a person once: sending it again skips them.
// No kind ever reaches a withdrawn application (status withdrawn).
//
// Every email is claimed in public.email_log first and marked sent right after
// Gmail accepts it (see supabase/functions/_shared/sendLoop.ts and migration
// *_email_log.sql), so a retry never emails anyone twice. A request stops
// starting new emails after SEND_BUDGET_SECONDS (default 90, well inside
// Supabase's 150 s limit) and returns the ids it didn't get to in `remaining`;
// the console sends those in its next request. Claims stop at the daily limit
// (public.email_daily_limit(), under Gmail's 2,000 a day): `stopped` is then
// "daily_limit" and `remaining` waits for tomorrow.
//
// subject and body may use {{first_name}}, {{last_name}}, {{status}}, {{type}}
// and {{code}} (the check-in code, once accepted). {{qr}} in the body becomes
// that code as a QR image inside the email. People without a code are skipped
// and reported when the email uses {{code}} or {{qr}}. {{travel}} becomes a sentence telling an accepted hacker the
// most they can be reimbursed for travel ("You're eligible for up to $100 in
// travel reimbursement. ..."), a sentence saying there is none for an accepted
// hacker who asked and gets $0, or nothing (taking its blank line with it) for
// everyone else (UC San Diego, or never asked). The amount is read here from the database (the
// organizer's amount, else the suggestion; *_travel_reimbursement.sql), never
// taken from the request.
//
// POST { eventId, test: { to, sample }, subject, body }
//   ->  { test: true, sent: 1, sample, quota }
// One test copy instead (_shared/testEmail.ts): the template filled for a
// made-up person ("Alex Example") of the class `sample` names, subject marked
// "[Test]", sent only if `to` is an organizer of the event
// (email_test_recipient). It reads no application and marks nothing; it's
// claimed as kind 'test' (claim_test_email: counts towards the daily limit,
// and at most 30 per organizer in 10 minutes).
//
// The HTML of every email is the designed layout in _shared/emailLayout.ts,
// made from the same filled text that goes out as the plain-text alternative.
//
// Errors come back as { error, code } with a message meant for organizers;
// database details are only logged.
//
// Secrets (supabase secrets set ...):
//   GMAIL_ADDRESS        the sending account, e.g. info@ds3.club
//   GMAIL_APP_PASSWORD   a Google app password for that account (spaces are fine)
//   SEND_DELAY_SECONDS   pause between emails, to stay under Gmail's limits (default 1)
//   SEND_BUDGET_SECONDS  stop starting new emails after this long (default 90)
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
//
// Deploy:
//   supabase functions deploy send-email
//   supabase secrets set GMAIL_ADDRESS=info@ds3.club GMAIL_APP_PASSWORD="xxxx xxxx xxxx xxxx"
//
// SMTP goes over port 465 (TLS): Supabase Edge Functions block outgoing 25 and 587.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import nodemailer from "npm:nodemailer@6.9.16";
import QRCode from "npm:qrcode@1.5.4";
import { QR_CID, buildMessage, needsCode, usesQr, type MessageRecipient } from "../_shared/emailMessage.ts";
import { isPlainEmail } from "../_shared/receivedEmail.ts";
import { emailKeys, isUuid, runSendLoop, sha256Hex, shortError, type ClaimResult } from "../_shared/sendLoop.ts";
import { testClaimRefusal, testEmailKey, testMessage, testRequest, withoutAddresses } from "../_shared/testEmail.ts";
import { usesTravel } from "../_shared/travel.ts";

class ConfigError extends Error {}

const env = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new ConfigError(`Email isn't configured on the server yet (missing the ${name} secret). Nothing was sent.`);
  return value;
};

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const fail = (status: number, code: string, error: string) => json({ error, code }, status);

/** Most recipients one request takes; the console sends 40 at a time. */
const MAX_RECIPIENTS = 50;

const KINDS = ["decision", "offer", "blast"] as const;
type Kind = (typeof KINDS)[number];
const DECISIONS = ["accepted", "waitlisted", "rejected"];

type Recipient = MessageRecipient & {
  id: string;
  email: string | null;
  released_at: string | null;
};

/** The check-in QR code as the image attached to an email that uses {{qr}}. */
const qrAttachment = async (code: string) =>
  ({ filename: `datahacks-checkin-${code}.png`, content: await QRCode.toBuffer(code, { width: 480, margin: 2 }), cid: QR_CID });

/** Logs a database error and returns the generic answer for the console. */
const dbFailure = (what: string, error: { message?: string; code?: string }) => {
  console.error(`${what}:`, error.code ?? "", error.message ?? "");
  return fail(500, "db_error", `Couldn't ${what} from the database, so nothing was sent. Try again in a minute.`);
};

async function quota(admin: SupabaseClient) {
  const [used, limit] = await Promise.all([admin.rpc("email_sends_last_day"), admin.rpc("email_daily_limit")]);
  if (used.error || limit.error) return null;
  return { used: used.data as number, limit: limit.data as number, remaining: Math.max(0, (limit.data as number) - (used.data as number)) };
}

const gmailTransport = (from: string, pooled: boolean) =>
  nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    // Real sends reuse one connection for the whole request. Timeouts so a stuck send can't run past the platform's limit.
    ...(pooled ? { pool: true, maxConnections: 1, maxMessages: 100 } : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    auth: { user: from, pass: env("GMAIL_APP_PASSWORD").replace(/\s+/g, "") },
  });

/**
 * One test copy (_shared/testEmail.ts): a made-up person's email, marked
 * "[Test]", to an organizer of the event and nobody else. Reads no application
 * and marks nothing: the only rows it touches are its own email_log claim.
 */
async function handleTest(req: Request, input: unknown): Promise<Response> {
  const plan = testRequest(input);
  if (!plan.ok) return fail(plan.status, plan.code, plan.error);

  // Who is asking: their Supabase session, verified by the Auth server, and an organizer of this event.
  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  const caller = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: who, error: authError } = token ? await caller.auth.getUser(token) : { data: null, error: null };
  if (authError) console.error("getUser:", authError.status ?? "", authError.message);
  const userId = who?.user?.id ?? null;
  if (!userId) return fail(401, "auth", "Your sign-in couldn't be checked. Sign in again and retry. Nothing was sent.");
  const { data: isStaff, error: staffError } = await caller.rpc("is_event_staff", { eid: plan.eventId });
  if (staffError) {
    console.error("is_event_staff:", staffError.code, staffError.message);
    return fail(401, "auth", "Your sign-in couldn't be checked. Sign in again and retry. Nothing was sent.");
  }
  if (isStaff !== true) return fail(403, "forbidden", "Only organizers of this event can send email.");

  // Where it goes: only an address the database says is an organizer of this event.
  const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
  const found = await admin.rpc("email_test_recipient", { p_event_id: plan.eventId, p_email: plan.to });
  if (found.error) {
    console.error("email_test_recipient:", found.error.code, found.error.message);
    return fail(500, "db_error", "Couldn't check that address, so nothing was sent. Try again in a minute.");
  }
  const organizer = ((found.data ?? []) as { user_id: string; email: string | null }[])[0];
  if (!organizer?.email || !isPlainEmail(organizer.email)) {
    return fail(403, "not_organizer", "A test copy only goes to an organizer of this event who has signed in. Nothing was sent.");
  }

  const message = testMessage(plan.sample, { subject: plan.subject, body: plan.body });
  if (!message) return fail(400, "no_code", "This sample person has no check-in code (only accepted people get one), so an email with {{code}} or {{qr}} can't be shown for them. Nothing was sent.");

  const from = env("GMAIL_ADDRESS");
  const transport = gmailTransport(from, false);
  const key = testEmailKey(plan.eventId, userId, plan.sample, Date.now());
  try {
    const claim = await admin.rpc("claim_test_email", { p_event_id: plan.eventId, p_key: key, p_by: userId });
    if (claim.error) {
      console.error("claim_test_email:", claim.error.code, claim.error.message);
      return fail(500, "db_error", "Couldn't record the test in the database, so it wasn't sent. Try again in a minute.");
    }
    const refused = testClaimRefusal(claim.data);
    if (refused) return fail(refused.status, refused.code, refused.error);
    try {
      await transport.sendMail({
        from: `DataHacks Team <${from}>`,
        to: organizer.email,
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: message.qrCode ? [await qrAttachment(message.qrCode)] : [],
      });
    } catch (error) {
      const why = withoutAddresses(shortError(error));
      await admin.rpc("finish_email", { p_key: key, p_ok: false, p_error: why });
      return fail(502, "smtp", `Gmail didn't accept the test: ${why}`);
    }
    const done = await admin.rpc("finish_email", { p_key: key, p_ok: true, p_error: null });
    if (done.error) console.error("finish_email:", done.error.code, done.error.message);
    return json({ test: true, sent: 1, sample: plan.sample, quota: await quota(admin) });
  } finally {
    transport.close();
  }
}

async function handle(req: Request): Promise<Response> {
  const startedAt = Date.now();
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail(405, "method", "Method not allowed");

  let input: { eventId?: unknown; applicationIds?: unknown; subject?: unknown; body?: unknown; kind?: unknown; expectStatus?: unknown; test?: unknown };
  try {
    input = await req.json();
  } catch {
    return fail(400, "bad_request", "Expected a JSON body.");
  }
  // A test copy is a different request altogether: it never gets as far as the applications below.
  if (input && typeof input === "object" && input.test !== undefined) return await handleTest(req, input);

  const { eventId, applicationIds, subject, body } = input;
  const kind: Kind = KINDS.includes(input.kind as Kind) ? input.kind as Kind : "blast";
  const expectStatus = typeof input.expectStatus === "string" ? input.expectStatus : null;
  if (!isUuid(eventId) || typeof subject !== "string" || typeof body !== "string" || !Array.isArray(applicationIds)) {
    return fail(400, "bad_request", "Send eventId, applicationIds, subject and body.");
  }
  if (!applicationIds.every(isUuid)) return fail(400, "bad_request", "applicationIds must be a list of application ids.");
  if (expectStatus !== null && !DECISIONS.includes(expectStatus)) return fail(400, "bad_request", "expectStatus must be accepted, waitlisted or rejected.");
  if (!subject.trim() || !body.trim()) return fail(400, "bad_request", "The subject and message can't be empty.");
  const ids = [...new Set((applicationIds as string[]).map(id => id.toLowerCase()))];
  if (ids.length > MAX_RECIPIENTS) return fail(400, "too_many", `At most ${MAX_RECIPIENTS} recipients per request.`);

  // Who is asking: the organizer's Supabase session, checked against the event.
  const caller = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: isStaff, error: staffError } = await caller.rpc("is_event_staff", { eid: eventId });
  if (staffError) {
    console.error("is_event_staff:", staffError.code, staffError.message);
    return fail(401, "auth", "Your sign-in couldn't be checked. Sign in again and retry. Nothing was sent.");
  }
  if (isStaff !== true) return fail(403, "forbidden", "Only organizers of this event can send email.");
  const { data: who } = await caller.auth.getUser();

  const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  if (ids.length === 0) return json({ sent: 0, skipped: [], failed: [], remaining: [], stopped: null, unrecorded: [], quota: await quota(admin) });

  // Recipients come from the database, limited to this event.
  const { data: rows, error: rowsError } = await admin
    .from("applications")
    .select("id, first_name, last_name, email, applicant_type, status, user_id, decision_released_at")
    .eq("event_id", eventId)
    .in("id", ids);
  if (rowsError) return dbFailure("load the recipients", rowsError);

  const userIds = rows.map(r => r.user_id).filter(Boolean);
  const { data: profiles } = userIds.length
    ? await admin.from("profiles").select("id, email").in("id", userIds)
    : { data: [] };
  // Check-in codes. If they can't be read, nothing is sent: an email with {{code}} would go out with it blank.
  const { data: attendees, error: attendeesError } = await admin
    .from("attendees")
    .select("application_id, code")
    .in("application_id", rows.map(r => r.id));
  if (attendeesError) return dbFailure("load the check-in codes", attendeesError);

  // Travel reimbursement amounts, only when the template mentions them. Read with the service role
  // for this event's applications; if they can't be read, nothing is sent rather than leaving them out.
  const travelFor = new Map<string, number>();
  if (usesTravel(subject) || usesTravel(body)) {
    const { data: travel, error: travelError } = await admin.rpc("travel_reimbursement_rows", { p_event_id: eventId, p_ids: rows.map(r => r.id) });
    if (travelError) return dbFailure("load the travel reimbursement amounts", travelError);
    for (const t of (travel ?? []) as { id: string; effective: number }[]) travelFor.set(t.id, Number(t.effective) || 0);
  }

  const profileEmail = new Map((profiles ?? []).map(p => [p.id, p.email as string]));
  const codeFor = new Map((attendees ?? []).map(a => [a.application_id, a.code as string]));
  const byId = new Map(rows.map(r => [String(r.id).toLowerCase(), r]));

  const failed: { id: string; error: string }[] = [];
  const recipients: Recipient[] = [];
  const withQr = usesQr(body);
  const withCode = needsCode({ subject, body });
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) { failed.push({ id, error: "Not an application in this event." }); continue; }
    if (r.status === "withdrawn") { failed.push({ id, error: "Withdrawn, so this email wasn't sent." }); continue; }
    const recipient: Recipient = {
      id: r.id,
      email: r.email?.trim() || (r.user_id ? profileEmail.get(r.user_id) : null) || null,
      first_name: r.first_name,
      last_name: r.last_name,
      applicant_type: r.applicant_type,
      status: r.status,
      released_at: r.decision_released_at,
      code: codeFor.get(r.id) ?? null,
      travel: travelFor.get(r.id) ?? null,
    };
    if (!recipient.email) failed.push({ id, error: "No email address on file." });
    else if (!isPlainEmail(recipient.email)) failed.push({ id, error: "The email address on file isn't a single plain address." });
    else if (withCode && !recipient.code) failed.push({ id, error: "No check-in code yet (only accepted people get one)." });
    else if (kind === "blast" && recipient.status === "draft") failed.push({ id, error: "Hasn't submitted their application, so blasts skip them." });
    else if (kind !== "blast" && (!DECISIONS.includes(recipient.status) || !recipient.released_at)) failed.push({ id, error: "No released decision to email yet." });
    else if (expectStatus && recipient.status !== expectStatus) failed.push({ id, error: `Their decision is now "${recipient.status}", not "${expectStatus}", so this email wasn't sent. Reload and send again.` });
    else recipients.push(recipient);
  }

  const from = env("GMAIL_ADDRESS");
  const transport = gmailTransport(from, true);
  const delayMs = Math.max(0, Number(Deno.env.get("SEND_DELAY_SECONDS") ?? "1")) * 1000;
  const budgetMs = Math.max(10, Number(Deno.env.get("SEND_BUDGET_SECONDS") ?? "90")) * 1000;
  const textHash = kind === "blast" ? await sha256Hex(`${eventId}\u0000${subject}\u0000${body}`) : "";
  const keyOf = (r: Recipient) => (kind === "blast" ? emailKeys.blast(textHash, r.id) : emailKeys.decision(r.id, r.released_at));

  let loop;
  try {
    loop = await runSendLoop(recipients, {
      claim: async r => {
        const { data, error } = await admin.rpc("claim_email", {
          p_event_id: eventId, p_kind: kind, p_key: keyOf(r), p_application_id: r.id, p_by: who?.user?.id ?? null,
        });
        if (error) throw new Error(`claim_email: ${error.code ?? ""} ${error.message}`);
        return data as ClaimResult;
      },
      deliver: async r => {
        // The words as written (the plain text) and the designed HTML of the same words (_shared/emailLayout.ts).
        const message = buildMessage({ subject, body }, r, kind);
        await transport.sendMail({
          from: `DataHacks Team <${from}>`,
          to: r.email!,
          subject: message.subject,
          text: message.text,
          html: message.html,
          attachments: withQr ? [await qrAttachment(r.code!)] : [],
        });
      },
      finish: async (r, ok, error) => {
        const { error: dbError } = await admin.rpc("finish_email", { p_key: keyOf(r), p_ok: ok, p_error: error ?? null });
        if (dbError) throw new Error(`finish_email: ${dbError.code ?? ""} ${dbError.message}`);
      },
    }, { startedAt, budgetMs, delayMs });
  } finally {
    transport.close();
  }

  return json({
    sent: loop.sent.length,
    skipped: loop.skipped,
    failed: [...failed, ...loop.failed],
    remaining: loop.remaining,
    stopped: loop.stopped,
    unrecorded: loop.unrecorded,
    quota: await quota(admin),
  });
}

Deno.serve(async req => {
  try {
    return await handle(req);
  } catch (error) {
    if (error instanceof ConfigError) return fail(503, "not_configured", error.message);
    console.error("send-email crashed:", shortError(error));
    return fail(500, "internal", "The email function hit an unexpected error. Anyone already emailed is recorded, so sending again only reaches the rest.");
  }
});
