// Test copies: one "[Test]" email of each class the console sends, delivered to
// an organizer so they can see it arrive before anyone real gets it. The rules,
// minus the Gmail and database plumbing (that's in send-email/index.ts). No
// Deno or npm imports, so the site's tests (vitest) check them
// (src/organizer/testEmails.test.ts) and the console lists the same classes.
//
// A test copy
//   - goes only to an address the database says belongs to an organizer of the
//     event (email_test_recipient, migration *_test_emails.sql): the address in
//     the request is only a question, never a destination by itself;
//   - is filled from the made-up person below, never from an application: the
//     test path doesn't read or write the applications table at all, so it can't
//     mark anything emailed or released;
//   - is claimed in email_log as kind 'test' with a key of its own each time
//     (claim_test_email), so it counts towards the daily limit, is rate-limited
//     per organizer, and can never stand in for, or block, a real send.

import { buildMessage, needsCode, usesQr, type BuiltMessage, type MessageKind, type MessageRecipient } from "./emailMessage.ts";
import { renderEmail } from "./emailLayout.ts";
import { isPlainEmail, receivedEmail } from "./receivedEmail.ts";
import { isUuid } from "./sendLoop.ts";

/** Nobody real: the name every test copy is addressed to. */
export const SAMPLE_PERSON = { first_name: "Alex", last_name: "Example" };
/** The travel amount in the "got travel money" sample. */
export const SAMPLE_TRAVEL = 100;

const person = (applicant_type: string, status: string, code: string | null, travel: number | null = null): MessageRecipient =>
  ({ ...SAMPLE_PERSON, applicant_type, status, code, travel });

type Sample = { label: string; kind: MessageKind | "received"; recipient: MessageRecipient };

/** Every class of email a test copy can be sent of. Codes end in 000, which no real check-in code does. */
export const TEST_SAMPLES = {
  "accepted-hacker-travel": { label: `Accepted hacker, $${SAMPLE_TRAVEL} travel reimbursement`, kind: "decision", recipient: person("hacker", "accepted", "DH27-H000", SAMPLE_TRAVEL) },
  "accepted-hacker-no-travel": { label: "Accepted hacker, asked for travel reimbursement and got none", kind: "decision", recipient: person("hacker", "accepted", "DH27-H000", 0) },
  "accepted-hacker": { label: "Accepted hacker, never asked about travel", kind: "decision", recipient: person("hacker", "accepted", "DH27-H000") },
  "waitlisted-hacker": { label: "Waitlisted hacker", kind: "decision", recipient: person("hacker", "waitlisted", null) },
  "rejected-hacker": { label: "Rejected hacker", kind: "decision", recipient: person("hacker", "rejected", null) },
  "accepted-mentor": { label: "Accepted mentor", kind: "decision", recipient: person("mentor", "accepted", "DH27-M000") },
  "accepted-judge": { label: "Accepted judge", kind: "decision", recipient: person("judge", "accepted", "DH27-J000") },
  "waitlisted-mentor": { label: "Waitlisted mentor", kind: "decision", recipient: person("mentor", "waitlisted", null) },
  "waitlisted-judge": { label: "Waitlisted judge", kind: "decision", recipient: person("judge", "waitlisted", null) },
  "rejected-mentor": { label: "Rejected mentor", kind: "decision", recipient: person("mentor", "rejected", null) },
  "rejected-judge": { label: "Rejected judge", kind: "decision", recipient: person("judge", "rejected", null) },
  "offer": { label: "Event-day spot offer to a waitlisted hacker", kind: "offer", recipient: person("hacker", "accepted", "DH27-H000") },
  "blast": { label: "Blast", kind: "blast", recipient: person("hacker", "accepted", "DH27-H000") },
  "received": { label: "\"We've received your application\"", kind: "received", recipient: person("hacker", "submitted", null) },
} as const satisfies Record<string, Sample>;

export type TestSampleId = keyof typeof TEST_SAMPLES;
export const isTestSample = (value: unknown): value is TestSampleId =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(TEST_SAMPLES, value);

export const TEST_SUBJECT_PREFIX = "[Test] ";
/** Above every test copy, so nobody takes it for the real one. */
export const testNote = (sample: TestSampleId) =>
  `Test copy, sent to you as an organizer. Sample: ${TEST_SAMPLES[sample].label}. ${SAMPLE_PERSON.first_name} ${SAMPLE_PERSON.last_name} isn't a real applicant, and nobody else received this.`;

const MAX_SUBJECT = 300;
const MAX_BODY = 20_000;

