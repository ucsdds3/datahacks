import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));

import { canTake, matchesLoan, outcomeText, type Loan, type Person } from "./hardware";

const ava = { id: "p1", code: "DH27-H001", name: "Ava Chen", email: "ava@example.com", roles: ["hacker"], checked_in: true };
const person = (over: Partial<Person> = {}): Person =>
  ({ status: "ok", attendee: ava, uno_q: null, team: { members: [{ attendee_id: "p1", name: "Ava Chen", me: true }], sensor_kit: null }, ...over });

describe("hardware desk", () => {
  it("one board per person, one kit per team", () => {
    expect(canTake(person(), "uno_q")).toBe(true);
    expect(canTake(person({ uno_q: { loan_id: "l1", item_number: "U-1" } }), "uno_q")).toBe(false);
    expect(canTake(person({ uno_q: { loan_id: "l1", item_number: "U-1" } }), "sensor_kit")).toBe(true);
    expect(canTake(person({ team: { members: [], sensor_kit: { loan_id: "l2", item_number: "S-1", holder: "Ivy Park" } } }), "sensor_kit")).toBe(false);
    expect(canTake({ status: "not_on_roster", code: "X" }, "uno_q")).toBe(false);
  });

  it("says what happened", () => {
    expect(outcomeText(person(), "uno_q")).toBeNull();
    expect(outcomeText({ status: "not_on_roster", code: "NOPE" }, "uno_q")).toEqual({ tone: "bad", text: "NOPE isn't on the check-in list." });
    expect(outcomeText(person({ status: "checked_out", item_number: "U-9" }), "uno_q")).toEqual({ tone: "good", text: "Uno Q U-9 is out to Ava Chen." });
    expect(outcomeText(person({ status: "item_out", item_number: "S-2", holder: "Jon Reyes" }), "sensor_kit")?.text).toBe("Sensor kit S-2 is already out to Jon Reyes.");
    expect(outcomeText(person({ status: "already_has", uno_q: { loan_id: "l1", item_number: "U-1" } }), "uno_q")?.text).toBe("Ava Chen already has Uno Q U-1.");
    expect(outcomeText(person({ status: "team_has", team: { members: [], sensor_kit: { loan_id: "l2", item_number: "S-1", holder: "Ivy Park" } } }), "sensor_kit")?.text)
      .toBe("This team already has sensor kit S-1 (Ivy Park).");
  });

  it("searches loans by item, name, email, code or teammate", () => {
    const loan: Loan = { loan_id: "l", kind: "sensor_kit", item_number: "S-7", code: "DH27-H001", name: "Ava Chen", email: "ava@example.com", phone: null,
      team: ["Ava Chen", "Ivy Park"], checked_out_at: "2027-01-16T18:00:00Z", returned_at: null };
    for (const q of ["", " s-7 ", "ava", "IVY", "h001", "example.com"]) expect(matchesLoan(loan, q)).toBe(true);
    expect(matchesLoan(loan, "jon")).toBe(false);
    expect(matchesLoan({ ...loan, team: null, email: null }, "ivy")).toBe(false);
  });
});
