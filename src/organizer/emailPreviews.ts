import { buildMessage, type BuiltMessage, type MessageKind, type MessageRecipient } from "../../supabase/functions/_shared/emailMessage";
import { TEST_SAMPLES } from "../../supabase/functions/_shared/testEmail";
import type { Template } from "./templates";
import type { Decision, Kind, Row } from "./types";

// Previews of the console's emails, built by the code the send-email function
// runs (supabase/functions/_shared/emailMessage.ts), so the subject, the words
// and the design shown are the ones that go out. Shown with EmailPreview.

/** A row as the server fills an email from it. */
const recipientOf = (row: Row): MessageRecipient => ({
  first_name: row.first_name,
  last_name: row.last_name,
  applicant_type: row.applicant_type,
  status: row.status ?? "submitted",
  code: row.code ?? null,
  travel: row.travel ? row.travel.effective : null,
});

/** The email one person would get. Where the QR code goes is drawn as a box (the real email has the image). */
export const previewEmail = (template: Template, row: Row, kind: MessageKind): BuiltMessage =>
  buildMessage(template, recipientOf(row), kind, { qrSrc: null });

const SAMPLE_FOR: Record<`${Decision}:${Kind}`, keyof typeof TEST_SAMPLES> = {
  "accepted:hacker": "accepted-hacker-travel",
  "accepted:staff": "accepted-mentor",
  "waitlisted:hacker": "waitlisted-hacker",
  "waitlisted:staff": "waitlisted-mentor",
  "rejected:hacker": "rejected-hacker",
  "rejected:staff": "rejected-mentor",
};

/** A decision email as a made-up person in that group would get it (the Release dialog, which shows no one in particular). */
export const previewDecisionEmail = (key: `${Decision}:${Kind}`, template: Template): BuiltMessage =>
  buildMessage(template, TEST_SAMPLES[SAMPLE_FOR[key]].recipient, "decision", { qrSrc: null });