export type TestRequest =
  | { ok: true; eventId: string; to: string; sample: TestSampleId; subject: string; body: string }
  | { ok: false; status: number; code: string; error: string };

const bad = (error: string): TestRequest => ({ ok: false, status: 400, code: "bad_request", error });

/**
 * What a test request to send-email may ask for:
 *   { eventId, test: { to, sample }, subject, body }
 * `sample` is one of TEST_SAMPLES; subject and body are the template to show
 * (ignored for "received", whose wording is the server's own). Nothing here
 * names an application, and `to` is checked against the event's organizers by
 * the database before anything is sent.
 */
export function testRequest(input: unknown): TestRequest {
  const body = (input && typeof input === "object" ? input : {}) as { eventId?: unknown; test?: unknown; subject?: unknown; body?: unknown };
  const test = (body.test && typeof body.test === "object" ? body.test : {}) as { to?: unknown; sample?: unknown };
  if (!isUuid(body.eventId)) return bad("eventId must be an event id.");
  if (!isTestSample(test.sample)) return bad("That isn't one of the test emails.");
  const to = typeof test.to === "string" ? test.to.trim().toLowerCase() : "";
  if (!isPlainEmail(to)) return bad("The test address must be one plain email address.");
  const eventId = body.eventId.toLowerCase();
  if (test.sample === "received") return { ok: true, eventId, to, sample: test.sample, subject: "", body: "" };
  if (typeof body.subject !== "string" || typeof body.body !== "string" || !body.subject.trim() || !body.body.trim()) {
    return bad("The subject and message can't be empty.");
  }
  if (body.subject.length > MAX_SUBJECT || body.body.length > MAX_BODY) return bad("That email is too long to send as a test.");
  return { ok: true, eventId, to, sample: test.sample, subject: body.subject, body: body.body };
}

export type TestMessage = BuiltMessage & { /** The sample's check-in code, when the email needs its QR image attached. */ qrCode: string | null };

/**
 * The test copy of one sample: the same email a real person in that class
 * would get from this template, marked "[Test]" in the subject and above the
 * text. Null when the template can't be shown for the sample ({{code}} or {{qr}}
 * for someone with no check-in code, which a real send skips too).
 */
export function testMessage(
  sample: TestSampleId,
  template: { subject: string; body: string },
  options: { now?: Date; assetBase?: string; qrSrc?: string | null } = {},
): TestMessage | null {
  const { kind, recipient } = TEST_SAMPLES[sample];
  const note = testNote(sample);
  if (kind === "received") {
    const real = receivedEmail({ applicant_type: recipient.applicant_type, first_name: recipient.first_name, submitted_at: (options.now ?? new Date()).toISOString() });
    return {
      subject: `${TEST_SUBJECT_PREFIX}${real.subject}`,
      text: `[${note}]\n\n${real.text}`,
      html: renderEmail(real.text, { subject: real.subject, tone: "neutral", note, assetBase: options.assetBase }),
      qrCode: null,
    };
  }
  const withQr = usesQr(template.body);
  if (needsCode(template) && !recipient.code) return null;
  return {
    ...buildMessage(template, recipient, kind, { note, subjectPrefix: TEST_SUBJECT_PREFIX, assetBase: options.assetBase, qrSrc: options.qrSrc }),
    qrCode: withQr ? recipient.code : null,
  };
}

/** email_log key for a test copy: its own each time, so it can be sent again and never matches a real send's key. */
export const testEmailKey = (eventId: string, userId: string, sample: TestSampleId, at: number) => `test:${eventId}:${userId}:${sample}:${at}`;

/**
 * Why a test copy can't be claimed, for the console; null when it can.
 * (claim_test_email answers what claim_email does, plus "rate".)
 */
export function testClaimRefusal(claim: unknown): { status: number; code: string; error: string } | null {
  if (claim === "claimed") return null;
  if (claim === "quota") return { status: 429, code: "daily_limit", error: "Gmail's daily limit is reached, so the test wasn't sent." };
  if (claim === "rate") return { status: 429, code: "rate_limit", error: "That's a lot of test copies in a few minutes. Wait a little and try again. Nothing was sent." };
  return { status: 409, code: "busy", error: "That test is already on its way." };
}

/** SMTP errors can quote the address they were about; it's taken out before the error is recorded or shown. */
export const withoutAddresses = (text: string) => text.replace(/[^\s<>()[\]"',;:]+@[^\s<>()[\]"',;:]+/g, "[address]");
