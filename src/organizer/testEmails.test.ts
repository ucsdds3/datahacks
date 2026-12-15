import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  SAMPLE_PERSON, TEST_SAMPLES, isTestSample, testClaimRefusal, testEmailKey, testMessage, testNote, testRequest, withoutAddresses, type TestSampleId,
} from "../../supabase/functions/_shared/testEmail";
import { TRAVEL_NONE_SENTENCE, travelSentence } from "../../supabase/functions/_shared/travel";
import { emailKeys } from "../../supabase/functions/_shared/sendLoop";
import { receivedKey } from "../../supabase/functions/_shared/receivedEmail";
import { reminderKey } from "../../supabase/functions/_shared/applyReminder";
import { BLASTS } from "./blasts";
import { DEFAULT_TEMPLATES, SPOT_OFFER_TEMPLATE } from "./templates";

// Test copies: the rules the send-email function follows
// (supabase/functions/_shared/testEmail.ts) and the console's side of them.

const fake = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { functions: { invoke: (...args: unknown[]) => fake.invoke(...args) } } }));

import { clearBlastDrafts, saveBlastDraft } from "./blastDraft";
import { TEST_CLASSES, canSendTest, previewTestEmail, sendTestEmail, templateFor } from "./testEmails";
import { saveDecisionTemplates } from "./templateStore";

const EVENT = "11111111-2222-3333-4444-555555555555";
const accepted = DEFAULT_TEMPLATES["accepted:hacker"];
const request = (over: object = {}) => ({ eventId: EVENT, test: { to: "org@example.com", sample: "accepted-hacker" }, subject: "S", body: "B", ...over });

beforeEach(() => {
  fake.invoke.mockReset();
  window.localStorage.clear();
  clearBlastDrafts();
});

describe("what a test request may ask for", () => {
  it("one of the fixed samples, to one plain address", () => {
    expect(testRequest(request({ eventId: EVENT.toUpperCase(), test: { to: " Org@Example.com ", sample: "blast" } })))
      .toEqual({ ok: true, eventId: EVENT, to: "org@example.com", sample: "blast", subject: "S", body: "B" });
    for (const to of ["", "a@example.com, b@example.com", "a@example.com\nBcc: b@example.com", "Name <a@example.com>", 5, ["a@example.com"], null]) {
      expect(testRequest(request({ test: { to, sample: "blast" } }))).toMatchObject({ ok: false, status: 400 });
    }
    for (const sample of ["", "decision", "__proto__", "constructor", "toString", 3, null, undefined]) {
      expect(testRequest(request({ test: { to: "org@example.com", sample } }))).toMatchObject({ ok: false, status: 400 });
      expect(isTestSample(sample)).toBe(false);
    }
    expect(testRequest(request({ eventId: "not-an-id" }))).toMatchObject({ ok: false, status: 400 });
    expect(testRequest(request({ test: "yes" }))).toMatchObject({ ok: false, status: 400 });
    expect(testRequest(null)).toMatchObject({ ok: false, status: 400 });
  });

  it("needs a subject and message, within a sane size, except for the server's own wording", () => {
    expect(testRequest(request({ subject: " " }))).toMatchObject({ ok: false, status: 400 });
    expect(testRequest(request({ body: 7 }))).toMatchObject({ ok: false, status: 400 });
    expect(testRequest(request({ subject: "x".repeat(301) }))).toMatchObject({ ok: false, status: 400 });
    expect(testRequest(request({ body: "x".repeat(20_001) }))).toMatchObject({ ok: false, status: 400 });
    // "received" ignores whatever text is sent with it.
    expect(testRequest(request({ test: { to: "org@example.com", sample: "received" }, subject: "<b>mine</b>", body: undefined })))
      .toEqual({ ok: true, eventId: EVENT, to: "org@example.com", sample: "received", subject: "", body: "" });
  });

  it("can't carry an application: nothing in the request names one", () => {
    const plan = testRequest(request({ applicationIds: [EVENT], kind: "decision", expectStatus: "accepted" }));
    expect(plan.ok && Object.keys(plan).sort()).toEqual(["body", "eventId", "ok", "sample", "subject", "to"]);
  });
});

