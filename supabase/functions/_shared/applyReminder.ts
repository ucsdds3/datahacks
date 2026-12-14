// The "finish your application" reminder: its wording, who may ask for it, and
// the send itself, minus the Gmail and database plumbing (that's in
// send-apply-reminder/index.ts). No Deno or npm imports, so the site's tests
// (vitest) check the wording and the rules with a fake database and SMTP
// server (src/organizer/applyReminder.test.ts), and the console's Email page
// imports the wording to show exactly what will go out.
//
// It goes to people who made an account for the event and never submitted an
// application. The database decides who that is (apply_reminder_due in
// migration *_apply_reminder.sql); nothing in a request can choose a
// recipient or any text.

import { isUuid, runSendLoop, type ClaimResult, type SendLoopOptions, type SendLoopResult } from "./sendLoop.ts";

// ---------------------------------------------------------------------------
// Copies of src/staff-portal/config.ts and src/organizer/templates.ts (an edge
// function can't import the site's files); the test fails when they drift.

export const EVENT_NAME = "DataHacks 2027";
/** TIMELINE.eventDates.hacker. */
export const EVENT_DATES = "Saturday–Sunday, January 16–17, 2027";
/** TIMELINE.regularDeadline: when applications close. */
export const APPLICATIONS_CLOSE = new Date("2026-12-21T23:59:59-08:00");
export const PORTAL_URL = "https://datahacks.ds3ucsd.com/portal";
export const CONTACT_EMAIL = "info@ds3.club";

const PACIFIC = "America/Los_Angeles";
/** "December 21, 11:59 PM Pacific". Plain spaces: some ICU versions put a narrow no-break space before "PM". */
const deadline = (date: Date) =>
  (`${date.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: PACIFIC })}, ` +
    `${date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: PACIFIC })} Pacific`).replace(/\s+/g, " ");

// ===========================================================================
// THE EMAIL. This is the whole of what goes out: review and edit it here.
// {{first_name}} becomes the first name on the person's profile, or "there".
// A line that is only a link becomes a clickable link in the HTML version.
// Changing the wording never sends it again to someone who already had it.
// ===========================================================================

export const REMINDER_SUBJECT = `Finish your ${EVENT_NAME} application`;

export const REMINDER_BODY = [
  "Hi {{first_name}},",
  `You started signing up for ${EVENT_NAME} (${EVENT_DATES}, at UC San Diego), but we haven't received an application from you.`,
  `Applications close on ${deadline(APPLICATIONS_CLOSE)}. If you'd still like to come, you can finish and submit yours here:\n${PORTAL_URL}`,
  "If you've already applied with a different email address, you can ignore this.",
  "This is a one-time reminder. If you'd rather not hear from us again, reply to this email and let us know.",
  `The DataHacks team\nData Science Student Society at UC San Diego\n${CONTACT_EMAIL}`,
].join("\n\n");

// ===========================================================================

export type ReminderMessage = { subject: string; text: string; html: string };

/**
 * A name from someone's profile is untrusted (docs/untrusted-input.md):
 * control characters become spaces, so it can't start a new line or header.
 */
// deno-lint-ignore no-control-regex
// eslint-disable-next-line no-control-regex
const oneLine = (text: string | null | undefined) => (text ?? "").replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The reminder for one person. The plain text is REMINDER_BODY with the name filled in; the HTML is that text, escaped. */
export function reminderEmail(firstName?: string | null): ReminderMessage {
  const name = oneLine(firstName).slice(0, 100) || "there";
  const text = REMINDER_BODY.replace("{{first_name}}", () => name);
  const htmlLine = (line: string) =>
    line === PORTAL_URL ? `<a href="${escapeHtml(line)}">${escapeHtml(line)}</a>` : escapeHtml(line);
  const html = text.split("\n\n").map(p => `<p>${p.split("\n").map(htmlLine).join("<br>")}</p>`).join("");
  return { subject: REMINDER_SUBJECT, text, html: `<div style="font-family: sans-serif; line-height: 1.5">${html}</div>` };
}

// ---------------------------------------------------------------------------
// Who may ask.

export type ReminderRequest =
  | { ok: true; eventId: string; testTo?: string }
  | { ok: false; status: number; code: string; error: string };

/**
 * What a request to send-apply-reminder may do: { eventId }, from an organizer
 * of that event, while applications are still open. `userId` is the caller as
 * the Auth server verified their token (null if it couldn't). Anything else in
 * the body is ignored: there is no way to name a recipient or change the text.
 *
 * { eventId, testTo } asks for one test copy instead. The address is only a
 * question: the function sends it nowhere unless the database says it belongs
 * to an organizer of the event (apply_reminder_test_recipient).
 */
export async function reminderRequest(
  body: unknown,
  caller: { userId: string | null; isStaff: (eventId: string) => Promise<boolean> },
  now: Date = new Date(),
): Promise<ReminderRequest> {
  if (!caller.userId) return { ok: false, status: 401, code: "auth", error: "Sign in first." };
  const eventId = body && typeof body === "object" ? (body as { eventId?: unknown }).eventId : undefined;
  if (!isUuid(eventId)) return { ok: false, status: 400, code: "bad_request", error: "eventId must be an event id." };
  if (!(await caller.isStaff(eventId))) {
    return { ok: false, status: 403, code: "forbidden", error: "Only organizers of this event can send the reminder." };
  }
  if (now > APPLICATIONS_CLOSE) {
    return { ok: false, status: 409, code: "closed", error: "Applications have closed, so the reminder to finish applying isn't sent any more. Nothing was sent." };
  }
  const testTo = (body as { testTo?: unknown }).testTo;
  if (testTo === undefined || testTo === null) return { ok: true, eventId: eventId.toLowerCase() };
  const address = typeof testTo === "string" ? testTo.trim().toLowerCase() : "";
  if (!isPlainEmail(address)) return { ok: false, status: 400, code: "bad_request", error: "The test address must be one plain email address." };
  return { ok: true, eventId: eventId.toLowerCase(), testTo: address };
}

