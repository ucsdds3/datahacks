// The application forms' questions and checks, for the MCP server. The same
// answers the portal's forms accept (src/staff-portal/HackerApplication.tsx and
// StaffApplication.tsx), cleaned the same way and turned into the row those
// forms insert. The database enforces the same rules again
// (supabase/migrations/*_application_checks.sql); these let the assistant fix
// everything with the applicant before it gets that far.
//
// An edge function can't import the portal's files, so the rules below are
// copies of src/lib/applicantInput.ts and the option lists copies of
// src/staff-portal/formOptions.ts. No imports except ./countries.ts, so vitest
// loads this file too: src/portal/mcpApplication.test.ts fails when a copy
// drifts from the original (or from the database's constraints).

import { COUNTRIES } from "./countries.ts";

export { COUNTRIES };

/** The event applications go to. Must match EVENT_CODE in src/portal/event.ts. */
export const EVENT_CODE = "DH27";

/** Doors open on day 1: hackers must be 18 by this day (Pacific). Must match TIMELINE.eventStart in src/staff-portal/config.ts. */
export const EVENT_START = new Date("2027-01-16T08:00:00-08:00");

// ---------------------------------------------------------------------------
// MLH Member Event checkboxes (docs/mlh.md). Copies of MLH_ENABLED in
// src/staff-portal/config.ts and of MLH_TEXT / MLH_LINKS in src/staff-portal/mlh.tsx:
// MLH's own words, from the MLH 2027 Member Event Guidelines
// (https://github.com/MLH/mlh-policies/blob/main/member-event-guidelines.md).
// The hacker tool asks for them while this is true or the event's
// events.mlh_required is on; the database enforces the latter.

export const MLH_ENABLED = false;

export const MLH_TEXT = {
  codeOfConduct: "I have read and agree to the MLH Code of Conduct.",
  dataSharing:
    "I authorize you to share my application/registration information with Major League Hacking for event administration, ranking, and MLH/DEV administration (including the creation of linked accounts on MLH and DEV (dev.to)) in line with the MLH Privacy Policy. I further agree to the terms of both the MLH Contest Terms and Conditions and the MLH Privacy Policy.",
  emails: "I authorize MLH and DEV to send me occasional emails about relevant events, career opportunities, and community announcements.",
  pending:
    "We have applied to be a Major League Hacking (MLH) Member Event. The following checkboxes are only applicable if our application is accepted. Your information will not be shared if we do not become an MLH Member Event.",
} as const;

export const MLH_LINKS = {
  codeOfConduct: "https://github.com/MLH/mlh-policies/blob/main/code-of-conduct.md",
  contestTerms: "https://github.com/MLH/mlh-policies/blob/main/contest-terms.md",
  privacyPolicy: "https://github.com/MLH/mlh-policies/blob/main/privacy-policy.md",
  dev: "https://dev.to/",
} as const;

// ---------------------------------------------------------------------------
// Copied from src/lib/applicantInput.ts (see docs/untrusted-input.md).
/* eslint-disable no-control-regex -- matching control characters is the point */

/** Longest answer each kind of field accepts in the forms; each is below the database's cap. */
export const MAX_LENGTH = {
  name: 80, // first_name, last_name [100]
  short: 150, // city, school, major, minor, organization, role, travel region, suggested food/activity [200]
  link: 400, // every *_url [500]
  essay: 3000, // essays, travel note [4000]
  bio: 1500, // mentor blurb [4000]
  brief: 500, // funniest joke, lifetime goal [1000]
} as const;