describe("the samples", () => {
  it("are all the made-up person, with codes no real person has", () => {
    for (const sample of Object.values(TEST_SAMPLES)) {
      expect(sample.recipient.first_name).toBe("Alex");
      expect(sample.recipient.last_name).toBe("Example");
      expect(sample.recipient.code ?? "DH27-H000").toMatch(/^DH27-[HMJ]000$/);
      // Only accepted people have a check-in code.
      expect(sample.recipient.code !== null).toBe(sample.recipient.status === "accepted");
    }
  });

  it("cover the three travel cases for an accepted hacker", () => {
    const text = (id: TestSampleId) => testMessage(id, accepted)!.text;
    expect(text("accepted-hacker-travel")).toContain(travelSentence(100));
    expect(text("accepted-hacker-no-travel")).toContain(TRAVEL_NONE_SENTENCE);
    expect(text("accepted-hacker")).not.toMatch(/travel reimbursement/i);
    for (const id of ["accepted-hacker-travel", "accepted-hacker-no-travel", "accepted-hacker"] as const) expect(text(id)).toContain("Your check-in code is DH27-H000.");
  });

  it("fill {{type}} for mentors and judges", () => {
    expect(testMessage("accepted-mentor", DEFAULT_TEMPLATES["accepted:staff"])!.text).toContain("confirm you as a mentor at DataHacks 2027");
    expect(testMessage("rejected-judge", DEFAULT_TEMPLATES["rejected:staff"])!.subject).toBe("[Test] Your DataHacks 2027 judge application");
    expect(testMessage("waitlisted-judge", DEFAULT_TEMPLATES["waitlisted:staff"])!.text).toContain("offering to be a judge");
  });
});

