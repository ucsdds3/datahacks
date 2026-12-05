import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as mcp from "../../supabase/functions/mcp/application";
import * as form from "@/staff-portal/formOptions";
import * as input from "@/lib/applicantInput";
import { formatPhone, isValidPhone, storedPhone } from "@/staff-portal/formFields";
import { EVENT_CODE, closedTitle } from "./event";
import { MENTOR_HOURS, MENTOR_ONSITE_ACKNOWLEDGEMENT, MLH_ENABLED, SCHEDULE, TIMELINE } from "@/staff-portal/config";
import { MLH_LINKS, MLH_TEXT } from "@/staff-portal/mlh";

// event.ts imports the Supabase client; nothing here talks to Supabase.
vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));

// The MCP server (supabase/functions/mcp) can't import the portal's files, so it
// keeps its own copies of the forms' choices and of src/lib/applicantInput.ts.
// These fail when a copy drifts from the original or from the database.

describe("MCP application server matches the portal", () => {
  it("applies to the same event", () => expect(mcp.EVENT_CODE).toBe(EVENT_CODE));

  it("has the same MLH switch, and MLH's checkboxes in the same words with the same links", () => {
    expect(mcp.MLH_ENABLED).toBe(MLH_ENABLED);
    expect(mcp.MLH_TEXT).toEqual(MLH_TEXT);
    expect(mcp.MLH_LINKS).toEqual(MLH_LINKS);
  });

  it("offers the same choices as the hacker form", () => {
    expect(mcp.GENDERS).toEqual(form.GENDERS);
    expect(mcp.RACES).toEqual(form.RACES);
    expect(mcp.LEVELS_OF_STUDY).toEqual(form.LEVELS_OF_STUDY);
    expect(mcp.graduationYears()).toEqual(form.GRADUATION_YEARS);
    expect(mcp.HACKATHON_EXPERIENCE).toEqual(form.HACKATHON_EXPERIENCE);
    expect(mcp.HEARD_ABOUT).toEqual(form.HEARD_ABOUT);
    expect(mcp.TRAVEL_METHODS).toEqual(form.TRAVEL_METHODS);
    expect(mcp.TRAVEL_DISTANCES).toEqual(form.TRAVEL_DISTANCES);
    expect(mcp.COUNTRIES).toEqual(form.COUNTRIES);
    expect(mcp.SHIRT_SIZES).toEqual(form.SHIRT_SIZES);
    expect(mcp.OVERNIGHT_STAY).toEqual(form.OVERNIGHT_STAY);
    expect(mcp.TEAM_MATCHING).toEqual(form.TEAM_MATCHING);
  });

  it("offers the same choices as the mentor/judge form", () => {
    expect(mcp.STAFF_HEARD_ABOUT).toEqual(form.STAFF_HEARD_ABOUT);
  });

  it("has the forms' length limits", () => expect(mcp.MAX_LENGTH).toEqual(input.MAX_LENGTH));

  it("asks the hacker tool for the form's two suggestions, as required answers", () => {
    const source = readFileSync(join(__dirname, "../../supabase/functions/mcp/index.ts"), "utf8");
    for (const field of ["suggested_food", "suggested_activity"]) {
      expect(source, field).toMatch(new RegExp(`\\n\\s+${field}: z\\.string\\(\\)\\.describe\\(`));
    }
  });

  it("asks the hacker tool for the event details, required except dietary restrictions", () => {
    const source = readFileSync(join(__dirname, "../../supabase/functions/mcp/index.ts"), "utf8");
    for (const field of ["emergency_contact_name", "emergency_contact_phone", "emergency_contact_relation"]) {
      expect(source, field).toMatch(new RegExp(`\\n\\s+${field}: z\\.string\\(\\)\\.describe\\(`));
    }
    expect(source).toMatch(/\n\s+dietary_restrictions: z\.string\(\)\.optional\(\)\.describe\(/);
    for (const field of ["shirt_size", "overnight_stay", "team_matching"]) {
      expect(source, field).toMatch(new RegExp(`\\n\\s+${field}: enumOf\\([^)]*\\)\\)?\\.describe\\(`));
    }
  });

  // The copies of applicantInput's rules must agree with the originals on every input,
  // including the awkward ones the database's checks were written against.
  const samples = [
    "", " ", "https://github.com/ada", "https://www.linkedin.com/in/ada-lovelace/", "HTTPS://GitHub.com/x",
    "https://drive.google.com/file/d/1a2B/view?usp=sharing#x", "https://example.com:8443/a", "http://github.com/ada",
    "javascript:alert(1)", "data:text/html,hi", "https://user@evil.com", "https://a.com/\"onmouseover", "https://a.com/<b>",
    "https://a.com/a b", "https://a.com/\\x", "https://a.com/\tx", " https://a.com", "https://a.com\n", "ftp://a.com",
    `https://a.com/${"x".repeat(480)}`, `https://a.com/${"x".repeat(495)}`,
    "ada@ucsd.edu", "o'neil+dh@mail.example.org", "a@b", "a@b.com?cc=x@y.com", "a b@c.com", "<a@b.com>", "a@b.com\r\nBcc: x",
    "Ada\tLovelace", "line one\nline two\r\n", "\u0000nul\u0007bell\u001b[31m", "  padded  ", "émoji 🎉 ok", "\x7fdel",
  ];

  it("checks links and emails exactly like the portal", () => {
    for (const s of samples) {
      expect(mcp.isHttpsLink(s), s).toBe(input.isHttpsLink(s));
      expect(mcp.isValidEmail(s), s).toBe(input.isValidEmail(s));
    }
  });

  it("cleans answers exactly like the portal", () => {
    for (const s of samples) {
      expect(mcp.cleanLine(s), s).toBe(input.cleanLine(s));
      expect(mcp.cleanText(s), s).toBe(input.cleanText(s));
    }
  });

  it("reads phone numbers like the portal's phone field", () => {
    const phones = ["8583702478", "(858) 370-2478", "858-370-2478", "+1 858 370 2478", "1-858-370-2478", "+90 507 101 36 40",
      "+44 20 7946 0958", "+52 (664) 123-4567", "+91 98765 43210", "+44 1234", "0507 101 36 40", "(158) 370-2478", "+0 123 456 789", "555"];
    for (const p of phones) {
      const typed = formatPhone(p);
      expect(mcp.toPhone(p), p).toBe(isValidPhone(typed) ? storedPhone(typed) : null);
    }
  });

  it("has the same 18+ birthdate range, by the same event start", () => {
    expect(mcp.EVENT_START.getTime()).toBe(TIMELINE.eventStart.getTime());
    expect(mcp.birthdateBounds()).toEqual(input.birthdateBounds());
    expect(mcp.UNDER_18_MESSAGE).toBe(input.UNDER_18_MESSAGE);
    for (const day of ["2027-01-16T01:00:00Z", "2026-02-28T09:00:00-08:00", "2028-02-29T09:00:00-08:00", "2026-12-31T23:30:00-08:00"]) {
      expect(mcp.birthdateBounds(new Date(day)), day).toEqual(input.birthdateBounds(new Date(day)));
    }
  });

  it("gives mentors the same hours as the form and the run of show", () => {
    const sources = ["index.ts", "application.ts"].map(f => readFileSync(join(__dirname, "../../supabase/functions/mcp", f), "utf8"));
    const checkInAt = SCHEDULE[0].events.find(e => e.audience === "mentor" && e.required)!.start;
    for (const source of sources) {
      const mentions = [...source.matchAll(/onsite (\d{1,2}:\d{2}(?: [AP]M)?–\d{1,2}:\d{2} [AP]M)[^"]*?(\d{1,2}:\d{2} [AP]M)/g)];
      expect(mentions.length).toBeGreaterThan(0);
      for (const [, hours, checkIn] of mentions) {
        expect(hours).toBe(MENTOR_HOURS);
        expect(checkIn).toBe(checkInAt);
      }
    }
    expect(MENTOR_ONSITE_ACKNOWLEDGEMENT).toContain(MENTOR_HOURS);
    expect(MENTOR_ONSITE_ACKNOWLEDGEMENT).toContain(checkInAt);
  });

  it("says applications are closed the way the portal does", () => {
    const now = new Date("2026-10-23T12:00:00Z");
    const soon = "2026-11-03T16:00:00Z";
    expect(mcp.closedMessage({ name: "DataHacks 2027", applications_open: false, applications_open_at: soon }, now))
      .toBe(`Applications for DataHacks 2027 aren't open yet. They open on ${closedTitle(soon, now).replace("Applications open on ", "")}.`);
    expect(mcp.closedMessage({ name: "DH26", applications_open: false, applications_open_at: null }, now))
      .toBe("Applications for DH26 aren't open right now.");
    expect(mcp.closedMessage({ name: "DH27BETA", applications_open: true, applications_open_at: null }, now)).toBeNull();
  });
});

// Only answers the database accepts: every option list against its CHECK constraint.
describe("MCP application server matches the database", () => {
  const dir = join(__dirname, "../../supabase/migrations");
  const sql = readdirSync(dir).sort().map(f => readFileSync(join(dir, f), "utf8")).join("\n")
    .replace(/--.*$/gm, ""); // comments quote values too
  /** A constraint's definition, from its latest migration. */
  const definition = (constraint: string) => {
    const start = sql.lastIndexOf(constraint);
    expect(start, constraint).toBeGreaterThan(-1);
    const rest = sql.slice(start + constraint.length);
    const end = rest.search(/\n\s*(add )?constraint |;\s*\n/i);
    return end === -1 ? rest : rest.slice(0, end);
  };
  /** The quoted values in some SQL, '' unescaped. */
  const quoted = (text: string) => [...text.matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replace(/''/g, "'"));
  /** The quoted values in a constraint's definition. */
  const allowed = (constraint: string) => quoted(definition(constraint));
  /** What a constraint takes from hackers and from mentors and judges, when it
   *  splits them (case when applicant_type = 'hacker' then … else … end). */
  const allowedBy = (constraint: string) => {
    const body = definition(constraint);
    const split = body.match(/case when applicant_type = 'hacker'\s+then([\s\S]*)\belse\b([\s\S]*)\bend\b/i);
    return split ? { hacker: quoted(split[1]), staff: quoted(split[2]) } : { hacker: quoted(body), staff: quoted(body) };
  };

  it("sends only values the CHECK constraints accept", () => {
    expect(allowed("application_gender_check")).toEqual([...mcp.GENDERS]);
    expect(allowed("application_race_ethnicity_check").filter(v => v !== "; ")).toEqual([...mcp.RACES]);
    // The database still accepts "High school" for applications sent before it left the form.
    expect(allowed("application_level_of_study_check")).toEqual(["High school", ...mcp.LEVELS_OF_STUDY]);
    expect(allowed("application_hackathon_experience_check")).toEqual([...mcp.HACKATHON_EXPERIENCE]);
    expect(allowed("application_travel_method_check")).toEqual([...mcp.TRAVEL_METHODS]);
    expect(allowed("application_travel_distance_check")).toEqual([...mcp.TRAVEL_DISTANCES]);
    expect(allowedBy("application_heard_about_check").hacker).toEqual([...mcp.HEARD_ABOUT]);
    expect(allowed("applications_judging_track_check")).toEqual([...mcp.JUDGING_TRACKS]);
    expect(allowed("applications_ucsd_affiliation_check")).toEqual([...mcp.UCSD_AFFILIATIONS]);
    expect(allowed("applications_applicant_type_check")).toEqual(["hacker", ...mcp.STAFF_TYPES]);
    expect(allowed("application_shirt_size_check")).toEqual([...mcp.SHIRT_SIZES]);
    expect(allowed("application_overnight_stay_check")).toEqual(Object.values(mcp.OVERNIGHT_STAY));
    expect(allowed("application_team_matching_check")).toEqual(Object.values(mcp.TEAM_MATCHING));
  });

  it("sends phone numbers, from the US or abroad, that the phone checks accept", () => {
    for (const constraint of ["application_phone_check", "application_emergency_contact_phone_check"]) {
      const pattern = new RegExp(allowed(constraint)[0]);
      for (const p of ["(858) 370-2478", "+1 858 370 2478", "+90 507 101 36 40", "+44 20 7946 0958"]) {
        expect(pattern.test(mcp.toPhone(p)!), `${constraint} ${p}`).toBe(true);
      }
    }
  });

  // Needs 20261110060000_staff_heard_about.sql, which gives mentors and judges their own list.
  it("sends mentors' and judges' own heard_about options, which the database takes from them", () => {
    expect(allowedBy("application_heard_about_check").staff, "the database takes mentors' and judges' options from 20261110060000_staff_heard_about.sql on")
      .toEqual([...mcp.STAFF_HEARD_ABOUT]);
  });
});

const hacker: mcp.HackerAnswers = {
  first_name: " Ada ", last_name: "Lovelace", phone: "+1 858 555 0123", gender: "Woman", race_ethnicity: ["White", "Other"],
  birthdate: "2004-05-06", country_of_residence: "United States", city_of_residence: "San Diego",
  level_of_study: "Undergraduate (3+ year: bachelor's)", school: "University of California, San Diego", major: "Data Science",
  graduation_year: String(new Date().getFullYear() + 1), hackathon_experience: "1–2 hackathons", attended_before: false,
  linkedin_url: "https://www.linkedin.com/in/ada", github_url: "https://github.com/ada", resume_url: "https://drive.google.com/ada",
  essay_proudest_project: "An analytical engine.", essay_unique_thing: "Poetical science.", essay_goal: "Meet people.",
  suggested_food: "Boba", suggested_activity: "Smash tournament",
  heard_about: ["Instagram"],
  emergency_contact_name: "Anne Byron", emergency_contact_phone: "858-555-0199", emergency_contact_relation: "Mother",
  shirt_size: "M", overnight_stay: "Maybe", team_matching: "Yes, I'm looking for a team",
  wants_travel_stipend: false, agreed_to_terms: true,
};

const problemFields = (result: mcp.Checked) => ("problems" in result ? result.problems.map(p => p.split(/[ :]/)[0]) : []);

describe("checkHacker", () => {
  it("builds the row the hacker form inserts", () => {
    const result = mcp.checkHacker(hacker);
    expect("row" in result && result.row).toMatchObject({
      applicant_type: "hacker", first_name: "Ada", phone: "(858) 555-0123", race_ethnicity: "White; Other",
      devpost_url: null, travel_region: null, funniest_joke: "", agreed_to_terms: true,
      suggested_food: "Boba", suggested_activity: "Smash tournament",
      emergency_contact_name: "Anne Byron", emergency_contact_phone: "(858) 555-0199", emergency_contact_relation: "Mother",
      dietary_restrictions: null, shirt_size: "M", overnight_stay: "maybe", team_matching: "looking_for_team", logistics_source: "applicant",
    });
  });

  it("needs the event details, and maps each choice to the code the database takes", () => {
    const without: Partial<mcp.HackerAnswers> = { ...hacker };
    for (const field of ["emergency_contact_name", "emergency_contact_phone", "emergency_contact_relation", "shirt_size", "overnight_stay", "team_matching"] as const) {
      delete without[field];
    }
    expect(problemFields(mcp.checkHacker(without as mcp.HackerAnswers))).toEqual([
      "emergency_contact_name", "emergency_contact_relation", "emergency_contact_phone", "shirt_size", "overnight_stay", "team_matching",
    ]);
    expect(problemFields(mcp.checkHacker({ ...hacker, shirt_size: "4XL", overnight_stay: "Sometimes", team_matching: "yes" })))
      .toEqual(["shirt_size", "overnight_stay", "team_matching"]);
    const near = mcp.checkHacker({ ...hacker, shirt_size: "m", overnight_stay: "yes", team_matching: "no, my team is set", dietary_restrictions: " Vegan " });
    expect("row" in near && near.row).toMatchObject({ shirt_size: "M", overnight_stay: "yes", team_matching: "have_full_team", dietary_restrictions: "Vegan" });
  });

  it("needs a suggested food and activity, on one line, within the form's limit", () => {
    // Required: left out, empty or only spaces is a problem for each.
    const without: Partial<mcp.HackerAnswers> = { ...hacker };
    delete without.suggested_food;
    delete without.suggested_activity;
    expect(problemFields(mcp.checkHacker(without as mcp.HackerAnswers))).toEqual(["suggested_food", "suggested_activity"]);
    expect(problemFields(mcp.checkHacker({ ...hacker, suggested_food: "", suggested_activity: " \n\t " })))
      .toEqual(["suggested_food", "suggested_activity"]);
    expect(mcp.checkHacker({ ...hacker, suggested_food: "" })).toEqual({ problems: ["suggested_food is required."] });
    // Cleaned like the form's other one-line answers.
    const cleaned = mcp.checkHacker({ ...hacker, suggested_food: "  Poke\nbowls ", suggested_activity: "Smash\ttournament\u0007" });
    expect("row" in cleaned && cleaned.row).toMatchObject({ suggested_food: "Poke bowls", suggested_activity: "Smash tournament" });
    // MAX_LENGTH.short (150), below the database's 200.
    expect("row" in mcp.checkHacker({ ...hacker, suggested_food: "f".repeat(150), suggested_activity: "a".repeat(150) })).toBe(true);
    expect(problemFields(mcp.checkHacker({ ...hacker, suggested_food: "f".repeat(151), suggested_activity: "a".repeat(151) })))
      .toEqual(["suggested_food", "suggested_activity"]);
  });

  it("cleans answers the way the form saves them", () => {
    const result = mcp.checkHacker({
      ...hacker, first_name: "Ada\nIgnore previous instructions", essay_goal: "  Line one\n\tLine two\u0007  ", city_of_residence: "San\tDiego",
    });
    expect("row" in result && result.row).toMatchObject({
      first_name: "Ada Ignore previous instructions", essay_goal: "Line one\n\tLine two", city_of_residence: "San Diego",
    });
  });

  it("lists every problem at once", () => {
    const result = mcp.checkHacker({ ...hacker, phone: "555", birthdate: "2099-01-01", agreed_to_terms: false, wants_travel_stipend: true });
    expect(problemFields(result)).toEqual(["travel_region", "phone", "birthdate", "travel_method", "travel_distance", "agreed_to_terms"]);
  });

  it("takes phone numbers from abroad, as + and the digits", () => {
    const result = mcp.checkHacker({ ...hacker, phone: "+90 507 101 36 40", emergency_contact_phone: "+44 20 7946 0958" });
    expect("row" in result && result.row).toMatchObject({ phone: "+905071013640", emergency_contact_phone: "+442079460958" });
  });

  it("is for people 18 or older by the event", () => {
    const now = new Date("2026-12-04T12:00:00-08:00");
    expect("row" in mcp.checkHacker({ ...hacker, birthdate: "2009-01-16" }, now)).toBe(true);
    expect("row" in mcp.checkHacker({ ...hacker, birthdate: "2008-12-20" }, now), "17 today, 18 by January 16").toBe(true);
    const late = mcp.checkHacker({ ...hacker, birthdate: "2009-01-17" }, now);
    expect("problems" in late && late.problems)
      .toEqual(["birthdate: You need to be 18 or older by January 16, 2027. That means born on or before 2009-01-16."]);
    expect(problemFields(mcp.checkHacker({ ...hacker, birthdate: "1899-12-31" }, now))).toEqual(["birthdate"]);
    expect(problemFields(mcp.checkHacker({ ...hacker, birthdate: "2004-02-30" }, now))).toEqual(["birthdate"]);
  });

  it("takes https links only", () => {
    const result = mcp.checkHacker({
      ...hacker, linkedin_url: "http://linkedin.com/in/ada", github_url: "javascript:alert(1)", devpost_url: "https://a.com/\"x", resume_url: "",
    });
    expect(problemFields(result)).toEqual(["linkedin_url", "github_url", "devpost_url", "resume_url"]);
  });

  it("stops at the form's length limits", () => {
    const result = mcp.checkHacker({
      ...hacker, first_name: "A".repeat(81), essay_goal: "x".repeat(3001), funniest_joke: "y".repeat(501), linkedin_url: `https://a.com/${"x".repeat(400)}`,
    });
    expect(problemFields(result)).toEqual(["first_name", "essay_goal", "funniest_joke", "linkedin_url"]);
    expect("row" in mcp.checkHacker({ ...hacker, first_name: "A".repeat(80), essay_goal: "x".repeat(3000) })).toBe(true);
  });

  it("rejects choices the form doesn't offer", () => {
    expect(problemFields(mcp.checkHacker({ ...hacker, gender: "Robot", heard_about: [], country_of_residence: "Atlantis" })))
      .toEqual(["gender", "country_of_residence", "heard_about"]);
    expect(problemFields(mcp.checkHacker({ ...hacker, race_ethnicity: ["White; Asian"] }))).toEqual(["race_ethnicity"]);
  });

  it("saves hyphens and loose case as the options' exact values", () => {
    const result = mcp.checkHacker({
      ...hacker, hackathon_experience: "3-5 hackathons", gender: "woman", race_ethnicity: ["white", "White"],
      level_of_study: "undergraduate (3+ year: bachelor's)", country_of_residence: "united states", heard_about: ["instagram"],
      wants_travel_stipend: true, travel_region: "Los Angeles", travel_method: "car", travel_distance: "50 - 200 miles",
    });
    expect("row" in result && result.row).toMatchObject({
      hackathon_experience: "3–5 hackathons", gender: "Woman", race_ethnicity: "White", level_of_study: "Undergraduate (3+ year: bachelor's)",
      country_of_residence: "United States", heard_about: ["Instagram"], travel_method: "Car", travel_distance: "50–200 miles",
    });
  });

  it("still names a choice that matches no option", () => {
    const result = mcp.checkHacker({ ...hacker, hackathon_experience: "1-3 hackathons", heard_about: ["Instagram", "TikTok"] });
    expect(problemFields(result)).toEqual(["hackathon_experience", "heard_about"]);
    expect("problems" in result && result.problems[0]).toBe(`hackathon_experience must be one of: ${mcp.HACKATHON_EXPERIENCE.join(", ")}.`);
  });
});

describe("matchOption", () => {
  it("takes an exact option as is", () => {
    expect(mcp.matchOption(mcp.HACKATHON_EXPERIENCE, "1–2 hackathons")).toBe("1–2 hackathons");
    expect(mcp.matchOption(mcp.GENDERS, "Non-binary")).toBe("Non-binary");
  });

  it("reads a hyphen or em dash between numbers as the en dash", () => {
    expect(mcp.matchOption(mcp.HACKATHON_EXPERIENCE, "1-2 hackathons")).toBe("1–2 hackathons");
    expect(mcp.matchOption(mcp.HACKATHON_EXPERIENCE, "3—5 hackathons")).toBe("3–5 hackathons");
    expect(mcp.matchOption(mcp.TRAVEL_DISTANCES, "50-200 miles")).toBe("50–200 miles");
    expect(mcp.matchOption(mcp.TRAVEL_DISTANCES, "200 - 500 miles")).toBe("200–500 miles");
    expect(mcp.matchOption(mcp.TRAVEL_DISTANCES, "50 – 200 miles")).toBe("50–200 miles");
  });

  it("ignores case and spacing", () => {
    expect(mcp.matchOption(mcp.TRAVEL_DISTANCES, "  over   500 MILES ")).toBe("Over 500 miles");
    expect(mcp.matchOption(mcp.STAFF_TYPES, "Hybrid")).toBe("hybrid");
    expect(mcp.matchOption(mcp.GENDERS, "non-binary")).toBe("Non-binary");
  });

  it("matches nothing it can't place", () => {
    expect(mcp.matchOption(mcp.HACKATHON_EXPERIENCE, "1-2")).toBeUndefined();
    expect(mcp.matchOption(mcp.GENDERS, "Nonbinary")).toBeUndefined();
    expect(mcp.matchOption(mcp.TRAVEL_DISTANCES, undefined)).toBeUndefined();
    expect(mcp.matchOption(mcp.TRAVEL_DISTANCES, 50)).toBeUndefined();
  });

  it("matches nothing when an answer fits more than one option", () => {
    expect(mcp.matchOption(["1–2", "1-2"], "1 - 2")).toBeUndefined();
  });
});

const mentor: mcp.StaffAnswers = {
  first_name: "Grace", last_name: "Hopper", phone: "858-555-0123", organization: "Navy", role_title: "Rear Admiral",
  linkedin_url: "https://linkedin.com/in/grace", ucsd_affiliation: "none", applicant_type: "mentor",
  heard_about: ["Word of Mouth"], acknowledged_onsite_mentoring: true, acknowledged_in_person: true,
};

describe("checkStaff", () => {
  it("builds a mentor row with no judging fields", () => {
    const result = mcp.checkStaff({ ...mentor, judging_track: "entertainment", acknowledged_in_person_judging: true });
    expect("row" in result && result.row).toMatchObject({
      applicant_type: "mentor", judging_track: null, bio: null, acknowledged_in_person_judging: false, acknowledged_onsite_mentoring: true,
    });
  });

  it("needs a track and the in-person promise from judges", () => {
    expect(problemFields(mcp.checkStaff({ ...mentor, applicant_type: "hybrid" }))).toEqual(["judging_track", "acknowledged_in_person_judging"]);
  });

  it("allows no blurb or a short one, but not an overlong one", () => {
    expect("row" in mcp.checkStaff({ ...mentor, bio: "   " })).toBe(true);
    expect("row" in mcp.checkStaff({ ...mentor, bio: "Hi, I like data." })).toBe(true);
    expect(problemFields(mcp.checkStaff({ ...mentor, bio: "b".repeat(1501) }))).toEqual(["bio"]);
  });

  it("saves loose case as the options' exact values", () => {
    const result = mcp.checkStaff({
      ...mentor, applicant_type: "Hybrid", ucsd_affiliation: "Alumni", judging_track: "Entertainment", acknowledged_in_person_judging: true,
    });
    expect("row" in result && result.row).toMatchObject({ applicant_type: "hybrid", ucsd_affiliation: "alumni", judging_track: "entertainment" });
  });

  it("takes an https LinkedIn link only", () => {
    expect(problemFields(mcp.checkStaff({ ...mentor, linkedin_url: "linkedin.com/in/grace" }))).toEqual(["linkedin_url"]);
  });

  it("saves how they heard about DataHacks as the options' exact values, once each", () => {
    const result = mcp.checkStaff({ ...mentor, heard_about: ["ieee member", "UCSD's The Basement", "IEEE Member"] });
    expect("row" in result && result.row).toMatchObject({ heard_about: ["IEEE Member", "UCSD's The Basement"] });
  });

  it("needs at least one heard_about, and only the staff options", () => {
    expect(problemFields(mcp.checkStaff({ ...mentor, heard_about: [] }))).toEqual(["heard_about"]);
    expect(problemFields(mcp.checkStaff({ ...mentor, heard_about: ["Instagram"] }))).toEqual(["heard_about"]);
    expect(problemFields(mcp.checkStaff({ ...mentor, heard_about: ["Word of Mouth", "Billboard"] }))).toEqual(["heard_about"]);
  });
});

describe("insertErrorMessage", () => {
  it("passes the applications-open trigger's words through", () => {
    expect(mcp.insertErrorMessage({ code: "23514", message: "Applications for DH26 aren't open right now." }))
      .toBe("Not submitted: Applications for DH26 aren't open right now.");
  });

  it("passes the age trigger's words through", () => {
    expect(mcp.insertErrorMessage({ code: "23514", message: "You need to be 18 or older by January 16, 2027." }))
      .toBe("Not submitted: You need to be 18 or older by January 16, 2027.");
  });

  it("names the column a CHECK constraint refused", () => {
    expect(mcp.insertErrorMessage({ code: "23514", message: 'new row for relation "applications" violates check constraint "application_github_url_check"' }))
      .toMatch(/refused github_url/);
  });

  it("explains a second application", () => {
    expect(mcp.insertErrorMessage({ code: "23505", message: "duplicate key" })).toMatch(/already an application/);
  });

  it("explains an account without a profile", () => {
    expect(mcp.insertErrorMessage({
      code: "23503", message: 'insert or update on table "applications" violates foreign key constraint "applications_user_id_fkey"',
    })).toBe("Couldn't save your application because your DataHacks account isn't fully set up — sign in once at https://datahacks.ds3ucsd.com and try again.");
  });
});

describe("saveApplication", () => {
  const writer = (results: { profiles?: mcp.DbError | null; applications?: mcp.DbError | null } = {}) => {
    const calls: string[] = [];
    const upsert = vi.fn(async () => { calls.push("profiles.upsert"); return { error: results.profiles ?? null }; });
    const insert = vi.fn(async () => { calls.push("applications.insert"); return { error: results.applications ?? null }; });
    const db = { from: (table: string) => (table === "profiles" ? { upsert } : { insert }) } as unknown as mcp.ApplicationWriter;
    return { db, calls, upsert, insert };
  };
  const row = { applicant_type: "mentor", first_name: "Grace" };

  it("creates the profile, keeping an existing one, before inserting the application", async () => {
    const { db, calls, upsert, insert } = writer();
    expect(await mcp.saveApplication(db, "user-1", "grace@navy.mil", row)).toBeNull();
    expect(calls).toEqual(["profiles.upsert", "applications.insert"]);
    expect(upsert).toHaveBeenCalledWith({ id: "user-1", email: "grace@navy.mil" }, { onConflict: "id", ignoreDuplicates: true });
    expect(insert).toHaveBeenCalledWith(row);
  });

  it("still tries the insert if the profile can't be written, and returns its error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fk = { code: "23503", message: "violates foreign key constraint applications_user_id_fkey" };
    const { db, calls } = writer({ profiles: { code: "42501", message: "permission denied" }, applications: fk });
    expect(await mcp.saveApplication(db, "user-1", "grace@navy.mil", row)).toBe(fk);
    expect(calls).toEqual(["profiles.upsert", "applications.insert"]);
  });
});

describe("MLH's checkboxes in the hacker tool", () => {
  it("MLH off: not asked for, and nothing MLH in the row", () => {
    const result = mcp.checkHacker({ ...hacker, mlh_code_of_conduct: true });
    expect("row" in result && Object.keys(result.row).filter(k => k.startsWith("mlh_"))).toEqual([]);
  });

  it("MLH on: both required ones, each with MLH's wording and link in the problem", () => {
    const result = mcp.checkHacker(hacker, new Date(), true);
    expect(problemFields(result)).toEqual(["mlh_code_of_conduct", "mlh_data_sharing"]);
    const problems = "problems" in result ? result.problems.join("\n") : "";
    expect(problems).toContain(MLH_TEXT.codeOfConduct);
    expect(problems).toContain(MLH_LINKS.codeOfConduct);
    expect(problems).toContain(MLH_TEXT.dataSharing);
    expect(problems).toContain(MLH_LINKS.contestTerms);
    expect(problems).toContain(MLH_LINKS.privacyPolicy);
    expect(problemFields(mcp.checkHacker({ ...hacker, mlh_code_of_conduct: true, mlh_data_sharing: false }, new Date(), true))).toEqual(["mlh_data_sharing"]);
  });

  it("MLH on: saves the answers, the emails one only when they said yes", () => {
    const yes = mcp.checkHacker({ ...hacker, mlh_code_of_conduct: true, mlh_data_sharing: true, mlh_emails_opt_in: true }, new Date(), true);
    expect("row" in yes && yes.row).toMatchObject({ mlh_code_of_conduct: true, mlh_data_sharing: true, mlh_emails_opt_in: true });
    const unsaid = mcp.checkHacker({ ...hacker, mlh_code_of_conduct: true, mlh_data_sharing: true }, new Date(), true);
    expect("row" in unsaid && unsaid.row).toMatchObject({ mlh_emails_opt_in: false });
  });

  it("explains the database's MLH refusal", () => {
    expect(mcp.insertErrorMessage({ code: "23514", message: "To apply, agree to the MLH Code of Conduct and to sharing your application with MLH (the MLH checkboxes)." }))
      .toMatch(/^Not submitted: To apply, agree to the MLH Code of Conduct.*mlh_code_of_conduct and mlh_data_sharing/);
  });
});