/** Mirrors application_email_check: one plain address, nothing that could add recipients or headers. */
const EMAIL = /^[A-Za-z0-9._+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
export const isValidEmail = (value: string) => value.length <= 254 && EMAIL.test(value);

/** Mirrors the database's link rule: https only, a plain host, no whitespace, quotes, <>, \ or control characters. */
// deno-lint-ignore no-control-regex
const HTTPS_LINK = /^https:\/\/[a-z0-9.-]+(:[0-9]+)?([/?#][^\s"<>\\\x00-\x1f\x7f]*)?$/i;
export const isHttpsLink = (value: string) => value.length <= 500 && HTTPS_LINK.test(value);

// deno-lint-ignore no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/g;
// deno-lint-ignore no-control-regex
const CONTROL_EXCEPT_LINE_BREAKS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** A one-line answer as saved: pasted tabs or line breaks become spaces, ends trimmed. */
export const cleanLine = (value: string) => value.replace(CONTROL, " ").trim();

/** A long answer as saved: keeps line breaks and tabs, drops other control characters, ends trimmed. */
export const cleanText = (value: string) => value.replace(CONTROL_EXCEPT_LINE_BREAKS, "").trim();
/* eslint-enable no-control-regex */

const pad = (n: number) => String(n).padStart(2, "0");

/** Days in a month (1-12) of a year. */
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * 1900-01-01 to 18 years before the event's first day in Pacific time (hackers must be 18 by then),
 * as the database checks. Someone born Feb 29 turns 18 on Feb 28, as Postgres counts.
 */
export function birthdateBounds(eventStart = EVENT_START) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "numeric", day: "numeric" })
    .formatToParts(eventStart);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === type)?.value);
  const [year, month, day] = [part("year"), part("month"), part("day")];
  // On the last day of a month, everyone born by that month's last day 18 years earlier is 18.
  const maxDay = day === daysIn(year, month) ? daysIn(year - 18, month) : day;
  return { min: "1900-01-01", max: `${year - 18}-${pad(month)}-${pad(maxDay)}` };
}

/** The event's first day as people read it: "January 16, 2027". */
export const EVENT_DAY = EVENT_START.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });

/** What the form says about a later birthdate; the database says the same. */
export const UNDER_18_MESSAGE = `You need to be 18 or older by ${EVENT_DAY}.`;

// ---------------------------------------------------------------------------
// Copied from src/staff-portal/formOptions.ts. The database accepts only these
// exact values (application_*_check).

export const GENDERS = ["Woman", "Man", "Non-binary", "Prefer to self-describe", "Prefer not to say"] as const;

export const RACES = [
  "American Indian or Alaska Native",
  "Asian",
  "Black or African American",
  "Hispanic or Latino",
  "Middle Eastern or North African",
  "Native Hawaiian or Other Pacific Islander",
  "White",
  "Other",
  "Prefer not to say",
] as const;

export const LEVELS_OF_STUDY = [
  "Undergraduate (2-year: community college, associate's)",
  "Undergraduate (3+ year: bachelor's)",
  "Graduate (master's, doctoral)",
  "Post-doctorate",
  "Code school or bootcamp",
  "Other vocational or trade program",
  "Not currently a student",
  "Other",
] as const;

export const graduationYears = (now = new Date()) => {
  const year = now.getFullYear();
  return [...Array.from({ length: 8 }, (_, i) => String(year + i)), "Already graduated", "Not applicable"];
};

export const HACKATHON_EXPERIENCE = ["This will be my first", "1–2 hackathons", "3–5 hackathons", "6 or more"] as const;

export const HEARD_ABOUT = [
  "DS3 club or event",
  "Email newsletter",
  "Friend or word of mouth",
  "Instagram",
  "LinkedIn",
  "Major League Hacking (MLH)",
  "Past DataHacks",
  "Professor or class",
  "Tabling on campus",
  "Other",
] as const;

export const TRAVEL_METHODS = ["Car", "Bus", "Train", "Plane", "Other"] as const;

export const TRAVEL_DISTANCES = ["Under 50 miles", "50–200 miles", "200–500 miles", "Over 500 miles", "From outside the US"] as const;

// "Event details": shirt sizes are saved as shown; the other two save the code for the answer.
export const SHIRT_SIZES = ["XXS", "XS", "S", "M", "L", "XL", "XXL"] as const;

export const OVERNIGHT_STAY: Record<string, string> = { Yes: "yes", No: "no", Maybe: "maybe" };

export const TEAM_MATCHING: Record<string, string> = {
  "Yes, I'm looking for a team": "looking_for_team",
  "Yes, my team is looking for more members": "team_needs_members",
  "No, my team is set": "have_full_team",
};

// The mentor/judge form's choices (StaffApplication.tsx), which the baseline's
// applications_*_check constraints restrict.
export const STAFF_TYPES = ["mentor", "judge", "hybrid"] as const;

export const UCSD_AFFILIATIONS = ["student", "alumni", "faculty", "none"] as const;

export const JUDGING_TRACKS = [
  "social_good",
  "biotech_life_sciences",
  "defense_cybersecurity",
  "finance",
  "entertainment",
  "sponsor_challenge",
] as const;

