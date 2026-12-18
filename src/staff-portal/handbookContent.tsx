import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useStaffPortal } from "./StaffPortalContext";
import {
  GENERAL_CONTACT_EMAIL, JUDGING_HOURS, MENTOR_BLOCK, SCHEDULE, hasJudgeAccess, hasMentorAccess,
  type HackerGuideSlug, type PortalRole,
} from "./config";

// The DataHacks 2027 handbook: the hacker pages (HACKER_GUIDE) and the mentor and judge
// handbook (staffHandbook). Only facts organizers have confirmed go here. Anything not
// decided yet (submission link and deadline, Discord, workshops, team mixer time, sponsor
// challenge details) is left out until it is. Times come from the run of show in config.ts.

export type HandbookSection = { id: string; title: string; content: ReactNode };

/** A link to another page of the reader's own portal (keeps a dev `?preview`). */
function PortalLink({ page, children }: { page: string; children: ReactNode }) {
  const { basePath } = useStaffPortal();
  const { search } = useLocation();
  return <Link to={{ pathname: `${basePath}/${page}`, search }}>{children}</Link>;
}

const EMAIL = <a href={`mailto:${GENERAL_CONTACT_EMAIL}`}>{GENERAL_CONTACT_EMAIL}</a>;
const [SATURDAY, SUNDAY] = SCHEDULE;
const CHECK_IN = SATURDAY.events.find(e => /^check-in/i.test(e.title));

const TRACKS = ["Entertainment", "Social Good", "Finance", "Defense & Cybersecurity", "Biotech & Life Sciences"];

// Shared by the hacker pages and the mentor and judge handbook.

const EVENT: HandbookSection = {
  id: "event",
  title: "DataHacks 2027",
  content: <>
    <p>DataHacks 2027 is on Saturday and Sunday, January 16–17, 2027, in the Price Center West Ballroom at UC San Diego.</p>
    <p>It's in person only. There's no virtual option.</p>
  </>,
};

const WAIVER = <p>You need a signed liability waiver to attend. Sign it on the <PortalLink page="waiver">Liability Waiver</PortalLink> page.</p>;
const QR_CODE = <p>We'll email you a QR code for check-in.</p>;

const QUESTIONS: HandbookSection = {
  id: "questions",
  title: "Questions",
  content: <p>Email us at {EMAIL}.</p>,
};

// The hacker portal's handbook pages (see HACKER_GUIDE_PAGES).

export type GuideSection = HandbookSection;
export type GuidePage = { title: string; intro: string; sections: GuideSection[] };

/**
 * The Travel page, for a hacker with a travel reimbursement amount (nobody else can open it):
 * their amount, the project requirement, and where the claim steps will appear (wording per Mohak, 2026-12-14).
 */
export const travelGuide = (amount: number): GuidePage => ({
  title: "Travel",
  intro: "Your travel reimbursement.",
  sections: [
    {
      id: "reimbursement",
      title: "Travel reimbursement",
      content: <>
        <p>Congrats! You're eligible for up to <strong>${amount}</strong> in travel reimbursement.</p>
        <p>To receive it, you need to submit a project at DataHacks.</p>
        <p>There's a separate procedure for claiming it. We'll post the details on this page soon, so keep an eye out. Please keep your travel receipts.</p>
      </>,
    },
  ],
});

