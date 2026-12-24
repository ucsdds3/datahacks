import type { Quota, ReleasedRow, SendResult, StageOutcome, WalletPassResult } from "./data";
import { canBeReimbursed, travelFor } from "./travel";
import { LIST_FIELDS, REVIEW_FIELDS, type Application, type Decision, type ListApplication, type Row, type Status, type Travel } from "./types";
import type { MlhExportApp } from "./mlhExport";
import type { Logistics } from "./logistics";

/**
 * `npm run dev` with `?preview`: the console runs on sample applicants held in
 * memory, so it can be clicked through without an organizer account. Staging
 * works; releasing and emailing say they're preview-only. Never on in a build.
 */
export const isPreview = () => import.meta.env.DEV && new URLSearchParams(window.location.search).has("preview");

export const PREVIEW_EVENT_ID = "preview-event";

/**
 * `?preview=<mode>` acts out a failure, to see how the console handles it:
 *   release-drop   the release goes through but its reply is lost (network drop)
 *   release-error  the release is refused (a database error object, as Supabase returns it)
 *   email-fails    the decision emails stop partway with a network error (once)
 *   conflict       someone else changed the first application you stage
 *   daily-limit    the Gmail daily limit is almost used up (the apply reminder stops after 3)
 * Modes combine with commas (?preview=release-drop,email-fails). Nothing is
 * ever sent: releases and emails only change the sample rows.
 */
const hasMode = (mode: string) => (new URLSearchParams(window.location.search).get("preview") ?? "").split(",").includes(mode);

const base: Omit<Application, "id" | "applicant_type" | "status" | "first_name" | "last_name" | "email"> = {
  user_id: null, event_id: PREVIEW_EVENT_ID, submitted_at: "2026-11-10T12:00:00-08:00", phone: "(858) 555-0100",
  school: null, level_of_study: null, major: null, minor: null, graduation_year: null, organization: null, role_title: null,
  resume_url: null, linkedin_url: "https://www.linkedin.com/in/example", devpost_url: null,
  judging_track: null, bio: null, ucsd_affiliation: null, essay_proudest_project: null, essay_unique_thing: null, essay_goal: null,
  funniest_joke: null, lifetime_goal: null, birthdate: null, attended_before: null,
  suggested_food: null, suggested_activity: null, heard_about: null,
  emergency_contact_name: null, emergency_contact_phone: null, emergency_contact_relation: null, dietary_restrictions: null,
  shirt_size: null, overnight_stay: null, team_matching: null, logistics_source: null,
  decision: null, decision_released_at: null, decision_emailed_at: null,
  decided_by: null, decided_at: null, decision_version: 0,
  gender: null, race_ethnicity: null, city_of_residence: "San Diego", country_of_residence: "United States",
  hackathon_experience: null, github_url: "https://github.com/example", wants_travel_stipend: false,
  travel_region: null, travel_method: null, travel_distance: null, travel_stipend_reason: null,
};

/** A whole sample application plus its roster fields; the tables only get the list columns of it. */
type Sample = Application & Pick<Row, "code" | "checkedIn" | "passSentAt" | "waiverSignedAt" | "mlh" | "attendance" | "rsvpDeadline"> & {
  /** An organizer's travel reimbursement amount; without one they get nothing (travel.ts). */
  travelOverride?: number | null;
};