/** The mentor/judge form's own "How did you hear about DataHacks?" list (STAFF_HEARD_ABOUT in formOptions.ts). */
export const STAFF_HEARD_ABOUT = [
  "MLH email",
  "DataHacks Direct Reach-Out",
  "UCSD's The Basement",
  "DataHacks Industry Sponsor",
  "Association with UCSD",
  "IEEE Member",
  "Word of Mouth",
  "AI/Online Search",
  "AITEX",
  "Other",
] as const;


// ---------------------------------------------------------------------------

/**
 * Like the portal's phone field (storedPhone): a US or Canadian number as (858) 370-2478,
 * dropping a leading country code 1; one written with "+" and another country code as
 * "+" and its 8-15 digits, no spaces ("+44 20 7946 0958" -> "+442079460958"). Null otherwise,
 * including a 10-digit number whose area code starts with 0 or 1 (likely from abroad, missing its "+").
 */
export function toPhone(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  if (/^\s*\+/.test(value) && !digits.startsWith("1")) {
    return /^\+[\d\s().\-/]+$/.test(value.trim()) && digits.length >= 8 && digits.length <= 15 && !digits.startsWith("0") ? `+${digits}` : null;
  }
  const d = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return /^[2-9]\d{9}$/.test(d) ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : null;
}

/** A real calendar date written YYYY-MM-DD. */
const isDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

/** How an answer compares with the options: dashes between numbers read as an en dash, case and spacing ignored. */
const comparable = (value: string) =>
  value
    .replace(/(\d)\s*[-\u2010-\u2015\u2212]\s*(\d)/g, "$1\u2013$2")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * The option an answer means, written exactly as the option list (and the
 * database) has it. Assistants type "1-2 hackathons" or "50 - 200 miles" with a
 * hyphen where the option has an en dash ("1–2 hackathons"), or change the
 * case; this maps those to the one option they match. Undefined when the answer
 * matches no option, or more than one.
 */
