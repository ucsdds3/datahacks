import { fillTravel, travelLine } from "../../supabase/functions/_shared/travel";
import { RSVP_DEADLINE_DAY } from "../staff-portal/config";
import { TYPE_LABEL, fullName, type Decision, type Kind, type Row } from "./types";

export type Template = { subject: string; body: string };

export const PLACEHOLDERS = ["first_name", "last_name", "status", "type", "code", "qr", "travel"] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];
export type TemplateVars = Partial<Record<Placeholder, string>>;

/**
 * Replaces {{name}} with its value. Unknown or missing names become empty.
 * An empty {{travel}} on a line of its own takes its blank line with it.
 */
export function fillTemplate(text: string, vars: TemplateVars): string {
  return fillTravel(text, vars.travel ?? "").replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, name: string) => vars[name as Placeholder] ?? "");
}

const KNOWN_PLACEHOLDERS = new Set<string>(PLACEHOLDERS);

/**
 * What's wrong with a decision email before it goes to a whole group, or null.
 * The send-email function refuses an empty subject or message, and that would
 * only show after the decisions are already released. It fills only the
 * placeholders above and leaves anything else in {{braces}} as written, so a
 * typo like {{firstname}} would reach everyone.
 */
export function templateProblem(t: Template): string | null {
  if (!t.subject.trim()) return "has no subject";
  if (!t.body.trim()) return "has no message";
  const unknown = [...new Set([...`${t.subject}\n${t.body}`.matchAll(/\{\{([^{}]*)\}\}/g)]
    .map(m => m[1]).filter(name => !KNOWN_PLACEHOLDERS.has(name.trim())))];
  if (unknown.length) {
    return `has ${unknown.map(u => `{{${u}}}`).join(", ")}, which ${unknown.length === 1 ? "isn't a placeholder" : "aren't placeholders"} and would be sent exactly as written`;
  }
  // Half a placeholder ("{{first_name}", "{{code}}}}"): the function fills what it can and sends the stray braces.
  const stray = `${t.subject}\n${t.body}`.replace(/\{\{[^{}]*\}\}/g, "").match(/\{\{|\}\}/);
  return stray ? `has a stray ${stray[0]}, which would be sent exactly as written` : null;
}

const STATUS_WORD: Record<string, string> = {
  accepted: "accepted",
  waitlisted: "waitlisted",
  rejected: "not accepted",
  submitted: "under review",
  draft: "in progress",
};

export function varsFor(row: Row): TemplateVars {
  return {
    first_name: row.first_name?.trim() || fullName(row),
    last_name: row.last_name?.trim() ?? "",
    status: STATUS_WORD[row.status ?? "submitted"] ?? row.status ?? "",
    type: TYPE_LABEL[row.applicant_type].toLowerCase(),
    code: row.code ?? "",
    // The email itself gets an image; the preview shows where it goes.
    qr: row.code ? `[QR code for ${row.code}]` : "[no check-in code yet]",
    // Accepted hackers only, as the email function fills it: their amount, the "not able to offer" sentence for
    // someone who asked and gets $0, and empty for someone who never asked.
    travel: row.applicant_type === "hacker" && row.status === "accepted" ? travelLine(row.travel ? row.travel.effective : null) : "",
  };
}

const SIGN_OFF = "\n\nThe DataHacks team\nData Science Student Society at UC San Diego\ninfo@ds3.club";
const PORTAL = "https://datahacks.ds3ucsd.com/portal";

