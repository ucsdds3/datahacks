import { describe, expect, it } from "vitest";
import { NO_CONNECTION, connected, result } from "../../packages/glasses-checkin/src/shared/answer";

// What the glasses say (packages/glasses-checkin). Everyone here is made up.
const card = { code: "DH27-H012", name: "Ana Test", roles: ["hacker"], waiver_signed_at: "2027-01-10T18:00:00Z", is_18_plus_on_event_day: true };

describe("what the glasses say", () => {
  it("names who was checked in, in green", () => {
    expect(result({ status: "ok", ...card })).toEqual({ say: "Checked in: Ana Test.", light: "green" });
  });

  it("adds roles other than hacker", () => {
    expect(result({ status: "ok", ...card, roles: ["hacker", "judge"] }).say).toBe("Checked in: Ana Test, judge.");
    expect(result({ status: "ok", ...card, roles: ["mentor", "walk_in"] }).say).toBe("Checked in: Ana Test, mentor and walk in.");
  });

  it("warns, in orange, about a missing waiver or someone under 18", () => {
    expect(result({ status: "ok", ...card, waiver_signed_at: null, is_18_plus_on_event_day: false }))
      .toEqual({ say: "Checked in: Ana Test. No waiver. Under 18.", light: "orange" });
    expect(result({ status: "ok", ...card, is_18_plus_on_event_day: null }).light).toBe("green");
  });

  it("says who checked them in before", () => {
    expect(result({ status: "dupe", ...card, checked_in_by_name: "Evan" })).toEqual({ say: "Already checked in: Ana Test, by Evan.", light: "orange" });
    expect(result({ status: "dupe", ...card, name: null, checked_in_by_name: null }).say).toBe("Already checked in: DH27-H012.");
  });

  it("says no, in red, for everything else", () => {
    for (const status of ["unknown", "no_code", "not_a_code", "name_mismatch", "bad_key", "not_organizer", undefined, "something new"]) {
      expect(result({ status }).light).toBe("red");
    }
    expect(result({ status: "no_code" }).say).toBe("No QR code. Try again closer.");
    expect(result({ status: "name_mismatch" }).say).toBe("The printed name doesn't match that code.");
    expect(result({ status: "bad_key" }).say).toMatch(/aren't connected/);
    expect(result({ error: "Couldn't check them in. Try again.", code: "check_in_failed" }).say).toBe("Couldn't check them in. Try again.");
  });

  it("says when it's connected, or offline", () => {
    expect(connected("Desk 1")).toEqual({ say: "Connected: Desk 1.", light: "green" });
    expect(NO_CONNECTION.light).toBe("red");
  });
});
