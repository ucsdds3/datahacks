// Portal content that isn't stored in Supabase (schedule, contacts, DocuSign setup).
// Swap the values here; no component needs to change.

import { formatPacificDay } from "@/lib/pacificTime";

export type DocuSignConfig = {
  /**
   * "powerform": the waiver page links to a PowerForm on UC San Diego's DocuSign
   * account, and organizers import who signed from DocuSign's CSV export (setup:
   * docs/docusign-powerform-setup.md). "embedded": DocuSign signing inside the page
   * through the docusign-waiver edge function (docs/docusign-waiver.md).
   */
  mode: "powerform" | "embedded";
  /** The PowerForm link ("Copy PowerForm URL" in DocuSign). Empty: the page says the waiver opens soon. */
  powerFormUrl: string;
  /**
   * False until the waiver's final wording is in the DocuSign template. While false
   * the Sign button says "Waiver opens soon" even though the link is set.
   */
  waiverPublished: boolean;
  /** The template's signer role, spelled exactly as in DocuSign: the link fills <Role>_UserName and <Role>_Email. */
  roleName: string;
  /** Data label of the template's read-only text field that carries the application id (what the CSV import matches on). */
  idFieldLabel: string;
  /** Embedded mode only: the app's integration key (public). */
  clientId: string;
  /** Embedded mode only. */
  environment: "demo" | "production";
};

export const DOCUSIGN: DocuSignConfig = {
  mode: "powerform",
  // PowerForm "DataHacks 2027 Liability Waiver" on UC San Diego's DocuSign (account 6371e373…, na1).
  powerFormUrl: "https://www.docusign.net/Member/PowerFormSigning.aspx?PowerFormId=bed6ac13-bb24-44ef-84b1-1ede0ce183c1&env=na1&acct=6371e373-11ff-4359-aa24-bf2ccbddc944&v=2",
  // Open for signing. The template holds UC San Diego's official waiver (swapped in on 2026-11-05).
  waiverPublished: true,
  roleName: "Participant",
  idFieldLabel: "datahacks_id",
  clientId: "24c6a289-a194-46f9-a5f3-3a13fd5aa71a",
  environment: "demo",
};

/**
 * Document the simulated DocuSign shows in `npm run dev` with `?preview`. Drop a PDF at
 * public/dev/waiver-test.pdf to try it; public/dev/ is git-ignored, so it stays on your machine.
 */
export const PREVIEW_WAIVER_PDF = "/dev/waiver-test.pdf";

/** "withdrawn": an organizer withdrew the application (it isn't decided or emailed). */
export type ApplicationStatus = "pending" | "accepted" | "waitlisted" | "rejected" | "withdrawn";
/** Which portal someone gets: their application's applicant_type. Hybrids get everything mentors and judges get. */
export type PortalRole = "hacker" | "mentor" | "judge" | "hybrid";

export const HANDBOOK_TITLE: Record<PortalRole, string> = {
  hacker: "Hacker Handbook",
  mentor: "Mentor Handbook",
  judge: "Judge Handbook",
  hybrid: "Mentor & Judge Handbook",
};

/**
 * Hackers get the handbook as separate pages, in this order, at /portal/hacker/<slug>.
 * "schedule" is the run of show. Content is in handbookContent.tsx.
 */
export const HACKER_GUIDE_PAGES = [
  { slug: "overview", label: "Overview" },
  { slug: "travel", label: "Travel" },
  { slug: "schedule", label: "Run of show" },
  { slug: "tracks", label: "Tracks & judging" },
] as const;
export type HackerGuideSlug = Exclude<(typeof HACKER_GUIDE_PAGES)[number]["slug"], "schedule">;
/** The hacker pages drawn from handbookContent (everything but the run of show). */
export const HACKER_GUIDE_SLUGS = HACKER_GUIDE_PAGES.map(p => p.slug).filter((s): s is HackerGuideSlug => s !== "schedule");