export function matchOption<T extends string>(options: readonly T[], value: unknown): T | undefined {
  if (typeof value !== "string") return undefined;
  if ((options as readonly string[]).includes(value)) return value as T;
  const wanted = comparable(value);
  const matches = options.filter(option => comparable(option) === wanted);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Each answer of a pick-all-that-apply question as its option, without repeats; undefined if any matches no option. */
const matchOptions = <T extends string>(options: readonly T[], values: readonly unknown[] | undefined) => {
  const matched = (values ?? []).map(v => matchOption(options, v));
  return matched.every((m): m is T => m !== undefined) ? [...new Set(matched)] : undefined;
};

/** A link as the forms save it: trimmed, and https:// within the form's length. */
const link = (value: string | undefined) => {
  const v = (value ?? "").trim();
  return { value: v, ok: v.length <= MAX_LENGTH.link && isHttpsLink(v) };
};

export type HackerAnswers = {
  first_name: string;
  last_name: string;
  phone: string;
  gender: string;
  race_ethnicity: string[];
  birthdate: string;
  country_of_residence: string;
  city_of_residence: string;
  level_of_study: string;
  school: string;
  major: string;
  minor?: string;
  graduation_year: string;
  hackathon_experience: string;
  attended_before: boolean;
  linkedin_url: string;
  github_url: string;
  devpost_url?: string;
  resume_url: string;
  essay_proudest_project: string;
  essay_unique_thing: string;
  essay_goal: string;
  funniest_joke?: string;
  lifetime_goal?: string;
  suggested_food: string;
  suggested_activity: string;
  heard_about: string[];
  emergency_contact_name: string;
  emergency_contact_phone: string;
  emergency_contact_relation: string;
  dietary_restrictions?: string;
  shirt_size: string;
  /** A key of OVERNIGHT_STAY. */
  overnight_stay: string;
  /** A key of TEAM_MATCHING. */
  team_matching: string;
  wants_travel_stipend: boolean;
  travel_region?: string;
  travel_method?: string;
  travel_distance?: string;
  travel_stipend_reason?: string;
  agreed_to_terms: boolean;
  /** MLH's checkboxes: only asked for, checked and saved while MLH is on. */
  mlh_code_of_conduct?: boolean;
  mlh_data_sharing?: boolean;
  mlh_emails_opt_in?: boolean;
};

export type StaffAnswers = {
  first_name: string;
  last_name: string;
  phone: string;
  organization: string;
  role_title: string;
  linkedin_url: string;
  ucsd_affiliation: string;
  applicant_type: string;
  judging_track?: string;
  bio?: string;
  heard_about: string[];
  acknowledged_in_person_judging?: boolean;
  acknowledged_onsite_mentoring?: boolean;
  acknowledged_in_person: boolean;
};

export type Checked = { row: Record<string, unknown> } | { problems: string[] };

/** Cleans each text answer the way the form saves it, and notes any that are missing or too long. */
function texts<K extends string>(
  answers: object,
  fields: Record<K, { clean: (v: string) => string; max: number; required: boolean }>,
  problems: string[],
) {
  const out = {} as Record<K, string>;
  for (const key of Object.keys(fields) as K[]) {
    const { clean, max, required } = fields[key];
    const given = (answers as Record<string, unknown>)[key];
    const value = clean(typeof given === "string" ? given : "");
    if (required && !value) problems.push(`${key} is required.`);
    else if (value.length > max) problems.push(`${key} is too long: at most ${max} characters (it has ${value.length}).`);
    out[key] = value;
  }
  return out;
}

const line = (max: number, required = true) => ({ clean: cleanLine, max, required });
const prose = (max: number, required = true) => ({ clean: cleanText, max, required });

/** The hacker form's checks. Every problem at once, so the assistant can ask about them together. `mlh`: MLH's checkboxes are on. */
export function checkHacker(a: HackerAnswers, now = new Date(), mlh = false): Checked {
  const problems: string[] = [];
  const travel = a.wants_travel_stipend === true;
  const t = texts(a, {
    first_name: line(MAX_LENGTH.name),
    last_name: line(MAX_LENGTH.name),
    city_of_residence: line(MAX_LENGTH.short),
    school: line(MAX_LENGTH.short),
    major: line(MAX_LENGTH.short),
    minor: line(MAX_LENGTH.short, false),
    essay_proudest_project: prose(MAX_LENGTH.essay),
    essay_unique_thing: prose(MAX_LENGTH.essay),
    essay_goal: prose(MAX_LENGTH.essay),
    funniest_joke: prose(MAX_LENGTH.brief, false),
    lifetime_goal: prose(MAX_LENGTH.brief, false),
    suggested_food: line(MAX_LENGTH.short),
    suggested_activity: line(MAX_LENGTH.short),
    emergency_contact_name: line(MAX_LENGTH.short),
    emergency_contact_relation: line(MAX_LENGTH.name),
    dietary_restrictions: prose(MAX_LENGTH.brief, false),
    travel_region: line(MAX_LENGTH.short, travel),
    travel_stipend_reason: prose(MAX_LENGTH.essay, false),
  }, problems);

  const phone = toPhone(a.phone ?? "");
  if (!phone) problems.push("phone must be a 10-digit US/Canadian number, or + and the country code for a number abroad.");
  const gender = matchOption(GENDERS, a.gender);
  if (!gender) problems.push(`gender must be one of: ${GENDERS.join(", ")}.`);
  const races = matchOptions(RACES, a.race_ethnicity) ?? [];
  if (races.length === 0) {
    problems.push(`race_ethnicity needs at least one of, and only: ${RACES.join(", ")}.`);
  }
  const { min, max } = birthdateBounds();
  if (!isDate(a.birthdate ?? "")) problems.push("birthdate must be a real date written YYYY-MM-DD.");
  else if (a.birthdate < min || a.birthdate > max) problems.push(`birthdate: ${UNDER_18_MESSAGE} That means born on or before ${max}.`);
  const country = matchOption(COUNTRIES, cleanLine(a.country_of_residence ?? ""));
  if (!country) {
    problems.push("country_of_residence must be the country's English name as the form lists it, e.g. United States, United Kingdom, South Korea, Türkiye.");
  }
  const levelOfStudy = matchOption(LEVELS_OF_STUDY, a.level_of_study);
  if (!levelOfStudy) problems.push(`level_of_study must be one of: ${LEVELS_OF_STUDY.join(", ")}.`);
  const graduationYear = matchOption(graduationYears(now), a.graduation_year);
  if (!graduationYear) problems.push(`graduation_year must be one of: ${graduationYears(now).join(", ")}.`);
  const hackathonExperience = matchOption(HACKATHON_EXPERIENCE, a.hackathon_experience);
  if (!hackathonExperience) {
    problems.push(`hackathon_experience must be one of: ${HACKATHON_EXPERIENCE.join(", ")}.`);
  }
  const linkedin = link(a.linkedin_url);
  const github = link(a.github_url);
  const devpost = link(a.devpost_url);
  const resume = link(a.resume_url);
  if (!linkedin.ok) problems.push("linkedin_url must be a link to their LinkedIn profile starting with https://.");
  if (!github.ok) problems.push("github_url must be a link to their GitHub profile starting with https://.");
  if (devpost.value && !devpost.ok) problems.push("devpost_url is optional, but when given it must start with https://.");
  if (!resume.ok) problems.push("resume_url must be a link to their resume that organizers can open, starting with https://.");
  const heard = matchOptions(HEARD_ABOUT, a.heard_about) ?? [];
  if (heard.length === 0) {
    problems.push(`heard_about needs at least one of, and only: ${HEARD_ABOUT.join(", ")}.`);
  }
  const contactPhone = toPhone(a.emergency_contact_phone ?? "");
  if (!contactPhone) problems.push("emergency_contact_phone must be a 10-digit US/Canadian number, or + and the country code for a number abroad.");
  const shirtSize = matchOption(SHIRT_SIZES, a.shirt_size);
  if (!shirtSize) problems.push(`shirt_size must be one of: ${SHIRT_SIZES.join(", ")}.`);
  const overnight = matchOption(Object.keys(OVERNIGHT_STAY), a.overnight_stay);
  if (!overnight) problems.push(`overnight_stay must be one of: ${Object.keys(OVERNIGHT_STAY).join(", ")}.`);
  const team = matchOption(Object.keys(TEAM_MATCHING), a.team_matching);
  if (!team) problems.push(`team_matching must be one of: ${Object.keys(TEAM_MATCHING).join("; ")}.`);
  const travelMethod = matchOption(TRAVEL_METHODS, a.travel_method);
  const travelDistance = matchOption(TRAVEL_DISTANCES, a.travel_distance);
  if (travel) {
    if (!travelMethod) problems.push(`travel_method must be one of: ${TRAVEL_METHODS.join(", ")}.`);
    if (!travelDistance) problems.push(`travel_distance must be one of: ${TRAVEL_DISTANCES.join(", ")}.`);
  }
  if (a.agreed_to_terms !== true) problems.push("agreed_to_terms: they must agree that the info is correct and to follow the code of conduct.");
  if (mlh && a.mlh_code_of_conduct !== true) {
    problems.push(`mlh_code_of_conduct: MLH requires it. Show them "${MLH_TEXT.codeOfConduct}" with the link ${MLH_LINKS.codeOfConduct}; true only if they agree.`);
  }
  if (mlh && a.mlh_data_sharing !== true) {
    problems.push(`mlh_data_sharing: MLH requires it. Show them "${MLH_TEXT.dataSharing}" with the links ${MLH_LINKS.contestTerms} and ${MLH_LINKS.privacyPolicy}; true only if they agree.`);
  }
  if (problems.length) return { problems };

  return {
    row: {
      applicant_type: "hacker",
      first_name: t.first_name,
      last_name: t.last_name,
      phone,
      gender,
      race_ethnicity: races.join("; "),
      birthdate: a.birthdate,
      country_of_residence: country,
      city_of_residence: t.city_of_residence,
      level_of_study: levelOfStudy,
      school: t.school,
      major: t.major,
      minor: t.minor || null,
      graduation_year: graduationYear,
      hackathon_experience: hackathonExperience,
      attended_before: a.attended_before === true,
      linkedin_url: linkedin.value,
      github_url: github.value,
      devpost_url: devpost.value || null,
      resume_url: resume.value,
      essay_proudest_project: t.essay_proudest_project,
      essay_unique_thing: t.essay_unique_thing,
      essay_goal: t.essay_goal,
      funniest_joke: t.funniest_joke,
      lifetime_goal: t.lifetime_goal,
      suggested_food: t.suggested_food,
      suggested_activity: t.suggested_activity,
      heard_about: heard,
      emergency_contact_name: t.emergency_contact_name,
      emergency_contact_phone: contactPhone,
      emergency_contact_relation: t.emergency_contact_relation,
      dietary_restrictions: t.dietary_restrictions || null,
      shirt_size: shirtSize,
      overnight_stay: OVERNIGHT_STAY[overnight!],
      team_matching: TEAM_MATCHING[team!],
      logistics_source: "applicant",
      wants_travel_stipend: travel,
      travel_region: travel ? t.travel_region : null,
      travel_method: travel ? travelMethod : null,
      travel_distance: travel ? travelDistance : null,
      travel_stipend_reason: travel ? t.travel_stipend_reason || null : null,
      agreed_to_terms: true,
      ...(mlh ? { mlh_code_of_conduct: true, mlh_data_sharing: true, mlh_emails_opt_in: a.mlh_emails_opt_in === true } : {}),
    },
  };
}

/** The mentor/judge form's checks. */
export function checkStaff(a: StaffAnswers): Checked {
  const problems: string[] = [];
  const applicantType = matchOption(STAFF_TYPES, a.applicant_type);
  const judging = applicantType === "judge" || applicantType === "hybrid";
  const mentoring = applicantType === "mentor" || applicantType === "hybrid";
  const t = texts(a, {
    first_name: line(MAX_LENGTH.name),
    last_name: line(MAX_LENGTH.name),
    organization: line(MAX_LENGTH.short),
    role_title: line(MAX_LENGTH.short),
    bio: prose(MAX_LENGTH.bio, false),
  }, problems);
  const phone = toPhone(a.phone ?? "");
  if (!phone) problems.push("phone must be a 10-digit US/Canadian number, or + and the country code for a number abroad.");
  const linkedin = link(a.linkedin_url);
  if (!linkedin.ok) problems.push("linkedin_url must be a link to their LinkedIn profile starting with https://.");
  const ucsdAffiliation = matchOption(UCSD_AFFILIATIONS, a.ucsd_affiliation);
  if (!ucsdAffiliation) problems.push(`ucsd_affiliation must be one of: ${UCSD_AFFILIATIONS.join(", ")}.`);
  if (!applicantType) problems.push(`applicant_type must be one of: ${STAFF_TYPES.join(", ")}.`);
  const judgingTrack = matchOption(JUDGING_TRACKS, a.judging_track);
  if (judging && !judgingTrack) {
    problems.push(`judging_track is required for judges, one of: ${JUDGING_TRACKS.join(", ")}.`);
  }
  const bio = t.bio;
  const heard = matchOptions(STAFF_HEARD_ABOUT, a.heard_about) ?? [];
  if (heard.length === 0) {
    problems.push(`heard_about needs at least one of, and only: ${STAFF_HEARD_ABOUT.join(", ")}.`);
  }
  if (judging && a.acknowledged_in_person_judging !== true) {
    problems.push("acknowledged_in_person_judging: judges must confirm they'll judge in person (online judging isn't allowed).");
  }
  if (mentoring && a.acknowledged_onsite_mentoring !== true) {
    problems.push("acknowledged_onsite_mentoring: mentors must confirm they'll be onsite 11:00 AM–4:00 PM on Saturday, January 16th (checking in at 11:00 AM).");
  }
  if (a.acknowledged_in_person !== true) {
    problems.push("acknowledged_in_person: they must confirm mentoring and judging are strictly in person (there are no online options for either).");
  }
  if (problems.length) return { problems };

  return {
    row: {
      applicant_type: applicantType,
      first_name: t.first_name,
      last_name: t.last_name,
      phone,
      organization: t.organization,
      role_title: t.role_title,
      linkedin_url: linkedin.value,
      ucsd_affiliation: ucsdAffiliation,
      judging_track: judging ? judgingTrack : null,
      bio: mentoring && bio.length > 0 ? bio : null,
      heard_about: heard,
      acknowledged_in_person_judging: judging,
      acknowledged_onsite_mentoring: mentoring,
      acknowledged_in_person: true,
    },
  };
}

// ---------------------------------------------------------------------------
// The event's "applications open" switch (events.applications_open). The
// database refuses an applicant's insert while it's off
// (applications_require_open_event); these say so before it gets that far.

export type EventWindow = { name: string; applications_open: boolean | null; applications_open_at: string | null };

/** Null while applications are open, otherwise what to tell the person, in the trigger's words. */
export function closedMessage(event: EventWindow, now = new Date()): string | null {
  if (event.applications_open === true) return null;
  const opensAt = event.applications_open_at ? new Date(event.applications_open_at) : null;
  if (opensAt && !Number.isNaN(opensAt.getTime()) && opensAt > now) {
    const date = opensAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });
    return `Applications for ${event.name} aren't open yet. They open on ${date}.`;
  }
  return `Applications for ${event.name} aren't open right now.`;
}