const hacker = (id: number, first: string, last: string, school: string, extra: Partial<Sample> = {}): Sample => ({
  ...base, id: `h${id}`, applicant_type: "hacker", status: "submitted", first_name: first, last_name: last,
  email: `${first.toLowerCase()}@example.edu`, school, level_of_study: "Undergraduate", major: "Data Science",
  graduation_year: "2028", essay_proudest_project: "A model that predicts campus shuttle delays from GPS pings.",
  essay_unique_thing: "I've run three workshops on data visualization.", essay_goal: "Ship something end to end in a weekend.",
  funniest_joke: id % 2 === 0 ? "I told a joke about a regression model. It didn't fit." : null,
  lifetime_goal: id % 3 === 0 ? "Teach a stats class someday." : null, birthdate: "2005-06-15", attended_before: id % 2 === 0,
  suggested_food: "Boba", suggested_activity: "Smash tournament", heard_about: ["Tabling on campus"], code: null, checkedIn: false, passSentAt: null, waiverSignedAt: null,
  emergency_contact_name: "Alex Example", emergency_contact_phone: "(858) 555-0110", emergency_contact_relation: "Parent",
  dietary_restrictions: id % 3 === 0 ? "Vegetarian" : null, shirt_size: ["S", "M", "L", "XL"][id % 4],
  overnight_stay: ["yes", "no", "maybe"][id % 3], team_matching: ["looking_for_team", "team_needs_members", "have_full_team"][id % 3], logistics_source: "applicant",
  // Every other sample hacker has agreed to MLH's checkboxes (shown with ?preview&mlh).
  mlh: id % 2 === 0
    ? { codeOfConductAt: "2026-11-12T10:00:00-08:00", dataSharingAt: "2026-11-12T10:00:00-08:00", emailsOptIn: id % 4 === 0 }
    : { codeOfConductAt: null, dataSharingAt: null, emailsOptIn: false },
  attendance: null,
  ...extra,
});

const staff = (id: number, first: string, last: string, type: Application["applicant_type"], org: string, extra: Partial<Sample> = {}): Sample => ({
  ...base, id: `s${id}`, applicant_type: type, status: "submitted", first_name: first, last_name: last,
  email: `${first.toLowerCase()}@example.com`, organization: org, role_title: "Engineer", ucsd_affiliation: "alumni",
  resume_url: "https://drive.google.com/file/d/example/view",
  bio: type === "judge" ? null : "I build data pipelines and love helping teams get unstuck on modelling questions.",
  judging_track: type === "mentor" ? null : "biotech_life_sciences", code: null, checkedIn: false, passSentAt: null, waiverSignedAt: null, attendance: null, ...extra,
});