/**
 * What an accepted hacker's portal has besides Status and the Liability Waiver
 * (Mohak, 2026-12-14). Each is one switch: true brings the page back, in the
 * sidebar and at its address.
 *   overview, tracks, mentors   hidden for now: no sidebar item, and their addresses go to Status.
 *   runOfShow                   false shows "Run of show" in the sidebar greyed out and not
 *                               clickable, with no page behind it; true makes it a page again.
 * Travel isn't a switch: it shows only to a hacker with a travel reimbursement amount.
 * Mentors' and judges' portals don't read this.
 */
export const HACKER_PORTAL_PAGES: { overview: boolean; tracks: boolean; mentors: boolean; runOfShow: boolean } = {
  overview: false,
  tracks: false,
  mentors: false,
  runOfShow: false,
};

/** The accepted hacker's Team page (teammates, and the team's sensor kit). false hides it; its address then goes to Status. */
export const HACKER_TEAM_PAGE = true;

/**
 * Mentors' and judges' Run of show page. Taken down (Mohak, 2026-12-17) until he has reviewed
 * it: it's posted closer to the event. false: no sidebar item, no Run of show link, and the
 * address goes to Status. true puts it back. The times the handbooks quote still live in
 * SCHEDULE below.
 */
export const STAFF_RUN_OF_SHOW = false;

/** The hacker handbook pages that are open, in order: what "previous / next" moves through. */
export const openHackerGuidePages = (hasTravel: boolean) => HACKER_GUIDE_PAGES.filter(p =>
  p.slug === "travel" ? hasTravel : p.slug === "schedule" ? HACKER_PORTAL_PAGES.runOfShow : HACKER_PORTAL_PAGES[p.slug]);

export const hasMentorAccess =(portal: PortalRole) => portal === "mentor" || portal === "hybrid";
export const hasJudgeAccess = (portal: PortalRole) => portal === "judge" || portal === "hybrid";

/** Shown only in `npm run dev` with `?preview` in the URL; real visitors see their Supabase application. */
export const MOCK_APPLICATION: { firstName: string; lastName: string; status: ApplicationStatus } = {
  firstName: "Jane",
  lastName: "Doe",
  status: "accepted",
};

export type ScheduleEvent = {
  start: string;
  end?: string;
  title: string;
  description?: string;
  /** Room or venue name shown with a pin; left out while TBA. */
  location?: string;
  /** Optional link (e.g. Google Maps or a campus map) opened from the location. */
  locationUrl?: string;
  /** Who it's for; untagged events show on every portal. Tagged ones show on that role's portal and the hybrid one. */
  audience?: "mentor" | "judge";
  /** Shows a red "Required" tag. */
  required?: boolean;
};

export type ScheduleDay = { label: string; date: string; events: ScheduleEvent[] };

/** Main venue, shown under the "Run of show" heading. */
export const SCHEDULE_VENUE = "Price Center Ballrooms";

const WEST = "Price Center West Ballroom";
const EAST = "Price Center East Ballroom";