/** Starting points for the decision emails; organizers edit them before releasing. */
export const DEFAULT_TEMPLATES: Record<`${Decision}:${Kind}`, Template> = {
  "accepted:hacker": {
    subject: "You're in! Welcome to DataHacks 2027",
    body:
      "Hi {{first_name}},\n\n" +
      "Congratulations, **you've been accepted** to DataHacks 2027! It runs Saturday and Sunday, January 16–17, at UC San Diego.\n\n" +
      // What the portal asks of an accepted hacker today: the "Are you coming?" card and the waiver.
      // **...** is shown bold in the designed email (emailLayout.ts) and without the asterisks in the plain text.
      `Your spot isn't confirmed until you tell us you're coming. **Do that by ${RSVP_DEADLINE_DAY}**, and sign the liability waiver (required to attend), both in the portal.\n\n` +
      "We'll email you again before the event with the schedule, parking, what to bring and everything else.\n\n" +
      PORTAL + "\n\n" +
      // Their travel reimbursement amount, or that there is none; the whole line goes for anyone who never asked.
      "{{travel}}\n\n" +
      // Passes are sent later from the Passes page, not at release.
      "Your check-in pass will arrive in a separate email closer to the event, and you'll show it when you arrive.\n\n" +
      "Can't make it anymore? Press \"I can't make it\" in the portal so we can offer your spot to someone on the waitlist.\n\n" +
      "We can't wait to see what you build." +
      SIGN_OFF,
  },
  "accepted:staff": {
    subject: "Welcome to the DataHacks 2027 team",
    body:
      "Hi {{first_name}},\n\n" +
      "Thank you for applying. We're excited to **confirm you as a {{type}}** at DataHacks 2027!\n\n" +
      "Mentors: we need you on Saturday, January 16, from 12:00 to 4:00 PM. Coffee is served the whole time, and lunch is at 1:00 PM.\n\n" +
      "Judges: we need you on Sunday, January 17, from 12:00 to 4:00 PM. It starts with a campus tour from 12:00 to 1:00, then judge onboarding at 1:00 PM, when we'll serve you food.\n\n" +
      "Please sign in to the portal to sign the liability waiver and read your handbook and the run of show:\n" +
      PORTAL + "\n\n" +
      "If your plans change, just reply to this email." +
      SIGN_OFF,
  },
  "waitlisted:hacker": {
    subject: "You're on the waitlist for DataHacks 2027",
    body:
      "Hi {{first_name}},\n\n" +
      "Thank you for applying to DataHacks 2027. We received far more applications than we have spots, and **you're on our waitlist**.\n\n" +
      "Spots open up as accepted hackers drop out, and we'll email you right away if one becomes yours. " +
      "You can check your status anytime at " + PORTAL + "." +
      SIGN_OFF,
  },
  "waitlisted:staff": {
    subject: "Your DataHacks 2027 {{type}} application",
    body:
      "Hi {{first_name}},\n\n" +
      "Thank you for offering to be a {{type}} at DataHacks 2027. Our spots are full for now, so **we've placed you on our waitlist** " +
      "and will reach out if we need more help." +
      SIGN_OFF,
  },
  "rejected:hacker": {
    subject: "Your DataHacks 2027 application",
    body:
      "Hi {{first_name}},\n\n" +
      "Thank you for applying to DataHacks 2027. We received far more applications than we could accept, " +
      "and unfortunately **we aren't able to offer you a spot** this year.\n\n" +
      "This isn't a judgement of your potential. We'd love to see you at other DS3 events, and we hope you'll apply again next year." +
      SIGN_OFF,
  },
  "rejected:staff": {
    subject: "Your DataHacks 2027 {{type}} application",
    body:
      "Hi {{first_name}},\n\n" +
      "Thank you for offering to be a {{type}} at DataHacks 2027. **We aren't able to bring you on this year**, " +
      "but we really appreciate it and hope to work with you in the future." +
      SIGN_OFF,
  },
};

/**
 * Event day: sent to each waitlisted hacker given a spot that opened up (the
 * console's Day-of page), just before their wallet pass. {{deadline}} is the
 * time they have to check in by, filled by the console (dayOf.ts withDeadline).
 */
export const SPOT_OFFER_TEMPLATE: Template = {
  subject: "A spot opened up at DataHacks 2027: check in by {{deadline}}",
  body:
    "Hi {{first_name}},\n\n" +
    "A spot just opened up at DataHacks 2027, and it's yours if you can come today.\n\n" +
    "Please check in by {{deadline}}. After that, we'll give the spot to the next person on the waitlist.\n\n" +
    "Your check-in code is {{code}}. Your wallet pass is on its way in a separate email. Show it (or the code) at the check-in desk.\n\n" +
    "Can't make it? Reply to this email so we can offer the spot to someone else." +
    SIGN_OFF,
};