/** The hacker pages with fixed content (Travel is travelGuide, above). */
export const HACKER_GUIDE: Record<Exclude<HackerGuideSlug, "travel">, GuidePage> = {
  overview: {
    title: "Overview",
    intro: "The basics: dates, venue, check-in, food and sleep.",
    sections: [
      EVENT,
      {
        id: "eligibility",
        title: "Who can attend",
        content: <p>Hackers must be 18 or older by January 16, 2027, and be college students (undergraduate or graduate) or recent graduates. High school students aren't eligible.</p>,
      },
      {
        id: "check-in",
        title: "Check-in",
        content: <>
          {CHECK_IN && <p>Check-in starts at {CHECK_IN.start} on {SATURDAY.date}.</p>}
          {QR_CODE}
          {WAIVER}
          <p>Bring a student ID and a government-issued ID. You need both to check in. Recent graduates can bring their student ID or other proof of their university.</p>
        </>,
      },
      {
        id: "food-and-sleep",
        title: "Food and sleep",
        content: <>
          <p>Meal times are in the <PortalLink page="schedule">run of show</PortalLink>. There are vegan options.</p>
          <p>There's a separate room for sleeping. Bring your own sleeping gear.</p>
        </>,
      },
      QUESTIONS,
    ],
  },
  tracks: {
    title: "Tracks & judging",
    intro: "Teams, tracks, mentors, judging and prizes.",
    sections: [
      {
        id: "teams",
        title: "Teams and projects",
        content: <>
          <p>Teams can have up to 4 people.</p>
          <p>You can build anything, hardware or software. Your project doesn't have to use data or machine learning.</p>
        </>,
      },
      {
        id: "tracks",
        title: "Tracks",
        content: <>
          <p>There are five tracks. Each team picks one:</p>
          <ul>{TRACKS.map(t => <li key={t}>{t}</li>)}</ul>
        </>,
      },
      {
        id: "challenges",
        title: "Sponsor challenges",
        content: <p>Your team can also enter any number of sponsor challenges.</p>,
      },
      {
        id: "mentors",
        title: "Mentors",
        content: <p>Mentors are available on {SATURDAY.date}, from {MENTOR_BLOCK.start} to {MENTOR_BLOCK.end}. On the day, the Mentors page shows who's mentoring.</p>,
      },
      {
        id: "judging",
        title: "Judging",
        content: <>
          <p>Judging is on {SUNDAY.date}. Times are in the <PortalLink page="schedule">run of show</PortalLink>.</p>
          <p>Projects are judged on innovation, technical depth, impact and presentation.</p>
        </>,
      },
      {
        id: "prizes",
        title: "Prizes",
        content: <p>1 prize per person on the winning team.</p>,
      },
      {
        id: "still-to-come",
        title: "Still to come",
        content: <p>Before the event, we'll email you how to submit your project, the submission deadline and the sponsor challenge details.</p>,
      },
    ],
  },
};

// The mentor and judge handbook: the shared basics plus each role's part. Hybrids get both.

const MENTORING: HandbookSection = {
  id: "mentoring",
  title: "Mentoring",
  content: <>
    <p>Mentoring is on {SATURDAY.date}, from {MENTOR_BLOCK.start} to {MENTOR_BLOCK.end}. Coffee is served the whole time, and lunch is at 1:00 PM.</p>
    <p>The <PortalLink page="schedule">run of show</PortalLink> says where to go.</p>
  </>,
};

const JUDGING: HandbookSection = {
  id: "judging",
  title: "Judging",
  content: <>
    <p>Judging is on {SUNDAY.date}, from {JUDGING_HOURS.start} to {JUDGING_HOURS.end}. It starts with a campus tour at {JUDGING_HOURS.start}, then judge onboarding at 1:00 PM, when we serve you food.</p>
    <p>Projects are judged on innovation, technical depth, impact and presentation.</p>
    <p>Each team picks one of five tracks: {TRACKS.slice(0, -1).join(", ")} or {TRACKS[TRACKS.length - 1]}. Teams can also enter sponsor challenges.</p>
    <p>Projects can be anything, hardware or software. They don't have to use data or machine learning.</p>
  </>,
};

const STAFF_CHECK_IN: HandbookSection = {
  id: "check-in",
  title: "Check-in",
  content: <>
    <p>Bring a government-issued ID.</p>
    {QR_CODE}
    {WAIVER}
  </>,
};

/** The handbook a mentor, judge or hybrid sees on their Handbook page. */
export const staffHandbook = (portal: PortalRole): HandbookSection[] => [
  EVENT,
  ...(hasMentorAccess(portal) ? [MENTORING] : []),
  ...(hasJudgeAccess(portal) ? [JUDGING] : []),
  STAFF_CHECK_IN,
  QUESTIONS,
];