// From the "Run of Show" tab of "Final Sheet DataHacks 2027" (checked 2026-11-17): the
// public rows plus the mentor and judge rows. Organizer-only rows (venue check, ballroom
// divider, room check-out) are left out. Mentor and judge hours are Mohak's (2026-12-16/17):
// mentors Saturday 12–4 PM with coffee the whole time and lunch at 1; judges Sunday 12–4 PM
// (the acceptance email had said 12–5), a campus tour 12–1, then onboarding at 1 with food.
// The sheet doesn't give a hacking or submission deadline yet.
export const SCHEDULE: ScheduleDay[] = [
  {
    label: "Day 1",
    date: "Saturday, January 16",
    events: [
      { start: "8:00 AM", title: "Check-in & breakfast", description: "Check in and grab a bagel.", location: WEST },
      { start: "9:30 AM", title: "Keynote", location: WEST },
      { start: "10:00 AM", title: "Opening Ceremony", description: "Welcome, sponsor appreciation, logistics and Major League Hacking.", location: WEST },
      { start: "10:30 AM", title: "Hacking begins", description: `Snacks and drinks are in the ${EAST} all day.`, location: `${WEST} A|B` },
      { start: "12:00 PM", end: "4:00 PM", title: "Mentor office hours", description: "Coffee is served the whole time, and lunch is at 1:00 PM.", location: "Art of Espresso", audience: "mentor", required: true },
      { start: "1:00 PM", title: "Lunch", location: EAST },
      { start: "6:00 PM", title: "Dinner", location: EAST },
    ],
  },
  {
    label: "Day 2",
    date: "Sunday, January 17",
    events: [
      { start: "12:00 AM", title: "Sleep section opens", description: "Ballroom A becomes a quiet sleep area overnight; hacking continues in Ballroom B.", location: `${WEST} A` },
      { start: "8:00 AM", title: "Breakfast", location: EAST },
      { start: "12:00 PM", end: "1:00 PM", title: "Judges arrive: campus tour", audience: "judge", required: true },
      { start: "1:00 PM", title: "Lunch", location: EAST },
      { start: "1:00 PM", title: "Judging set-up", location: WEST },
      { start: "1:00 PM", title: "Judge onboarding", description: "Food is served.", location: "Muir College Room", audience: "judge", required: true },
      { start: "2:00 PM", title: "Track judging", location: WEST },
      { start: "2:00 PM", title: "Challenge judging", location: "Muir College Room" },
      { start: "3:00 PM", title: "Track & challenge judging", location: WEST },
      { start: "4:00 PM", title: "Closing keynote", location: WEST },
      { start: "4:30 PM", title: "Prizes & Closing Ceremony", description: "Winners announced, MLH closing and closing logistics.", location: WEST },
      { start: "6:00 PM", title: "Event ends", description: "Clean-up starts." },
    ],
  },
];

/** The mentor office-hours block in the run of show: the one time mentors have to be there. */
export const MENTOR_BLOCK = SCHEDULE[0].events.find(e => e.audience === "mentor" && e.required)!;

/**
 * What mentors tick on the application, from the run of show above so the two can't
 * disagree. The MCP server (supabase/functions/mcp) repeats the hours in its own
 * words; src/portal/mcpApplication.test.ts checks they match.
 */
export const MENTOR_HOURS = `${MENTOR_BLOCK.start.replace(" PM", "")}–${MENTOR_BLOCK.end}`;
export const MENTOR_ONSITE_ACKNOWLEDGEMENT =
  `I understand that mentors must be onsite from ${MENTOR_HOURS} on ${SCHEDULE[0].date}th, checking in at ${MENTOR_BLOCK.start}.`;

export const GENERAL_CONTACT_EMAIL = "info@ds3.club";

/**
 * MLH Member Event switch (docs/mlh.md). Flip to `true` the day MLH approves
 * DataHacks as a Member Event, and in Supabase run
 * `update events set mlh_required = true where code = 'DH27';`
 * Either one on shows MLH's three checkboxes on the hacker application, the
 * "agree to MLH's terms" card on hackers' portals, and the MLH columns and
 * export in the organizer console. The database setting is what enforces it.
 */
export const MLH_ENABLED = false;

/**
 * Only while the MLH application is pending and the checkboxes are already on:
 * shows MLH's "We have applied to be a Major League Hacking (MLH) Member
 * Event…" note above them. Leave false once approved.
 */
export const MLH_APPLICATION_PENDING = false;

/** How long application data is kept, as the privacy notice above Submit says it. */
export const DATA_RETENTION = "until one year after the event, then we delete it";

/**
 * Application timeline (updated 2026-11-09: priority Monday, November 30; regular
 * Monday, December 21; both 11:59 PM Pacific). Applications submitted by the
 * priority deadline are in the priority batch.
 */