describe("a test copy", () => {
  it("is marked in the subject, above the text and above the designed email, and is otherwise the real email", () => {
    const m = testMessage("accepted-hacker-travel", accepted)!;
    expect(m.subject).toBe("[Test] You're in! Welcome to DataHacks 2027");
    expect(m.text.startsWith(`[${testNote("accepted-hacker-travel")}]\n\nHi Alex,\n\n`)).toBe(true);
    expect(testNote("accepted-hacker-travel")).toContain("Alex Example isn't a real applicant");
    expect(m.html).toContain("Test copy, sent to you as an organizer.");
    expect(m.html).toMatch(/<h1 [^>]*>You&#39;re in! Welcome to DataHacks 2027<\/h1>/);
    expect(m.html).toContain(">Open your portal</a>");
    expect(m.text + m.html + m.subject).not.toMatch(/\{\{|\}\}/);
    expect(m.qrCode).toBeNull();
  });

  it("every class builds from the default templates, small enough for Gmail not to clip", () => {
    const templates: Record<TestSampleId, { subject: string; body: string }> = {
      "accepted-hacker-travel": accepted, "accepted-hacker-no-travel": accepted, "accepted-hacker": accepted,
      "waitlisted-hacker": DEFAULT_TEMPLATES["waitlisted:hacker"], "rejected-hacker": DEFAULT_TEMPLATES["rejected:hacker"],
      "accepted-mentor": DEFAULT_TEMPLATES["accepted:staff"], "accepted-judge": DEFAULT_TEMPLATES["accepted:staff"],
      "waitlisted-mentor": DEFAULT_TEMPLATES["waitlisted:staff"], "waitlisted-judge": DEFAULT_TEMPLATES["waitlisted:staff"],
      "rejected-mentor": DEFAULT_TEMPLATES["rejected:staff"], "rejected-judge": DEFAULT_TEMPLATES["rejected:staff"],
      offer: { subject: SPOT_OFFER_TEMPLATE.subject.replace("{{deadline}}", "2:30 PM"), body: SPOT_OFFER_TEMPLATE.body.replace("{{deadline}}", "2:30 PM") },
      blast: BLASTS[0],
      received: { subject: "", body: "" },
    };
    for (const id of Object.keys(TEST_SAMPLES) as TestSampleId[]) {
      const m = testMessage(id, templates[id], { now: new Date("2026-12-13T12:00:00-08:00") })!;
      expect(m.subject.startsWith("[Test] ")).toBe(true);
      expect(m.text).toContain("Hi Alex,");
      expect(m.text + m.html + m.subject).not.toMatch(/\{\{|\}\}/);
      expect(new TextEncoder().encode(m.html).length).toBeLessThan(102_000);
      expect(m.html).not.toMatch(/<style|<script|<link|@font-face/i);
    }
  });

  it("\"received\" is the server's own email, whatever text came with the request", () => {
    const m = testMessage("received", { subject: "<b>mine</b>", body: "mine" }, { now: new Date("2026-12-13T12:00:00-08:00") })!;
    expect(m.subject).toBe("[Test] We've received your DataHacks 2027 application");
    expect(m.text).toContain("Thanks for applying to DataHacks 2027! We've received your hacker application.");
    expect(m.text + m.html).not.toContain("mine");
    expect(m.html).toContain(">Open your portal</a>");
  });

  it("attaches the sample's QR code for {{qr}}, and can't be built for a sample with no code", () => {
    const qr = BLASTS.find(b => b.id === "qr")!;
    const m = testMessage("blast", qr)!;
    expect(m.qrCode).toBe("DH27-H000");
    expect(m.html).toContain('src="cid:checkin-qr"');
    expect(testMessage("waitlisted-hacker", qr)).toBeNull();
    // {{code}} too: a real send skips someone with no code rather than leave it blank.
    expect(testMessage("waitlisted-hacker", { subject: "s", body: "Your check-in code is {{code}}." })).toBeNull();
    expect(testMessage("accepted-mentor", { subject: "s", body: "Your check-in code is {{code}}." })!.text).toContain("Your check-in code is DH27-M000.");
  });

  it("has a key of its own each time that no real send's key can equal", () => {
    const user = "99999999-2222-3333-4444-555555555555";
    const a = testEmailKey(EVENT, user, "accepted-hacker", 1);
    expect(a).toBe(`test:${EVENT}:${user}:accepted-hacker:1`);
    expect(testEmailKey(EVENT, user, "accepted-hacker", 2)).not.toBe(a);
    expect(a.length).toBeLessThanOrEqual(300);
    for (const real of [emailKeys.decision(user, "2026-12-13T00:00:00Z"), emailKeys.blast("abc", user), emailKeys.pass(user, null, "a@example.com"), receivedKey(user), reminderKey(EVENT, user)]) {
      expect(real.startsWith("test:")).toBe(false);
    }
  });

  it("says why a claim was refused", () => {
    expect(testClaimRefusal("claimed")).toBeNull();
    expect(testClaimRefusal("quota")).toMatchObject({ status: 429, code: "daily_limit" });
    expect(testClaimRefusal("rate")).toMatchObject({ status: 429, code: "rate_limit" });
    expect(testClaimRefusal("busy")).toMatchObject({ status: 409 });
    expect(testClaimRefusal(undefined)).toMatchObject({ status: 409 });
    expect(withoutAddresses("550 5.1.1 <org@example.com>: user unknown")).toBe("550 5.1.1 <[address]>: user unknown");
  });
});

describe("the send-email function's test path", () => {
  const source = readFileSync("supabase/functions/send-email/index.ts", "utf8");
  const test = source.slice(source.indexOf("async function handleTest"), source.indexOf("async function handle(req"));

  it("never touches an application, and only claims through claim_test_email", () => {
    expect(test.length).toBeGreaterThan(500);
    expect(test).not.toMatch(/from\("applications"\)|from\("attendees"\)|from\("profiles"\)|travel_reimbursement_rows|release/);
    expect(test).not.toMatch(/rpc\("claim_email"/);
    expect([...new Set([...test.matchAll(/rpc\("([a-z_]+)"/g)].map(m => m[1]))].sort())
      .toEqual(["claim_test_email", "email_test_recipient", "finish_email", "is_event_staff"]);
    // It sends to the address the database returned, not the one in the request.
    expect(test).toContain("to: organizer.email");
    expect(test).not.toContain("to: plan.to");
  });

  it("is reached before anything reads the request's application ids", () => {
    expect(source.indexOf("return await handleTest(req, input)")).toBeLessThan(source.indexOf("const { eventId, applicationIds, subject, body } = input"));
  });
});

describe("the console's side", () => {
  it("lists every class once, the reminder last", () => {
    expect(TEST_CLASSES.map(t => t.id)).toEqual([...Object.keys(TEST_SAMPLES), "reminder"]);
    expect(new Set(TEST_CLASSES.map(t => t.label)).size).toBe(TEST_CLASSES.length);
    expect(SAMPLE_PERSON.first_name).toBe("Alex");
  });

  it("uses the templates as edited in this browser, and the Email page's draft for the blast", () => {
    const byId = (id: string) => TEST_CLASSES.find(t => t.id === id)!;
    expect(templateFor(byId("rejected-hacker"), EVENT)).toEqual(DEFAULT_TEMPLATES["rejected:hacker"]);
    saveDecisionTemplates(EVENT, { ...DEFAULT_TEMPLATES, "rejected:hacker": { subject: "Edited", body: "Hi {{first_name}},\n\nEdited." } });
    expect(templateFor(byId("rejected-hacker"), EVENT)).toEqual({ subject: "Edited", body: "Hi {{first_name}},\n\nEdited." });
    expect(previewTestEmail(byId("rejected-hacker"), EVENT)!.subject).toBe("[Test] Edited");

    expect(canSendTest(byId("blast"), EVENT)).toBe(false);
    expect(previewTestEmail(byId("blast"), EVENT)).toBeNull();
    saveBlastDraft(EVENT, { subject: "Parking", body: "Hi {{first_name}},\n\nPark in the structure." });
    expect(canSendTest(byId("blast"), EVENT)).toBe(true);
    expect(templateFor(byId("blast"), EVENT)).toEqual({ subject: "Parking", body: "Hi {{first_name}},\n\nPark in the structure." });

    // The offer's {{deadline}} is filled the way the Day-of page fills it.
    expect(templateFor(byId("offer"), EVENT, Date.parse("2027-01-16T21:00:00Z"))!.subject).toMatch(/check in by \d{1,2}:\d{2}/);
    expect(previewTestEmail(byId("received"), EVENT)!.subject).toBe("[Test] We've received your DataHacks 2027 application");
    expect(previewTestEmail(byId("reminder"), EVENT)!.subject).toBe("[Test] Finish your DataHacks 2027 application");
  });

  it("asks send-email for one sample with this browser's template, and never names an application", async () => {
    fake.invoke.mockResolvedValue({ data: { test: true, sent: 1 }, error: null });
    await sendTestEmail(EVENT, " org@example.com ", TEST_CLASSES.find(t => t.id === "waitlisted-hacker")!);
    expect(fake.invoke).toHaveBeenCalledWith("send-email", {
      body: { eventId: EVENT, test: { to: "org@example.com", sample: "waitlisted-hacker" }, ...DEFAULT_TEMPLATES["waitlisted:hacker"] },
    });
    await sendTestEmail(EVENT, "org@example.com", TEST_CLASSES.find(t => t.id === "received")!);
    expect(fake.invoke).toHaveBeenLastCalledWith("send-email", { body: { eventId: EVENT, test: { to: "org@example.com", sample: "received" }, subject: "", body: "" } });
    await sendTestEmail(EVENT, "org@example.com", TEST_CLASSES.find(t => t.id === "reminder")!);
    expect(fake.invoke).toHaveBeenLastCalledWith("send-apply-reminder", { body: { eventId: EVENT, testTo: "org@example.com" } });
    for (const call of fake.invoke.mock.calls) expect(JSON.stringify(call)).not.toMatch(/applicationIds|expectStatus/);
  });

  it("reports a refusal, and says so when the function is the one from before test copies", async () => {
    const refusal = (status: number, body: object) => ({ data: null, error: { name: "FunctionsHttpError", message: "x", context: new Response(JSON.stringify(body), { status }) } });
    const blastless = TEST_CLASSES.find(t => t.id === "blast")!;
    await expect(sendTestEmail(EVENT, "org@example.com", blastless)).rejects.toThrow("Write the email on the Email page first.");
    expect(fake.invoke).not.toHaveBeenCalled();

    const test = TEST_CLASSES.find(t => t.id === "accepted-hacker")!;
    fake.invoke.mockResolvedValueOnce(refusal(403, { code: "not_organizer", error: "A test copy only goes to an organizer of this event who has signed in. Nothing was sent." }));
    await expect(sendTestEmail(EVENT, "stranger@example.com", test)).rejects.toThrow(/only goes to an organizer/);
    fake.invoke.mockResolvedValueOnce(refusal(400, { code: "bad_request", error: "Send eventId, applicationIds, subject and body." }));
    await expect(sendTestEmail(EVENT, "org@example.com", test)).rejects.toThrow("The send-email function hasn't been updated yet, so nothing was sent.");
  });
});
