// Sends the "finish your application" reminder to people who made an account
// for the event and never submitted an application (the console's Email page).
//
// POST { eventId }   organizers of that event only; sends to up to 40 of the
//                    people due per request, and the console asks again for
//                    the rest
//   -> { sent, due, failed, stopped, unrecorded, stillDue, reminded, quota }
//
// Who gets it is decided by the database, not the request:
// apply_reminder_due (migration *_apply_reminder.sql) lists accounts from this
// cycle with no application of any kind to the event, no role in it, a
// confirmed plain address, and no reminder already. Nobody is due once the
// event's applications are closed, and this function refuses after the
// deadline in the email (_shared/applyReminder.ts) as well. The wording is the
// constant in that file. Nothing in the request can choose an address, a name
// or any text.
//
// These people have no application, so organizers can't see them: the reply
// carries counts and account ids only, never an address, and SMTP errors have
// addresses taken out before they're recorded or returned.
//
// The caller is whoever their Supabase session says (checked with the Auth
// server), and must pass is_event_staff for the event with that same token,
// which also turns away tokens issued to an OAuth client (an AI assistant).
//
// Exactly one per account per event, ever: each email is claimed in
// public.email_log (kind 'reminder', key reminder:<event id>:<user id>) before
// it's sent and marked sent the moment Gmail accepts it. A second click,
// another organizer or a retry gets "busy" or "sent" and sends nothing, and
// the key doesn't depend on the wording. Claims count towards
// email_daily_limit() like every other email; at the limit nothing is marked,
// so the rest stay due and pressing the button later sends only to them.
//
// Secrets: the same as send-email (GMAIL_ADDRESS, GMAIL_APP_PASSWORD,
// SEND_DELAY_SECONDS, SEND_BUDGET_SECONDS). SUPABASE_URL, SUPABASE_ANON_KEY
// and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
//
// Deploy: merging to main (it's in FUNCTIONS in .github/workflows/supabase-deploy.yml),
// or by hand: supabase functions deploy send-apply-reminder

import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import nodemailer from "npm:nodemailer@6.9.16";
import { reminderRequest, sendApplyReminders, type ReminderRecipient } from "../_shared/applyReminder.ts";
import { ConfigError, env, serviceClient } from "../_shared/receivedSend.ts";
import { shortError, type ClaimResult } from "../_shared/sendLoop.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const fail = (status: number, code: string, error: string) => json({ error, code }, status);

/** Most people one request emails; the console asks again for the rest. */
const BATCH = 40;

const dbError = (what: string, error: { code?: string; message?: string }) =>
  new Error(`${what}: ${error.code ?? ""} ${error.message ?? ""}`.trim());

async function handle(req: Request): Promise<Response> {
  const startedAt = Date.now();
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail(405, "method", "Method not allowed");

  let body: unknown = {};
  try {
    const raw = await req.text();
    body = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return fail(400, "bad_request", "Expected a JSON body.");
  }

  // Who is asking: their Supabase session, verified by the Auth server.
  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  const caller = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: who, error: authError } = token ? await caller.auth.getUser(token) : { data: null, error: null };
  if (authError) console.error("getUser:", authError.status ?? "", authError.message);
  const userId = who?.user?.id ?? null;

  const plan = await reminderRequest(body, {
    userId,
    // Run as the caller, so the database sees their token: organizers of this event only, and no OAuth-client tokens.
    isStaff: async eventId => {
      const { data, error } = await caller.rpc("is_event_staff", { eid: eventId });
      if (error) {
        console.error("is_event_staff:", error.code, error.message);
        return false;
      }
      return data === true;
    },
  });
  if (!plan.ok) return fail(plan.status, plan.code, plan.error);
  const eventId = plan.eventId;

  const admin = serviceClient();
  let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
  let from = "";
  let result;
  try {
    result = await sendApplyReminders({
      due: async (event, limit) => {
        const { data, error } = await admin.rpc("apply_reminder_due", { p_event_id: event, p_limit: limit });
        if (error) throw dbError("apply_reminder_due", error);
        return (data ?? []) as ReminderRecipient[];
      },
      ready: () => {
        from = env("GMAIL_ADDRESS");
        const password = env("GMAIL_APP_PASSWORD").replace(/\s+/g, "");
        // SMTP over port 465 (TLS): Supabase Edge Functions block outgoing 25 and 587. Settings as in send-email.
        transport = nodemailer.createTransport({
          host: "smtp.gmail.com",
          port: 465,
          secure: true,
          pool: true,
          maxConnections: 1,
          maxMessages: 100,
          connectionTimeout: 15_000,
          greetingTimeout: 10_000,
          socketTimeout: 30_000,
          auth: { user: from, pass: password },
        });
      },
      claim: async key => {
        const { data, error } = await admin.rpc("claim_email", {
          p_event_id: eventId, p_kind: "reminder", p_key: key, p_application_id: null, p_by: userId,
        });
        if (error) throw dbError("claim_email", error);
        return data as ClaimResult;
      },
      deliver: async (to, message) => {
        await transport!.sendMail({ from: `DataHacks Team <${from}>`, to, subject: message.subject, text: message.text, html: message.html });
      },
      finish: async (key, ok, error) => {
        const { error: dbErr } = await admin.rpc("finish_email", { p_key: key, p_ok: ok, p_error: error ?? null });
        if (dbErr) throw dbError("finish_email", dbErr);
      },
    }, eventId, {
      startedAt,
      budgetMs: Math.max(10, Number(Deno.env.get("SEND_BUDGET_SECONDS") ?? "90")) * 1000,
      delayMs: Math.max(0, Number(Deno.env.get("SEND_DELAY_SECONDS") ?? "1")) * 1000,
      limit: BATCH,
    });
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    console.error("send-apply-reminder:", shortError(error));
    return fail(500, "db_error", "Couldn't load who is due from the database, so nothing was sent. Try again in a minute.");
  } finally {
    (transport as { close(): void } | null)?.close();
  }

  // Counts for the console, asked as the caller (the function checks they're an organizer of the event).
  const [counts, used, limit] = await Promise.all([
    caller.rpc("apply_reminder_counts", { p_event_id: eventId }),
    admin.rpc("email_sends_last_day"),
    admin.rpc("email_daily_limit"),
  ]);
  if (counts.error) console.error("apply_reminder_counts:", counts.error.code, counts.error.message);
  const tally = (counts.error ? null : counts.data) as { due?: number; reminded?: number } | null;
  const quota = used.error || limit.error
    ? null
    : { used: used.data as number, limit: limit.data as number, remaining: Math.max(0, (limit.data as number) - (used.data as number)) };

  return json({
    sent: result.sent.length,
    due: result.due,
    failed: result.failed,
    stopped: result.stopped,
    unrecorded: result.unrecorded.length,
    stillDue: typeof tally?.due === "number" ? tally.due : null,
    reminded: typeof tally?.reminded === "number" ? tally.reminded : null,
    quota,
  });
}

Deno.serve(async req => {
  try {
    return await handle(req);
  } catch (error) {
    if (error instanceof ConfigError) return fail(503, "not_configured", error.message);
    console.error("send-apply-reminder crashed:", shortError(error));
    return fail(500, "internal", "The email function hit an unexpected error. Anyone already emailed is recorded, so trying again only reaches the rest.");
  }
});