/** A test copy: the same email, marked in the subject and the first line so nobody takes it for the real one. */
export const TEST_NOTE = "[Test copy, sent to you as an organizer. This is what people with an account and no application will get.]";
export function testReminderEmail(firstName?: string | null): ReminderMessage {
  const real = reminderEmail(firstName);
  return {
    subject: `[Test] ${real.subject}`,
    text: `${TEST_NOTE}\n\n${real.text}`,
    html: `<p style="font-family: sans-serif; color: #666"><em>${escapeHtml(TEST_NOTE)}</em></p>${real.html}`,
  };
}

/** email_log key for a test copy: its own each time, so it can be sent again. */
export const testReminderKey = (eventId: string, userId: string, at: number) => `reminder-test:${eventId}:${userId}:${at}`;

// ---------------------------------------------------------------------------
// The send.

/** email_log key: one reminder per account per event, ever. Not tied to the wording. */
export const reminderKey = (eventId: string, userId: string) => `reminder:${eventId}:${userId}`;

/** One plain address (the database checks the same), so a value can't add recipients. */
export const isPlainEmail = (email: string) => email.length <= 254 && /^[A-Za-z0-9._+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(email);

/**
 * SMTP errors can quote the address they were about. What's due is shown to
 * organizers as counts only, so addresses are taken out of anything recorded
 * or sent back to the console.
 */
export const withoutAddresses = (text: string) => text.replace(/[^\s<>()[\]"',;:]+@[^\s<>()[\]"',;:]+/g, "[address]");

/** What claim_apply_reminder answers: claim_email's answers, or "not_due". */
export type ReminderClaim = ClaimResult | "not_due";

/**
 * Why a test copy can't be claimed, for the console; null when it can.
 * (claim_email says "quota" at the daily limit.)
 */
export function testClaimRefusal(claim: unknown): { status: number; code: string; error: string } | null {
  if (claim === "claimed") return null;
  if (claim === "quota") return { status: 429, code: "daily_limit", error: "Gmail's daily limit is reached, so the test wasn't sent." };
  return { status: 409, code: "busy", error: "That test is already on its way." };
}

/** Someone due the reminder, as apply_reminder_due returns them. */
export type ReminderRecipient = { user_id: string; email: string | null; first_name: string | null };

export type ReminderDeps = {
  /** apply_reminder_due(event, limit): who is due, chosen by the database. */
  due(eventId: string, limit: number): Promise<ReminderRecipient[]>;
  /** Called once there's something to send, before any claim: throws if email isn't configured. */
  ready?(): void | Promise<void>;
  /**
   * claim_apply_reminder(event, user): checks the person is still due, then
   * claims reminderKey(event, user) as claim_email does. "not_due": they
   * applied (or stopped being due some other way) since the list was read.
   */
  claim(key: string, userId: string): Promise<ReminderClaim>;
  deliver(to: string, message: ReminderMessage): Promise<void>;
  /** finish_email(key, ok, error). */
  finish(key: string, ok: boolean, error?: string): Promise<void>;
};

export type ReminderResult = SendLoopResult & {
  /** People due when the request started (at most the limit). */
  due: number;
};

/**
 * Sends the reminder to everyone the database says is due in the event (at
 * most `limit`), each at most once ever: claimed in email_log first (another
 * organizer or a retry gets "busy" or "sent"), marked the moment Gmail accepts
 * it. Each person is checked again as they're claimed, so someone who applied
 * after the list was read gets nothing. Stops at the daily limit; whoever
 * wasn't sent it stays due for the next request. Ids in the result are account ids, never addresses.
 */
export async function sendApplyReminders(
  deps: ReminderDeps,
  eventId: string,
  options: SendLoopOptions & { limit?: number },
): Promise<ReminderResult> {
  const found = await deps.due(eventId, options.limit ?? 40);
  const empty: ReminderResult = { sent: [], skipped: [], failed: [], remaining: [], stopped: null, unrecorded: [], due: found.length };
  if (found.length === 0) return empty;

  const failed: { id: string; error: string }[] = [];
  const jobs: { id: string; to: string; firstName: string | null }[] = [];
  const seen = new Set<string>();
  for (const person of found) {
    if (!isUuid(person.user_id) || seen.has(person.user_id)) continue;
    seen.add(person.user_id);
    const to = (person.email ?? "").trim().toLowerCase();
    if (!to) failed.push({ id: person.user_id, error: "No email address on file." });
    else if (!isPlainEmail(to)) failed.push({ id: person.user_id, error: "The email address on file isn't a single plain address." });
    else jobs.push({ id: person.user_id, to, firstName: person.first_name });
  }
  if (jobs.length === 0) return { ...empty, failed };

  await deps.ready?.();
  const loop = await runSendLoop(jobs, {
    // No longer due (they applied a moment ago, say): skipped like one already sent, and nothing goes out.
    claim: async job => {
      const claim = await deps.claim(reminderKey(eventId, job.id), job.id);
      return claim === "not_due" ? "sent" : claim;
    },
    deliver: async job => {
      try {
        await deps.deliver(job.to, reminderEmail(job.firstName));
      } catch (error) {
        throw new Error(withoutAddresses(error instanceof Error ? error.message : String(error)));
      }
    },
    finish: (job, ok, error) => deps.finish(reminderKey(eventId, job.id), ok, error),
  }, options);
  return { ...loop, failed: [...failed, ...loop.failed], due: found.length };
}