export const TIMELINE = {
  priorityDeadline: new Date("2026-11-30T23:59:59-08:00"),
  regularDeadline: new Date("2026-12-21T23:59:59-08:00"),
  priorityDecisions: "mid-December",
  regularDecisions: "the end of December",
  /** When each role is needed: mentors only on Saturday, judges only on Sunday. */
  eventDates: {
    hacker: "Saturday–Sunday, January 16–17, 2027",
    mentor: `Saturday, January 16, 2027 · mentoring ${MENTOR_HOURS}`,
    judge: "Sunday, January 17, 2027",
    hybrid: "Saturday–Sunday, January 16–17, 2027 (mentoring Saturday, judging Sunday)",
  } satisfies Record<PortalRole, string>,
  /** Doors open on day 1: the date the MLH export works out each hacker's age on. */
  eventStart: new Date("2027-01-16T08:00:00-08:00"),
  /**
   * Meant to be when the hacker Mentors tab appears (the morning of the event). Not
   * applied while organizers test the tab; re-enable it in StaffPortalLayout's navItems.
   */
  mentorsTabOpens: new Date("2027-01-16T08:00:00-08:00"),
  /**
   * Accepted hackers are asked to say whether they're coming by then: Wednesday,
   * January 6, 11:59 PM Pacific (Mohak, 2026-12-31; it was December 23, December 20
   * and January 3 before that). Until then they can change their answer either way
   * (attendance_change_deadline() in the database is the same moment). It is the
   * fallback for anyone without their own applications.rsvp_deadline: the portal, the
   * console and the default acceptance email state it (all from here), and first answers
   * are still taken after it. Keep it at or after the last batch's deadline, or hackers
   * accepted later without one of their own are told a date that has already passed.
   */
  rsvpDeadline: new Date("2027-01-06T23:59:59-08:00"),
};

/**
 * "Wednesday, January 6": the RSVP deadline as the portal and the console show it.
 * An organizer can give one hacker a later one (applications.rsvp_deadline, set in the
 * console's review drawer); the portal then shows theirs instead.
 */
export const RSVP_DEADLINE_DAY = formatPacificDay(TIMELINE.rsvpDeadline);

/**
 * DataHacks 2027 applicant goal: submitted hacker applications (drafts don't
 * count). The organizer console's Stats page measures progress against it.
 * Not the homepage's "450+ hackers", which is how many come to the event.
 */
export const HACKER_GOAL = 1500;

/**
 * Travel reimbursement: the three amounts organizers pick from for an accepted
 * hacker, and how many accepted hackers the budget covers at each. The
 * organizer console's Hackers table counts against these caps. Changing an
 * amount here also needs the suggestion rule in the database to change
 * (supabase/migrations/*_travel_reimbursement.sql). The plan is 19 + 10 + 7 = 36.
 */
export const TRAVEL_REIMBURSEMENT_TIERS = [
  { amount: 50, cap: 19 },
  { amount: 100, cap: 10 },
  { amount: 150, cap: 7 },
] as const;

/** The most an organizer can type as a custom amount, in dollars (the database refuses more). */
export const TRAVEL_REIMBURSEMENT_MAX = 1000;

/**
 * A hacker application's batch, by when it was submitted: priority (by the priority deadline),
 * regular (by the regular deadline) or late (after it: reviewed case by case, since DH27 kept
 * taking applications after December 21; migration *_late_applications.sql).
 */
export const applicationBatch = (submittedAt: string | null): "priority" | "regular" | "late" => {
  if (!submittedAt) return "regular";
  const at = new Date(submittedAt);
  if (at <= TIMELINE.priorityDeadline) return "priority";
  return at <= TIMELINE.regularDeadline ? "regular" : "late";
};

/** "Priority", "Regular" or "Late": a batch as the console's tables show it. */
export const BATCH_LABEL = { priority: "Priority", regular: "Regular", late: "Late" } as const;
