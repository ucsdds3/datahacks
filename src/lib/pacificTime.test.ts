import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { endOfPacificDay, formatPacificDate, formatPacificDay, pacificDateInput } from "./pacificTime";
import { RSVP_DEADLINE_DAY, TIMELINE } from "@/staff-portal/config";

// Run as if the applicant is in India, far east of San Diego.
const originalTz = process.env.TZ;
beforeAll(() => { process.env.TZ = "Asia/Kolkata"; });
afterAll(() => { process.env.TZ = originalTz; });

describe("dates applicants see are in Pacific time", () => {
  it("the priority deadline is November 30 everywhere, not December 1", () => {
    // 11:59 PM Pacific on Nov 30 is already Dec 1 in Kolkata (and in UTC).
    expect(new Date(TIMELINE.priorityDeadline).toLocaleDateString("en-US", { month: "long", day: "numeric" })).toBe("December 1");
    expect(formatPacificDate(TIMELINE.priorityDeadline)).toBe("November 30, 2026");
    expect(formatPacificDate(TIMELINE.priorityDeadline, { month: "long", day: "numeric" })).toBe("November 30");
  });

  it("the regular deadline is December 21", () => {
    expect(formatPacificDate(TIMELINE.regularDeadline)).toBe("December 21, 2026");
  });

  it("the RSVP deadline is Wednesday, December 23 (11:59 PM Pacific), not Thursday", () => {
    expect(new Date(TIMELINE.rsvpDeadline).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })).toBe("Thursday");
    expect(RSVP_DEADLINE_DAY).toBe("Wednesday, December 23");
    expect(TIMELINE.rsvpDeadline.toISOString()).toBe("2026-12-24T07:59:59.000Z");
  });

  it("takes ISO strings (a submitted_at)", () => {
    expect(formatPacificDate("2026-12-01T05:00:00Z")).toBe("November 30, 2026");
  });
});

describe("a hacker's own RSVP deadline (the console's date input)", () => {
  it("is 11:59:59 PM Pacific on the day picked, in winter (PST)", () => {
    const end = endOfPacificDay("2026-12-30")!;
    expect(end.toISOString()).toBe("2026-12-31T07:59:59.000Z");
    expect(end.getTime()).toBe(new Date("2026-12-30T23:59:59-08:00").getTime());
    expect(formatPacificDay(end)).toBe("Wednesday, December 30");
    // The global one is the same rule.
    expect(endOfPacificDay("2026-12-23")!.getTime()).toBe(TIMELINE.rsvpDeadline.getTime());
  });

  it("and in summer (PDT), and on the days the clocks change", () => {
    expect(endOfPacificDay("2027-07-04")!.toISOString()).toBe("2027-07-05T06:59:59.000Z");
    expect(endOfPacificDay("2027-03-14")!.toISOString()).toBe("2027-03-15T06:59:59.000Z");
    expect(endOfPacificDay("2027-11-07")!.toISOString()).toBe("2027-11-08T07:59:59.000Z");
  });

  it("refuses anything that isn't a real day", () => {
    for (const bad of ["", "2026-02-31", "12/30/2026", "2026-13-01", "soon"]) expect(endOfPacificDay(bad), bad).toBeNull();
  });

  it("shows a deadline back as its Pacific day", () => {
    expect(pacificDateInput(TIMELINE.rsvpDeadline)).toBe("2026-12-23");
    expect(pacificDateInput("2026-12-31T07:59:59Z")).toBe("2026-12-30");
    expect(pacificDateInput("2027-01-05T08:00:00Z")).toBe("2027-01-05");
  });
});
