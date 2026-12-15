import { supabase } from "@/lib/supabaseClient";
import { testReminderEmail } from "../../supabase/functions/_shared/applyReminder";
import { TEST_SAMPLES, testMessage, type TestSampleId } from "../../supabase/functions/_shared/testEmail";
import { sendTestReminder } from "./applyReminders";
import { loadBlastDraft } from "./blastDraft";
import { withDeadline } from "./dayOf";
import { functionErrorMessage } from "./errors";
import { isPreview } from "./preview";
import type { Template } from "./templates";
import { loadDecisionTemplates, loadOfferTemplate, type DecisionTemplates } from "./templateStore";

// Test copies, from the console's side (the Testing page): one "[Test]" email
// of each class the console sends, to an organizer. The server fills them for
// a made-up person and decides whether the address may have one
// (supabase/functions/_shared/testEmail.ts); nothing here touches an applicant.

/** The reminder's test copy is sent by its own function (send-apply-reminder), so it has its own id here. */
export type TestClassId = TestSampleId | "reminder";

export type TestClass = {
  id: TestClassId;
  label: string;
  /** Which of this browser's templates it shows; "server" wording can't be edited in the console. */
  source: keyof DecisionTemplates | "offer" | "blast" | "server";
};

const decision = (id: TestSampleId, source: keyof DecisionTemplates): TestClass => ({ id, label: TEST_SAMPLES[id].label, source });

/** Every class, in the order the Testing page lists (and "Send all" sends) them. */
export const TEST_CLASSES: TestClass[] = [
  decision("accepted-hacker-travel", "accepted:hacker"),
  decision("accepted-hacker-no-travel", "accepted:hacker"),
  decision("accepted-hacker", "accepted:hacker"),
  decision("waitlisted-hacker", "waitlisted:hacker"),
  decision("rejected-hacker", "rejected:hacker"),
  decision("accepted-mentor", "accepted:staff"),
  decision("accepted-judge", "accepted:staff"),
  decision("waitlisted-mentor", "waitlisted:staff"),
  decision("waitlisted-judge", "waitlisted:staff"),
  decision("rejected-mentor", "rejected:staff"),
  decision("rejected-judge", "rejected:staff"),
  { id: "offer", label: TEST_SAMPLES.offer.label, source: "offer" },
  { id: "blast", label: "Blast (the email being written on the Email page)", source: "blast" },
  { id: "received", label: TEST_SAMPLES.received.label, source: "server" },
  { id: "reminder", label: "Reminder to finish applying", source: "server" },
];

/** The offer email's "check in by" time in a test copy: half an hour from now. */
const sampleDeadline = (now: number) => new Date(now + 30 * 60_000).toISOString();

/**
 * The template a class is sent with: the decision and offer emails as last
 * edited in this browser (else the defaults), and the Email page's current
 * draft. Null when there's nothing to send yet (a blast with no subject or
 * text), or the wording is the server's own.
 */
export function templateFor(test: TestClass, eventId: string, now = Date.now()): Template | null {
  if (test.source === "server") return null;
  if (test.source === "offer") return withDeadline(loadOfferTemplate(eventId), sampleDeadline(now));
  if (test.source === "blast") {
    const draft = loadBlastDraft(eventId);
    return draft.subject.trim() && draft.body.trim() ? { subject: draft.subject, body: draft.body } : null;
  }
  return loadDecisionTemplates(eventId).templates[test.source];
}

/** Whether a class can be sent right now (everything but a blast nobody has written). */
export const canSendTest = (test: TestClass, eventId: string) => test.source === "server" || templateFor(test, eventId) !== null;

/** The test copy as it will look, built by the same code the server runs. Null when it can't be shown. */
export function previewTestEmail(test: TestClass, eventId: string): { subject: string; html: string } | null {
  if (test.id === "reminder") return testReminderEmail("Alex");
  const template = templateFor(test, eventId);
  if (!template && test.source !== "server") return null;
  // No image in the console: where the QR code goes is drawn as a box.
  return testMessage(test.id, template ?? { subject: "", body: "" }, { qrSrc: null });
}

/**
 * Sends one test copy to `to`. The server refuses unless that address belongs
 * to an organizer of the event, and never emails or changes an applicant.
 */
export async function sendTestEmail(eventId: string, to: string, test: TestClass): Promise<void> {
  if (test.id === "reminder") return sendTestReminder(eventId, to);
  const template = templateFor(test, eventId);
  if (!template && test.source !== "server") throw new Error("Write the email on the Email page first.");
  if (isPreview()) {
    await new Promise(resolve => setTimeout(resolve, 250));
    return;
  }
  const { error } = await supabase.functions.invoke("send-email", {
    body: { eventId, test: { to: to.trim(), sample: test.id }, subject: template?.subject ?? "", body: template?.body ?? "" },
  });
  if (!error) return;
  const info = await functionErrorMessage(error, "email");
  // The function from before test copies existed answers a test request with its usual "send these fields".
  throw new Error(info.code === "bad_request" && /applicationIds/.test(info.message)
    ? "The send-email function hasn't been updated yet, so nothing was sent."
    : info.message);
}