export type DbError = { code?: string; message: string };
type DbResult = PromiseLike<{ error: DbError | null }>;

/** The two writes a submission makes, as the user-scoped Supabase client offers them. */
export type ApplicationWriter = {
  from(table: "profiles"): {
    upsert(row: { id: string; email: string }, options: { onConflict: string; ignoreDuplicates: boolean }): DbResult;
  };
  from(table: "applications"): { insert(row: Record<string, unknown> & { applicant_type: string }): DbResult };
};

/**
 * Saves a checked application as the signed-in person. applications.user_id
 * references profiles(id), and only the site's sign-in (src/pages/AuthCallback.tsx)
 * creates that row, so an account that hasn't been through it would get a
 * foreign key error. This creates the profile first with the same columns, and
 * leaves an existing one alone (profiles_insert_own lets a person insert their
 * own). If that fails, the insert still runs and its error says what to do.
 */
export async function saveApplication(
  db: ApplicationWriter,
  userId: string,
  email: string,
  row: Record<string, unknown> & { applicant_type: string },
): Promise<DbError | null> {
  const profile = await db.from("profiles").upsert({ id: userId, email }, { onConflict: "id", ignoreDuplicates: true });
  if (profile.error) console.error("Couldn't create the profile before submitting", profile.error.code, profile.error.message);
  const { error } = await db.from("applications").insert(row);
  return error;
}

