import { describe, expect, it, vi } from "vitest";
import {
  APPLICATIONS_CLOSE, CONTACT_EMAIL, EVENT_DATES, EVENT_NAME, PORTAL_URL, REMINDER_BODY, REMINDER_SUBJECT,
  isPlainEmail, reminderEmail, reminderKey, reminderRequest, sendApplyReminders, testClaimRefusal, testReminderEmail, testReminderKey, withoutAddresses,
  type ReminderClaim, type ReminderDeps, type ReminderMessage, type ReminderRecipient,
} from "../../supabase/functions/_shared/applyReminder";
import * as received from "../../supabase/functions/_shared/receivedEmail";
import type { ClaimResult } from "../../supabase/functions/_shared/sendLoop";
import { GENERAL_CONTACT_EMAIL, TIMELINE } from "@/staff-portal/config";
import { DEFAULT_TEMPLATES } from "@/organizer/templates";

vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));

// The "finish your application" reminder (supabase/functions/_shared/applyReminder.ts):
// its wording, who can ask for it, and that each account gets it once.

const EVENT = "22222222-2222-4222-8222-222222222222";
const USER = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;

describe("what it says", () => {
  it("uses the portal's dates, deadline, contact and portal address (the function keeps copies)", () => {
    expect(APPLICATIONS_CLOSE.getTime()).toBe(TIMELINE.regularDeadline.getTime());
    expect(EVENT_DATES).toBe(TIMELINE.eventDates.hacker);
    expect(CONTACT_EMAIL).toBe(GENERAL_CONTACT_EMAIL);
    expect(EVENT_NAME).toBe(received.EVENT_NAME);
    expect(received.PORTAL_URL.replace(/\/$/, "")).toBe(PORTAL_URL);
    expect(DEFAULT_TEMPLATES["accepted:hacker"].body).toContain(PORTAL_URL);
  });

  it("the whole email", () => {
    const email = reminderEmail("Ada");
    expect(email.subject).toBe("Finish your DataHacks 2027 application");
    expect(email.text).toBe(
      "Hi Ada,\n\n" +
      "You started signing up for DataHacks 2027 (Saturday–Sunday, January 16–17, 2027, at UC San Diego), but we haven't received an application from you.\n\n" +
      "Applications close on December 21, 11:59 PM Pacific. If you'd still like to come, you can finish and submit yours here:\n" +
      "https://datahacks.ds3ucsd.com/portal\n\n" +
      "If you've already applied with a different email address, you can ignore this.\n\n" +
      "This is a one-time reminder. If you'd rather not hear from us again, reply to this email and let us know.\n\n" +
      "The DataHacks team\nData Science Student Society at UC San Diego\ninfo@ds3.club",
    );
    // The designed layout (emailLayout.ts) of the same words: the portal line is the button, with the address still under it.
    expect(email.html).toMatch(/<a href="https:\/\/datahacks\.ds3ucsd\.com\/portal"[^>]*>Open your portal<\/a>/);
    expect(email.html).toMatch(/<a href="https:\/\/datahacks\.ds3ucsd\.com\/portal"[^>]*>https:\/\/datahacks\.ds3ucsd\.com\/portal<\/a>/);
    expect(email.html).toMatch(/<p [^>]*>Hi Ada,<\/p>/);
    expect(email.html).toContain("haven&#39;t received");
  });

  it("is plain: no exclamation marks, no emoji, one link", () => {
    const all = REMINDER_SUBJECT + REMINDER_BODY;
    expect(all).not.toContain("!");
    expect(all).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(REMINDER_BODY.match(/https?:\/\//g)).toHaveLength(1);
    expect(REMINDER_BODY).toContain("one-time reminder");
  });

  it("greets people with no name as \"there\"", () => {
    expect(reminderEmail(null).text).toMatch(/^Hi there,\n/);
    expect(reminderEmail("   ").text).toMatch(/^Hi there,\n/);
  });

  it("treats the name as untrusted: no new lines, no markup, no template tricks", () => {
    const email = reminderEmail("Eve\r\nBcc: x@example.edu <script>alert(1)</script> $& {{first_name}}");
    expect(email.text.split("\n")[0]).toBe("Hi Eve Bcc: x@example.edu <script>alert(1)</script> $& {{first_name}},");
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.subject).toBe(REMINDER_SUBJECT);
    expect(reminderEmail("x".repeat(500)).text.split("\n")[0].length).toBeLessThan(110);
  });
});

describe("who may ask", () => {
  const before = new Date("2026-12-15T12:00:00-08:00");
  const staff = { userId: "u1", isStaff: async () => true };

  it("needs a signed-in organizer of that event", async () => {
    expect(await reminderRequest({ eventId: EVENT }, { userId: null, isStaff: async () => true }, before)).toMatchObject({ ok: false, status: 401 });
    expect(await reminderRequest({ eventId: EVENT }, { userId: "u1", isStaff: async () => false }, before)).toMatchObject({ ok: false, status: 403 });
    const asked: string[] = [];
    const answer = await reminderRequest({ eventId: EVENT.toUpperCase() }, { userId: "u1", isStaff: async id => { asked.push(id); return true; } }, before);
    expect(answer).toEqual({ ok: true, eventId: EVENT });
    expect(asked).toEqual([EVENT.toUpperCase()]);
  });

  it("needs an event id, and takes nothing else from the body", async () => {
    for (const body of [{}, null, "x", { eventId: "DH27" }, { eventId: 5 }, { userId: "u1" }]) {
      expect(await reminderRequest(body, staff, before)).toMatchObject({ ok: false, status: 400 });
    }
    expect(await reminderRequest({ eventId: EVENT, to: "x@example.edu", subject: "Hi", ids: ["a"] }, staff, before)).toEqual({ ok: true, eventId: EVENT });
  });

  it("a test copy: one plain address, passed on for the database to check", async () => {
    expect(await reminderRequest({ eventId: EVENT, testTo: " Org@Example.edu " }, staff, before)).toEqual({ ok: true, eventId: EVENT, testTo: "org@example.edu" });
    for (const testTo of ["", "a@example.edu, b@example.edu", "a@example.edu\nBcc: b@example.edu", 5, ["a@example.edu"]]) {
      expect(await reminderRequest({ eventId: EVENT, testTo }, staff, before)).toMatchObject({ ok: false, status: 400 });
    }
    expect(await reminderRequest({ eventId: EVENT, testTo: "org@example.edu" }, { userId: "u1", isStaff: async () => false }, before)).toMatchObject({ ok: false, status: 403 });
    const test = testReminderEmail("Alex");
    expect(test.subject).toBe(`[Test] ${REMINDER_SUBJECT}`);
    expect(test.text).toContain(reminderEmail("Alex").text);
    expect(test.text.startsWith("[Test copy")).toBe(true);
    expect(testReminderKey(EVENT, "u1", 5)).not.toBe(reminderKey(EVENT, "u1"));
  });

  it("refuses once applications have closed", async () => {
    expect(await reminderRequest({ eventId: EVENT }, staff, new Date(APPLICATIONS_CLOSE.getTime()))).toMatchObject({ ok: true });
    expect(await reminderRequest({ eventId: EVENT }, staff, new Date(APPLICATIONS_CLOSE.getTime() + 1000))).toMatchObject({ ok: false, status: 409, code: "closed" });
  });
});

describe("the send", () => {
  /** A fake database and SMTP server: who is due, what was claimed, what went out. */
  function world(due: ReminderRecipient[], claims: Record<string, ReminderClaim> = {}) {
    const log = { out: [] as { to: string; message: ReminderMessage }[], claimed: [] as string[], claimedFor: [] as string[], finished: [] as string[], asked: [] as string[], ready: 0 };
    const deps: ReminderDeps = {
      due: async (eventId, limit) => { log.asked.push(`${eventId} ${limit}`); return due.slice(0, limit); },
      ready: () => { log.ready++; },
      claim: async (key, userId) => { log.claimed.push(key); log.claimedFor.push(userId); return claims[key] ?? "claimed"; },
      deliver: async (to, message) => {
        if (to.startsWith("bounce")) throw new Error(`550 5.1.1 <${to}> The email account that you tried to reach does not exist`);
        log.out.push({ to, message });
      },
      finish: async (key, ok, error) => { log.finished.push(`${key} ${ok}${error ? ` ${error}` : ""}`); },
    };
    return { deps, log };
  }
  const options = { startedAt: 0, budgetMs: 60_000, delayMs: 0, now: () => 0, sleep: async () => {} };
  const person = (n: number, email: string | null, first_name: string | null = null): ReminderRecipient => ({ user_id: USER(n), email, first_name });

  it("emails each person the database lists, once, keyed by account and event", async () => {
    const { deps, log } = world([person(1, "Ada@Example.edu", "Ada"), person(2, "bo@example.edu")]);
    const result = await sendApplyReminders(deps, EVENT, { ...options, limit: 40 });
    expect(result).toMatchObject({ sent: [USER(1), USER(2)], failed: [], stopped: null, due: 2 });
    expect(log.asked).toEqual([`${EVENT} 40`]);
    expect(log.out.map(o => o.to)).toEqual(["ada@example.edu", "bo@example.edu"]);
    expect(log.out[0].message.text).toMatch(/^Hi Ada,/);
    expect(log.out[1].message.text).toMatch(/^Hi there,/);
    expect(log.claimed).toEqual([`reminder:${EVENT}:${USER(1)}`, `reminder:${EVENT}:${USER(2)}`]);
    expect(log.finished).toEqual([`reminder:${EVENT}:${USER(1)} true`, `reminder:${EVENT}:${USER(2)} true`]);
  });

  it("the key doesn't depend on the wording", () => {
    expect(reminderKey(EVENT, USER(1))).toBe(`reminder:${EVENT}:${USER(1)}`);
    expect(reminderKey(EVENT, USER(1))).not.toContain(REMINDER_SUBJECT);
  });

  it("sends nothing to someone already sent it, or being sent it by someone else", async () => {
    const { deps, log } = world(
      [person(1, "a@example.edu"), person(2, "b@example.edu"), person(3, "c@example.edu")],
      { [`reminder:${EVENT}:${USER(1)}`]: "sent", [`reminder:${EVENT}:${USER(2)}`]: "busy" },
    );
    const result = await sendApplyReminders(deps, EVENT, options);
    expect(log.out.map(o => o.to)).toEqual(["c@example.edu"]);
    expect(result.skipped).toEqual([{ id: USER(1), reason: "already_sent" }, { id: USER(2), reason: "in_progress" }]);
  });

  it("sends nothing to someone who applied after the list was read (the claim says not_due)", async () => {
    const { deps, log } = world([person(1, "a@example.edu"), person(2, "b@example.edu")], { [reminderKey(EVENT, USER(1))]: "not_due" });
    const result = await sendApplyReminders(deps, EVENT, { ...options, limit: 40 });
    expect(log.out.map(o => o.to)).toEqual(["b@example.edu"]);
    expect(result.sent).toEqual([USER(2)]);
    expect(result.failed).toEqual([]);
    // The claim is asked about the account itself, so the database can check it.
    expect(log.claimedFor).toEqual([USER(1), USER(2)]);
    expect(log.finished).toEqual([`${reminderKey(EVENT, USER(2))} true`]);
  });

  it("a test copy: the daily limit is reported as the daily limit (claim_email says quota)", () => {
    expect(testClaimRefusal("claimed")).toBeNull();
    expect(testClaimRefusal("quota")).toMatchObject({ status: 429, code: "daily_limit" });
    expect(testClaimRefusal("busy")).toMatchObject({ status: 409, code: "busy" });
    expect(testClaimRefusal(null)).toMatchObject({ status: 409 });
  });

  it("stops at the daily limit and leaves the rest for later", async () => {
    const { deps, log } = world(
      [person(1, "a@example.edu"), person(2, "b@example.edu"), person(3, "c@example.edu")],
      { [`reminder:${EVENT}:${USER(2)}`]: "quota" },
    );
    const result = await sendApplyReminders(deps, EVENT, options);
    expect(log.out.map(o => o.to)).toEqual(["a@example.edu"]);
    expect(result).toMatchObject({ sent: [USER(1)], stopped: "daily_limit", remaining: [USER(2), USER(3)] });
  });

  it("never sends to anything but one plain address, and never the same account twice in a request", async () => {
    const { deps, log } = world([
      person(1, "a@example.edu, b@example.edu"), person(2, "c@example.edu\nBcc: d@example.edu"), person(3, null), person(4, "Name <e@example.edu>"),
      person(5, "ok@example.edu"), person(5, "ok@example.edu"), { user_id: "not-an-id", email: "f@example.edu", first_name: null },
    ]);
    const result = await sendApplyReminders(deps, EVENT, options);
    expect(log.out.map(o => o.to)).toEqual(["ok@example.edu"]);
    expect(result.failed.map(f => f.id)).toEqual([USER(1), USER(2), USER(3), USER(4)]);
    expect(JSON.stringify(result)).not.toContain("@");
  });

  it("keeps addresses out of what's recorded and returned when Gmail refuses one", async () => {
    const { deps, log } = world([person(1, "bounce@example.edu"), person(2, "ok@example.edu")]);
    const result = await sendApplyReminders(deps, EVENT, options);
    expect(result.sent).toEqual([USER(2)]);
    expect(result.failed).toEqual([{ id: USER(1), error: "550 5.1.1 <[address]> The email account that you tried to reach does not exist" }]);
    expect(log.finished[0]).toBe(`reminder:${EVENT}:${USER(1)} false 550 5.1.1 <[address]> The email account that you tried to reach does not exist`);
    expect(JSON.stringify(result)).not.toContain("@");
  });

  it("does nothing, and doesn't need Gmail configured, when nobody is due", async () => {
    const { deps, log } = world([]);
    expect(await sendApplyReminders(deps, EVENT, options)).toMatchObject({ sent: [], due: 0, stopped: null });
    expect(log.ready).toBe(0);
    expect(log.claimed).toEqual([]);
  });

  it("isPlainEmail and withoutAddresses", () => {
    expect(isPlainEmail("a.b+c@example.edu")).toBe(true);
    for (const bad of ["a@b", "a b@example.edu", "a@example.edu,b@example.edu", "<a@example.edu>", "a@example.edu\n"]) expect(isPlainEmail(bad)).toBe(false);
    expect(isPlainEmail("a@example.edu")).toBe(received.isPlainEmail("a@example.edu"));
    expect(withoutAddresses("to=<x.y+z@example.edu>: rejected (x@example.edu)")).toBe("to=<[address]>: rejected ([address])");
  });
});