let rows: Sample[] = [
  hacker(1, "Ava", "Chen", "UC San Diego", { submitted_at: "2026-11-02T10:00:00-08:00" }),
  hacker(2, "Ben", "Ortiz", "UC Irvine", { wants_travel_stipend: true, travel_region: "Irvine, CA", travel_method: "Train", travel_distance: "50–200 miles", decision: "accepted", decided_by: "organizer@example.com", decided_at: "2026-12-04T15:04:00-08:00", decision_version: 1 }),
  hacker(3, "Chloe", "Nguyen", "UC San Diego", { submitted_at: "2026-12-05T09:00:00-08:00", decision: "waitlisted" }),
  hacker(4, "Dev", "Patel", "SDSU", { status: "accepted", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z", decision_emailed_at: "2026-12-01T00:01:00Z", code: "DH27-H001", checkedIn: true, passSentAt: "2026-12-01T00:05:00Z", waiverSignedAt: "2026-12-02T18:00:00Z", attendance: { answer: "confirmed", at: "2026-12-01T09:00:00Z" } }),
  hacker(5, "Ema", "Rossi", "UCLA", { status: "rejected", decision: "rejected", decision_released_at: "2026-12-01T00:00:00Z", decision_emailed_at: "2026-12-01T00:01:00Z" }),
  hacker(6, "Farah", "Haddad", "UC San Diego", { status: "accepted", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z", decision_emailed_at: "2026-12-01T00:01:00Z", code: "DH27-H002" }),
  hacker(7, "Gus", "Kim", "UC Davis", { status: "draft", submitted_at: null }),
  hacker(8, "Hana", "Sato", "UC San Diego", { decision: "rejected", decision_version: 1 }),
  hacker(11, "Ivan", "Reyes", "UC Riverside", { status: "accepted", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z", decision_emailed_at: "2026-12-01T00:01:00Z", code: "DH27-H003", attendance: { answer: "declined", at: "2026-12-03T17:30:00Z" },
    // Given until Wednesday, December 30 (11:59 PM Pacific) to answer, for the drawer's RSVP deadline.
    rsvpDeadline: "2026-12-31T07:59:59.000Z" }),
  hacker(9, "Wren", "Example", "UC San Diego", { status: "withdrawn", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z", decision_emailed_at: "2026-12-01T00:01:00Z" }),
  // Accepted from further away, for the travel reimbursement counter and dropdown.
  hacker(14, "Omar", "Example", "Georgia Institute of Technology", { decision: "accepted", decision_version: 1, city_of_residence: "Atlanta",
    wants_travel_stipend: true, travel_region: "Atlanta, GA", travel_method: "Plane", travel_distance: "Over 500 miles", travelOverride: 150 }),
  hacker(15, "Priya", "Example", "University of Michigan", { status: "accepted", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z", code: "DH27-H004", city_of_residence: "Ann Arbor",
    wants_travel_stipend: true, travel_region: "Ann Arbor, Michigan", travel_method: "Plane", travel_distance: "Over 500 miles", travelOverride: 100 }),
  hacker(16, "Quinn", "Example", "University of Toronto", { decision: "accepted", decision_version: 1, city_of_residence: "Toronto", country_of_residence: "Canada",
    wants_travel_stipend: true, travel_region: "Toronto, Canada", travel_method: "Plane", travel_distance: "From outside the US", travelOverride: 75 }),
  hacker(17, "Rosa", "Example", "Stanford University", { decision: "accepted", decision_version: 1, city_of_residence: "Palo Alto",
    wants_travel_stipend: true, travel_region: "Palo Alto, CA", travel_method: "Car", travel_distance: "200–500 miles" }),
  // More to review, with answers as long as real ones, so the drawer can be gone through like a real batch.
  ...([["Ivy", "Park", "UC San Diego"], ["Jon", "Reyes", "UC Berkeley"], ["Kai", "Mori", "UC San Diego"], ["Lena", "Okafor", "Cal Poly SLO"], ["Milo", "Singh", "UC San Diego"], ["Noor", "Aziz", "UC Riverside"]] as const)
    .map(([first, last, school], i) => hacker(20 + i, first, last, school, {
      submitted_at: `2026-11-${10 + i}T14:00:00-08:00`, major: ["Data Science", "Cognitive Science", "Math-CS", "Statistics", "Bioinformatics", "Economics"][i],
      minor: i % 2 ? "Design" : null, graduation_year: String(2027 + (i % 3)), hackathon_experience: ["None", "1-2", "3-5", "6+"][i % 4],
      resume_url: "https://drive.google.com/file/d/example/view", devpost_url: i % 2 ? "https://devpost.com/example" : null,
      wants_travel_stipend: i % 3 === 1, travel_region: i % 3 === 1 ? "Northern California" : null, travel_method: i % 3 === 1 ? "Plane" : null, travel_distance: i % 3 === 1 ? "200–500 miles" : null,
      essay_proudest_project: "Last spring I built a dashboard for a campus food pantry that tracks what comes in and what runs out. I scraped two years of their paper sign-in sheets into a spreadsheet, cleaned it, and fit a simple seasonal model so volunteers know what to ask donors for each week.\n\nThe model was the easy part. The hard part was getting volunteers to trust it, so I added a page that shows last week's guess next to what actually happened. They still use it.",
      essay_unique_thing: "I've spent three years tutoring intro statistics, so I'm good at explaining a result to someone who doesn't want to hear about p-values. On a team I'm usually the one who writes the README and gives the demo.",
      essay_goal: "I want to finish something with strangers. Most of my projects are solo or with friends, and I'd like to learn how other people split up work when there are only 24 hours.",
    })),
  staff(1, "Jane", "Doe", "mentor", "Qualcomm", { heard_about: ["Word of Mouth"] }),
  staff(2, "Raj", "Iyer", "hybrid", "Intuit", { decision: "accepted", heard_about: ["DataHacks Industry Sponsor", "MLH email"] }),
  staff(3, "Mia", "Lopez", "judge", "UC San Diego", { status: "accepted", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z", code: "DH27-J001", attendance: { answer: "confirmed", at: "2026-12-18T09:00:00-08:00" } }),
];

export const previewRows = (): Row[] => rows.map(r => ({
  ...(Object.fromEntries([...LIST_FIELDS, ...REVIEW_FIELDS].map(f => [f, r[f]])) as ListApplication),
  code: r.code, checkedIn: r.checkedIn, passSentAt: r.passSentAt, waiverSignedAt: r.waiverSignedAt,
  ...(r.mlh ? { mlh: r.mlh } : {}),
  attendance: r.attendance ?? null,
  travel: travelFor(r, r.travelOverride),
  rsvpDeadline: r.rsvpDeadline ?? null,
}));

/** The MLH export's columns for the sample hackers who agreed to share their data. */
export const previewMlhExport = (): MlhExportApp[] =>
  rows.filter(r => r.applicant_type === "hacker" && r.mlh?.dataSharingAt).map((r, i) => ({
    id: r.id, first_name: r.first_name, last_name: r.last_name, email: r.email, phone: r.phone, school: r.school,
    level_of_study: "Undergraduate (3+ year: bachelor's)", country_of_residence: r.country_of_residence,
    birthdate: `200${i % 7}-0${(i % 9) + 1}-15`,
    mlh_code_of_conduct_at: r.mlh!.codeOfConductAt, mlh_data_sharing_at: r.mlh!.dataSharingAt, mlh_emails_opt_in: r.mlh!.emailsOptIn,
  }));

/** The whole sample application, as the detail drawer loads it. */
export function previewApplication(id: string): Application | null {
  const found = rows.find(r => r.id === id);
  if (!found) return null;
  const { code, checkedIn, passSentAt, waiverSignedAt, mlh, attendance, travelOverride, rsvpDeadline, ...app } = found;
  return app;
}

/** Preview: an organizer's travel reimbursement amount for a sample hacker (null: none saved). */
export function previewSetTravel(id: string, amount: number | null): Travel {
  const r = rows.find(x => x.id === id);
  if (!r || r.applicant_type !== "hacker") throw new Error("Only hackers can get travel reimbursement.");
  // An exception (UCSD, or didn't ask) set to $0 or none is removed, as in the database.
  r.travelOverride = !canBeReimbursed(r) && !amount ? null : amount;
  rows = [...rows];
  return travelFor(r, r.travelOverride) ?? { suggested: 0, override: null, effective: 0 };
}

/** Preview: a sample hacker's own RSVP deadline (null: back to everyone's). */
export function previewSetRsvpDeadline(id: string, deadline: string | null): string | null {
  const r = rows.find(x => x.id === id);
  if (!r || r.applicant_type !== "hacker") throw new Error("Only hackers have an RSVP deadline.");
  r.rsvpDeadline = deadline;
  rows = [...rows];
  return deadline;
}

let conflictShown = false;

export function previewStage(items: { id: string; decision_version?: number }[], decision: Decision | null): StageOutcome {
  const outcome: StageOutcome = { updated: [], conflicts: [], drafts: [], withdrawn: [], missing: [] };
  for (const item of items) {
    const r = rows.find(x => x.id === item.id);
    if (!r) { outcome.missing.push(item.id); continue; }
    if (r.status === "withdrawn") { outcome.withdrawn!.push(item.id); continue; }
    if (r.status === "draft" && decision) { outcome.drafts.push(item.id); continue; }
    if (hasMode("conflict") && !conflictShown) {
      // Someone else accepted this one a minute ago.
      conflictShown = true;
      Object.assign(r, { decision: "accepted", decided_by: "another.organizer@example.com", decided_at: new Date(Date.now() - 60_000).toISOString(), decision_version: r.decision_version + 1 });
      outcome.conflicts.push({ id: r.id, decision: r.decision, decided_by: r.decided_by, decided_at: r.decided_at, version: r.decision_version });
      continue;
    }
    if (r.decision !== decision) {
      Object.assign(r, { decision, decided_by: "preview@ds3.club", decided_at: new Date().toISOString(), decision_version: r.decision_version + 1 });
    }
    outcome.updated.push({ id: r.id, version: r.decision_version });
  }
  rows = [...rows];
  return outcome;
}

let nextCode = 10;

/** Releases the sample rows shown (like the database: only unchanged versions, never drafts or withdrawn ones). */
export async function previewRelease(targets: { id: string; decision_version: number }[]): Promise<{ released: ReleasedRow[]; notReleased: string[] }> {
  await new Promise(resolve => setTimeout(resolve, 400));
  if (hasMode("release-error")) throw { message: "Not authorized", code: "P0001", details: null, hint: null };
  const released: ReleasedRow[] = [];
  for (const t of targets) {
    const r = rows.find(x => x.id === t.id);
    if (!r || !r.decision || r.status === "draft" || r.status === "withdrawn" || r.status === r.decision || r.decision_version !== t.decision_version) continue;
    Object.assign(r, {
      status: r.decision, decision_released_at: new Date().toISOString(), decision_emailed_at: null,
      code: r.decision === "accepted" ? r.code ?? `DH27-${r.applicant_type === "hacker" ? "H" : "M"}0${nextCode++}` : null,
    });
    released.push({ application_id: r.id, email: r.email, first_name: r.first_name, applicant_type: r.applicant_type, status: r.status! });
  }
  rows = [...rows];
  if (hasMode("release-drop")) {
    throw Object.assign(new TypeError("Failed to fetch"), { name: "TypeError" });
  }
  const done = new Set(released.map(r => r.application_id));
  return { released, notReleased: targets.map(t => t.id).filter(id => !done.has(id)) };
}

let emailsSentInPreview = 0;
let emailFailedOnce = false;

/** Marks the sample rows as emailed (decisions); in email-fails mode, stops with a network error after the first one. */
export async function previewSendEmails(ids: string[], kind: string, onProgress?: (done: number) => void): Promise<SendResult> {
  const result: SendResult = { sent: 0, skipped: [], failed: [], notSent: [], stopped: null, quota: previewQuota() };
  for (const [i, id] of ids.entries()) {
    await new Promise(resolve => setTimeout(resolve, 150));
    if (hasMode("email-fails") && !emailFailedOnce && emailsSentInPreview >= 1) {
      emailFailedOnce = true;
      const { SendError } = await import("./data");
      result.notSent = ids.slice(i);
      throw new SendError("Couldn't reach the email service (a network problem, or it timed out). Anyone already sent to is recorded, so sending again only reaches the rest.", result, "network");
    }
    const r = rows.find(x => x.id === id);
    if (kind !== "blast" && r?.decision_emailed_at) { result.skipped.push({ id, reason: "already_sent" }); continue; }
    if (r && kind !== "blast") r.decision_emailed_at = new Date().toISOString();
    result.sent++;
    emailsSentInPreview++;
    onProgress?.(i + 1);
  }
  rows = [...rows];
  return result;
}

export async function previewSendPasses(ids: string[], onProgress?: (sent: number) => void): Promise<WalletPassResult> {
  let sent = 0;
  for (const id of ids) {
    await new Promise(resolve => setTimeout(resolve, 200));
    const r = rows.find(x => x.id === id);
    if (r?.code) { r.passSentAt = new Date().toISOString(); sent++; onProgress?.(sent); }
  }
  rows = [...rows];
  return { sent, failed: [] };
}

export const previewQuota = (): Quota =>
  hasMode("daily-limit")
    ? { used: Math.min(1800, 1797 + emailsSentInPreview), limit: 1800, remaining: Math.max(0, 3 - emailsSentInPreview), frees_at: new Date(Date.now() + 5 * 3600_000).toISOString() }
    : { used: 412 + emailsSentInPreview, limit: 1800, remaining: 1800 - 412 - emailsSentInPreview, frees_at: null };

// The "finish your application" reminder (ApplyReminderCard): made-up counts, nobody real.
const reminder = { due: 712, reminded: 0 };

export const previewReminderCounts = () => ({ ...reminder, open: true });

/** One request's worth (up to 40) of the pretend reminder; stops at the pretend daily limit. Sends nothing. */
export async function previewSendReminderBatch(): Promise<{ sent: number; stopped: "daily_limit" | null; stillDue: number; reminded: number; quota: Quota }> {
  await new Promise(resolve => setTimeout(resolve, 250));
  const sent = Math.min(40, reminder.due, previewQuota().remaining);
  reminder.due -= sent;
  reminder.reminded += sent;
  emailsSentInPreview += sent;
  const quota = previewQuota();
  return { sent, stopped: reminder.due > 0 && quota.remaining === 0 ? "daily_limit" : null, stillDue: reminder.due, reminded: reminder.reminded, quota };
}

export class PreviewOnlyError extends Error {
  constructor() {
    super("Preview only: nothing is released or emailed.");
    this.name = "PreviewOnlyError";
  }
}

/** Preview: record waivers for these sample applications (accepted ones without one). Returns how many were new. */
export function previewRecordWaivers(ids: string[], signedAt: string): { recorded: number; already: number; skipped: string[] } {
  let recorded = 0;
  let already = 0;
  const skipped: string[] = [];
  for (const id of ids) {
    const r = rows.find(x => x.id === id);
    if (!r || r.status !== "accepted") { skipped.push(id); continue; }
    if (r.waiverSignedAt) { already++; continue; }
    r.waiverSignedAt = signedAt;
    recorded++;
  }
  rows = [...rows];
  return { recorded, already, skipped };
}

type SampleChanges = {
  id: string; withdrawn_at: string | null; withdrawn_by: string | null; withdraw_reason: string | null;
  withdrawn_from_status: Status | null; edited_at: string | null; edited_by: string | null;
};

/** Who withdrew or edited the sample applications (withdrawals_and_edits). */
const changes = new Map<string, SampleChanges>([
  ["h9", { id: "h9", withdrawn_at: "2026-12-03T17:00:00-08:00", withdrawn_by: "preview@ds3.club", withdraw_reason: "Can't make it, told us by email",
    withdrawn_from_status: "accepted", edited_at: null, edited_by: null }],
]);

export const previewChanges = (): SampleChanges[] => [...changes.values()];

/** Preview: withdraw a sample application (it loses its code unless it checked in). */
export function previewWithdraw(id: string, reason: string) {
  const r = rows.find(x => x.id === id);
  if (!r || r.status === "withdrawn") return;
  const before = changes.get(id);
  changes.set(id, {
    id, withdrawn_at: new Date().toISOString(), withdrawn_by: "preview@ds3.club", withdraw_reason: reason.trim() || null,
    withdrawn_from_status: r.status, edited_at: before?.edited_at ?? null, edited_by: before?.edited_by ?? null,
  });
  Object.assign(r, { status: "withdrawn", code: r.checkedIn ? r.code : null });
  rows = [...rows];
}

/** Preview: put a withdrawn sample application back (an acceptance gets a new code). */
export function previewRestore(id: string) {
  const r = rows.find(x => x.id === id);
  const c = changes.get(id);
  if (!r || r.status !== "withdrawn") return;
  const status = c?.withdrawn_from_status ?? "submitted";
  Object.assign(r, { status, code: status === "accepted" ? r.code ?? `DH27-${r.applicant_type === "hacker" ? "H" : "M"}0${nextCode++}` : r.code });
  if (c) changes.set(id, { ...c, withdrawn_at: null, withdrawn_by: null, withdraw_reason: null, withdrawn_from_status: null });
  rows = [...rows];
}

/** Preview: an organizer's edit of a sample application. */
export function previewUpdate(id: string, edit: Partial<Application>) {
  const r = rows.find(x => x.id === id);
  if (!r) throw new Error("That application isn't in the preview.");
  Object.assign(r, edit);
  const c = changes.get(id);
  changes.set(id, {
    id, withdrawn_at: c?.withdrawn_at ?? null, withdrawn_by: c?.withdrawn_by ?? null, withdraw_reason: c?.withdraw_reason ?? null,
    withdrawn_from_status: c?.withdrawn_from_status ?? null, edited_at: new Date().toISOString(), edited_by: "preview@ds3.club",
  });
  rows = [...rows];
}

/** The sample hackers' event details, as the CSV export loads them. */
export const previewLogistics = (): Logistics[] => rows.filter(r => r.applicant_type === "hacker").map(r => previewApplication(r.id)!);