/** What to tell the assistant when the database refuses the insert. */
export function insertErrorMessage(error: { code?: string; message: string }): string {
  // 23505 = unique violation: one application per account per event (and one per staff email per event).
  if (error.code === "23505") return "Not submitted: there's already an application for this account or email in this event.";
  // 23503 = foreign key violation: applications.user_id needs the account's profiles row.
  if (error.code === "23503") {
    return "Couldn't save your application because your DataHacks account isn't fully set up — sign in once at https://datahacks.ds3ucsd.com and try again.";
  }
  if (error.code === "23514") {
    // The applications-open trigger raises a check violation with a message meant for people.
    if (error.message.startsWith("Applications for ")) return `Not submitted: ${error.message}`;
    // So does the age one (applications_require_18_by_event).
    if (error.message.startsWith("You need to be 18 or older by ")) return `Not submitted: ${error.message}`;
    // So does the MLH one (applications_mlh_consent): the event needs MLH's checkboxes.
    if (error.message.includes("MLH")) {
      return `Not submitted: ${error.message} Ask them about mlh_code_of_conduct and mlh_data_sharing (MLH's exact wording is in those fields' descriptions) and try again.`;
    }
    const field = error.message.match(/application_([a-z_]+)_check/)?.[1];
    if (field) return `Not submitted: the database refused ${field} (too long, or in a format it can't accept). Check it with the applicant and try again.`;
    return "Not submitted: some answers are missing or in a format the database can't accept. Check them with the applicant and try again.";
  }
  // PGRST301/PGRST303: the sign-in token expired or was rejected.
  if (error.code === "PGRST301" || error.code === "PGRST303") {
    return "Not submitted: the sign-in expired. Reconnect DataHacks (sign in again) and try once more; nothing was saved.";
  }
  // Anything else: the details stay in the function's logs, not in the reply.
  console.error("Application insert failed:", error.code ?? "", error.message);
  return `Not submitted: the DataHacks database refused it (error ${error.code ?? "unknown"}). Try again in a minute, or email info@ds3.club.`;
}

/** For a failed read: logged in full, and a short message without database details for the assistant. */
export function databaseErrorMessage(what: string, error: { code?: string; message: string }): string {
  console.error(`Reading ${what} failed:`, error.code ?? "", error.message);
  if (error.code === "PGRST301" || error.code === "PGRST303") return "The sign-in expired. Reconnect DataHacks (sign in again) and try once more.";
  return `Couldn't reach the DataHacks database right now (error ${error.code ?? "unknown"}). Try again in a minute.`;
}
