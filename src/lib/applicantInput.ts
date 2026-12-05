// What an applicant may type, and how what they typed is shown back. The
// database enforces the same rules (supabase/migrations/*_application_checks.sql)
// for anyone who skips the website; these keep a person from hitting them.
// See docs/untrusted-input.md.

import { GENERAL_CONTACT_EMAIL, TIMELINE } from "@/staff-portal/config";
import { friendlyError } from "./friendlyError";
import { EVENT_TIME_ZONE, formatPacificDate } from "./pacificTime";

/**
 * Longest answer each kind of field accepts in the forms. Each is below the
 * database's cap for that column (in brackets), so the form always stops first.
 */
export const MAX_LENGTH = {
  name: 80, // first_name, last_name [100], emergency contact's relationship [100]
  short: 150, // city, school, major, minor, organization, role, travel region, suggested food/activity, emergency contact's name [200]
  link: 400, // every *_url [500]
  essay: 3000, // essays, travel note [4000]
  bio: 1500, // mentor blurb [4000]
  brief: 500, // funniest joke, lifetime goal [1000], dietary restrictions [1000]
} as const;

/** Mirrors application_email_check: one plain address, nothing that could add recipients or headers. */
const EMAIL = /^[A-Za-z0-9._+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
export const isValidEmail = (value: string) => value.length <= 254 && EMAIL.test(value);

/**
 * Mirrors the database's link rule: https only, a plain host (no user@ part),
 * no whitespace, quotes, angle brackets, backslashes or control characters.
 */
// eslint-disable-next-line no-control-regex
const HTTPS_LINK = /^https:\/\/[a-z0-9.-]+(:[0-9]+)?([/?#][^\s"<>\\\x00-\x1f\x7f]*)?$/i;
export const isHttpsLink = (value: string) => value.length <= 500 && HTTPS_LINK.test(value);

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_EXCEPT_LINE_BREAKS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** A one-line answer as saved: pasted tabs or line breaks become spaces, ends trimmed. */
export const cleanLine = (value: string) => value.replace(CONTROL, " ").trim();

/** A long answer as saved: keeps line breaks and tabs, drops other control characters, ends trimmed. */
export const cleanText = (value: string) => value.replace(CONTROL_EXCEPT_LINE_BREAKS, "").trim();

/**
 * An applicant-supplied link, safe to put in an href: http(s) only, so a
 * javascript: or data: "link" is shown as text instead of becoming clickable.
 */
export function safeHref(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** mailto: for a plain address only, so "a@b.com?cc=..." can't prefill anything. */
export const safeMailto = (email: string | null | undefined) =>
  email && isValidEmail(email) ? `mailto:${email}` : null;

const pad = (n: number) => String(n).padStart(2, "0");

/** Days in a month (1-12) of a year. */
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * The birthdate input's range: 1900-01-01 to 18 years before the event's first day in Pacific
 * time (hackers must be 18 by then, as the check-in desk checks), which the database checks too
 * (applications_require_18_by_event). Someone born Feb 29 turns 18 on Feb 28, as Postgres counts.
 */
export function birthdateBounds(eventStart = TIMELINE.eventStart) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: EVENT_TIME_ZONE, year: "numeric", month: "numeric", day: "numeric" })
    .formatToParts(eventStart);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === type)?.value);
  const [year, month, day] = [part("year"), part("month"), part("day")];
  // On the last day of a month, everyone born by that month's last day 18 years earlier is 18
  // (an event on Feb 28, 2026 takes Feb 29, 2008; one on Feb 29, 2028 takes Feb 28, 2010).
  const maxDay = day === daysIn(year, month) ? daysIn(year - 18, month) : day;
  return { min: "1900-01-01", max: `${year - 18}-${pad(month)}-${pad(maxDay)}` };
}

/** What the form says about a later birthdate; the database says the same. */
export const UNDER_18_MESSAGE = `You need to be 18 or older by ${formatPacificDate(TIMELINE.eventStart)}.`;

const FIELD_LABEL: Record<string, string> = {
  first_name: "first name", last_name: "last name", email: "email", phone: "phone number",
  country_of_residence: "country", city_of_residence: "city", school: "school", major: "major", minor: "minor",
  organization: "company or lab", role_title: "role", travel_region: "travel origin",
  linkedin_url: "LinkedIn link", github_url: "GitHub link", devpost_url: "Devpost link", resume_url: "resume link",
  essay_proudest_project: "proudest project", essay_unique_thing: "something unique", essay_goal: "event goal",
  bio: "blurb", travel_stipend_reason: "travel note", funniest_joke: "funniest joke", lifetime_goal: "lifetime goal",
  suggested_food: "food suggestion", suggested_activity: "activity suggestion",
  gender: "gender", race_ethnicity: "race/ethnicity", level_of_study: "level of study",
  graduation_year: "graduation year", hackathon_experience: "hackathon experience", travel_method: "travel method",
  travel_distance: "travel distance", heard_about: "how you heard about us", birthdate: "birthdate",
  emergency_contact_name: "emergency contact's name", emergency_contact_phone: "emergency contact's phone number",
  emergency_contact_relation: "emergency contact's relationship", dietary_restrictions: "dietary restrictions",
  shirt_size: "T-shirt size", overnight_stay: "overnight answer", team_matching: "teammates answer",
};

/**
 * The applications-open trigger (applications_require_open_event) raises a check
 * violation whose message is written for people: "Applications for DataHacks 2027
 * aren't open right now." The MCP server passes it through the same way.
 */
export const isApplicationsClosedError = (error: { code?: string; message: string }) =>
  error.code === "23514" && error.message.startsWith("Applications for ");

/** So does the age trigger (applications_require_18_by_event): "You need to be 18 or older by January 16, 2027." */
const isUnder18Error = (error: { code?: string; message: string }) =>
  error.code === "23514" && error.message.startsWith("You need to be 18 or older by ");

/** What to tell an applicant when saving their application fails. */
export function applicationErrorMessage(error: { code?: string; message: string }): string {
  // 23505 = unique violation: one application per account per event
  if (error.code === "23505") return "You've already applied. Your status is on the portal's Status page.";
  if (isApplicationsClosedError(error) || isUnder18Error(error)) return error.message;
  // 23503 = foreign key violation: applications.user_id needs the account's profiles row.
  // The form makes it just before saving (portal/profile.ts), so this means that failed
  // too; submitting again tries both again.
  if (error.code === "23503") {
    console.error("Couldn't save the application:", error);
    return `We couldn't finish setting up your DataHacks account. Submit again in a minute; if it keeps happening, email ${GENERAL_CONTACT_EMAIL}.`;
  }
  if (error.code === "23514") {
    const field = error.message.match(/application_([a-z_]+)_check/)?.[1];
    const label = field && FIELD_LABEL[field];
    if (label) return `We couldn't save your ${label}: it may be too long or in a format we can't accept. Check it and try again.`;
    return "Some answers are missing or in a format we can't accept. Check the form and try again.";
  }
  // Network failures, an expired sign-in, anything else: plain English, never the raw text.
  console.error("Couldn't save the application:", error);
  return friendlyError(error);
}
