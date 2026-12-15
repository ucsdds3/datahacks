// One email from the organizer console, built from its template: the subject,
// the plain text and the designed HTML (emailLayout.ts) for one person. Shared
// by send-email's real sends and its test copies, and by the console's
// previews, so all three produce the same email. No Deno or npm imports: the
// site's tests (vitest) check it (src/organizer/emailLayout.test.ts).

import { QR_MARK, plainText, renderEmail, type EmailTone } from "./emailLayout.ts";
import { fillTravel, travelLine } from "./travel.ts";

/** What the placeholders are filled from. */
export type MessageRecipient = {
  first_name: string | null;
  last_name: string | null;
  applicant_type: string;
  status: string;
  code: string | null;
  /**
   * The most they can be reimbursed for travel, in dollars; 0 when they asked and get nothing.
   * Null when they never asked or can't get one (or the template doesn't use {{travel}}).
   */
  travel: number | null;
};

export type MessageKind = "decision" | "offer" | "blast";

export const TYPE_LABEL: Record<string, string> = { hacker: "hacker", mentor: "mentor", judge: "judge", hybrid: "mentor and judge" };

export const usesQr = (text: string) => /\{\{\s*qr\s*\}\}/.test(text);

/**
 * Whether an email shows the check-in code ({{code}} in the subject or the
 * message, or {{qr}}). Someone without a code can't be sent one: "Your check-in
 * code is ." would go out, and an email can't be taken back.
 */
export const needsCode = (template: { subject: string; body: string }) =>
  usesQr(template.body) || /\{\{\s*code\s*\}\}/.test(`${template.subject}\n${template.body}`);

/**
 * Applicant-typed text is untrusted (docs/untrusted-input.md): a name could hold
 * a line break meant to add email headers, or a QR_MARK to plant an image.
 * Control characters become spaces; the HTML is escaped separately (emailLayout.ts).
 */
// deno-lint-ignore no-control-regex
// eslint-disable-next-line no-control-regex
export const oneLine = (text: string | null | undefined) => (text ?? "").replace(/[\x00-\x1f\x7f]+/g, " ").trim();

/** Only an accepted hacker is told an amount. */
const travelText = (r: MessageRecipient) => (r.applicant_type === "hacker" && r.status === "accepted" ? travelLine(r.travel) : "");

/** The template with this person's values; {{qr}} becomes QR_MARK. */
export const fillFor = (template: string, r: MessageRecipient) =>
  fillTravel(template, travelText(r)).replace(/\{\{\s*(first_name|last_name|status|type|code|qr)\s*\}\}/g, (_, key: string) => {
    switch (key) {
      case "first_name": return oneLine(r.first_name) || "there";
      case "last_name": return oneLine(r.last_name);
      case "status": return r.status;
      case "type": return TYPE_LABEL[r.applicant_type] ?? r.applicant_type;
      case "code": return r.code ?? "";
      case "qr": return QR_MARK;
      default: return "";
    }
  });

/** The accent a kind of email gets: a decision's own status; a blast is always neutral. */
export const toneFor = (kind: MessageKind, status: string): EmailTone =>
  kind !== "blast" && (status === "accepted" || status === "waitlisted" || status === "rejected") ? status : "neutral";

/** The Content-ID the QR code image is attached under. */
export const QR_CID = "checkin-qr";

export type BuiltMessage = {
  /** One line: no CR/LF from a name (or the template) can start a new header. */
  subject: string;
  text: string;
  html: string;
};

/**
 * The email for one person. `note` (test copies) goes above the text and the
 * HTML; `qrSrc` is where the QR image is (the attachment's cid: by default;
 * undefined draws a placeholder, for the console's preview).
 */
export function buildMessage(
  template: { subject: string; body: string },
  r: MessageRecipient,
  kind: MessageKind,
  options: { note?: string; subjectPrefix?: string; qrSrc?: string | null; assetBase?: string } = {},
): BuiltMessage {
  const filled = fillFor(template.body, r);
  const subject = oneLine(fillFor(template.subject, r).split(QR_MARK).join(""));
  // **bold** is for the designed email; the plain-text part has the same words without the asterisks.
  const text = plainText(filled.split(QR_MARK).join(`Check-in code: ${r.code ?? ""}`));
  const qrSrc = options.qrSrc === undefined ? `cid:${QR_CID}` : options.qrSrc;
  return {
    subject: `${options.subjectPrefix ?? ""}${subject}`,
    text: options.note ? `[${options.note}]\n\n${text}` : text,
    html: renderEmail(filled, {
      subject,
      tone: toneFor(kind, r.status),
      qr: usesQr(template.body) ? { code: r.code ?? "", ...(qrSrc ? { src: qrSrc } : {}) } : null,
      note: options.note,
      assetBase: options.assetBase,
    }),
  };
}
