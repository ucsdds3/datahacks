import { describe, expect, it, vi } from "vitest";
import {
  HEADERS, applyPatches, counter, logisticsFromResponse, matchResponses, nameKey, patchPath, phone, planPatches,
  rollbackPatch, teamMatching, timestampValue, verifyApplied,
} from "./dh27-form-logistics-plan.mjs";

// Made-up people only: this repo is public.
const ID = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const blank = {
  applicant_type: "hacker", logistics_source: null,
  emergency_contact_name: null, emergency_contact_phone: null, emergency_contact_relation: null,
  dietary_restrictions: null, shirt_size: null, overnight_stay: null, team_matching: null,
};
const app = (n, first, last, more = {}) => ({ id: ID(n), email: `${first}.${last}@example.com`.toLowerCase(), first_name: first, last_name: last, ...blank, ...more });
const response = (email, first, last, more = {}) => ({
  [HEADERS.timestamp]: "11/20/2026 10:00:00", [HEADERS.email]: email, [HEADERS.first]: first, [HEADERS.last]: last,
  [HEADERS.ecName]: "Pat Example", [HEADERS.ecPhone]: "(858) 555-0100", [HEADERS.ecRelation]: "Parent",
  [HEADERS.shirt]: "M", [HEADERS.overnight]: "Maybe", [HEADERS.team]: "Yes, I'm looking for a team",
  [HEADERS.dietary]: "Peanuts", ...more,
});
const FULL = {
  emergency_contact_name: "Pat Example", emergency_contact_phone: "(858) 555-0100", emergency_contact_relation: "Parent",
  dietary_restrictions: "Peanuts", shirt_size: "M", overnight_stay: "maybe", team_matching: "looking_for_team",
};
const run = (responses, applications, opts = { includeName: true }) => {
  const { count, bump } = counter();
  const { matched, skipped } = matchResponses(responses, applications, opts, bump);
  return { matched, skipped, patches: planPatches(matched, bump), count };
};

describe("phone", () => {
  it.each([
    ["8585550100", "(858) 555-0100"], ["(858) 555-0100", "(858) 555-0100"], ["858-555-0100", "(858) 555-0100"],
    ["858.555.0100", "(858) 555-0100"], ["+1 858 555 0100", "(858) 555-0100"], ["1 (858) 555-0100", "(858) 555-0100"],
    ["8585550100.0", "(858) 555-0100"], ["+44 7700 900123", "+447700900123"], ["+91-98765-55501", "+919876555501"],
    ["0044 7700 900123", "+447700900123"], ["(+91) 98765 55501", "+919876555501"],
  ])("%s -> %s", (raw, value) => expect(phone(raw)).toEqual({ value, unmapped: false }));

  it.each([
    "07700 900123",              // abroad, no country code: 11 digits not starting with 1
    "0770 090 0123",             // 10 digits but no US area code starts with 0
    "1585550100",                // ... or with 1
    "919876555501",              // 12 digits with no +: could be anything
    "858-555-0100 / 858-555-0101", "858-555-0100 or 0101", "call my mom", "555-0100", "+1 858 555 01",
    "(858) +555 0100",
  ])("%s is left blank and reported", (raw) => expect(phone(raw)).toEqual({ value: null, unmapped: true }));

  it("blank is just blank", () => expect(phone("  ")).toEqual({ value: null, unmapped: false }));
});

describe("mapping the form's answers", () => {
  it("maps every question to its column's allowed value", () => {
    expect(logisticsFromResponse(response("a@example.com", "A", "B"))).toEqual({ values: FULL, unmapped: [] });
  });

  it("takes the form's three team answers and nothing else", () => {
    expect(teamMatching("Yes, I'm looking for a team").value).toBe("looking_for_team");
    expect(teamMatching("Yes, I’m looking for a team").value).toBe("looking_for_team");
    expect(teamMatching("Yes, my team is looking for more members").value).toBe("team_needs_members");
    expect(teamMatching("No, my team is set").value).toBe("have_full_team");
    expect(teamMatching("Not sure yet")).toEqual({ value: null, unmapped: true });
  });

  it("leaves an answer it can't map blank and says which", () => {
    const r = logisticsFromResponse(response("a@example.com", "A", "B", {
      [HEADERS.shirt]: "Youth L", [HEADERS.overnight]: "Depends", [HEADERS.ecPhone]: "ask me", [HEADERS.dietary]: "None",
    }));
    expect(r.values).toEqual({ emergency_contact_name: "Pat Example", emergency_contact_relation: "Parent", team_matching: "looking_for_team" });
    expect(r.unmapped.sort()).toEqual(["emergency_contact_phone", "overnight_stay", "shirt_size"]);
  });
});

describe("matchResponses", () => {
  it("matches by email whatever the case or spacing", () => {
    const { matched } = run([response(" Sam.Lee@Example.com ", "Sam", "Lee")], [app(1, "Sam", "Lee")]);
    expect(matched.map(m => [m.app.id, m.how])).toEqual([[ID(1), "email"]]);
  });

  it("matches by email even when the names differ", () => {
    const { matched } = run([response("sam.lee@example.com", "Samuel", "L")], [app(1, "Sam", "Lee")]);
    expect(matched[0].how).toBe("email");
  });

  it("falls back to the name only when exactly one application has it", () => {
    const apps = [app(1, "Sam", "Lee"), app(2, "Ana", "Diaz"), app(3, "Ana", "Diaz", { email: "ana2@example.com" })];
    const { matched, skipped } = run([
      response("sam.lee@gmial.example.com", "sam", " LEE"),   // typo'd address, one Sam Lee
      response("ana@other.example.com", "Ana", "Diaz"),       // two Ana Diaz: can't tell
      response("not an email", "Kai", "Nobody"),              // nobody by that name
    ], apps);
    expect(matched.map(m => [m.app.id, m.how])).toEqual([[ID(1), "name"]]);
    expect(skipped.map(s => [s.rowNumber, s.reason])).toEqual([
      [3, "email not found and more than one application has this name"],
      [4, "no application with this email or name"],
    ]);
  });

  it("doesn't use name matches unless asked", () => {
    const { matched, skipped } = run([response("other@example.com", "Sam", "Lee")], [app(1, "Sam", "Lee")], { includeName: false });
    expect(matched).toEqual([]);
    expect(skipped[0].reason).toMatch(/--include-name-matches/);
  });

  it("is for hackers only", () => {
    const apps = [app(1, "Sam", "Lee", { applicant_type: "mentor" }), app(2, "Ana", "Diaz", { applicant_type: "judge" })];
    const { matched, skipped } = run([response("sam.lee@example.com", "Sam", "Lee"), response("x@example.com", "Ana", "Diaz")], apps);
    expect(matched).toEqual([]);
    expect(skipped.map(s => s.reason)).toEqual([
      "email belongs to a mentor or judge application, not a hacker's",
      "email not found and the one application with this name isn't a hacker's",
    ]);
  });

  it("a mentor with the same name makes a name match ambiguous", () => {
    const apps = [app(1, "Sam", "Lee"), app(2, "Sam", "Lee", { applicant_type: "mentor", email: "sl@example.com" })];
    expect(run([response("other@example.com", "Sam", "Lee")], apps).matched).toEqual([]);
  });

  it("ignores accents and punctuation in names", () => {
    expect(nameKey("José", "O’Neil-Smith")).toBe(nameKey("jose ", "ONeil Smith"));
  });

  it("keeps each person's latest response", () => {
    const { matched, count } = run([
      response("sam.lee@example.com", "Sam", "Lee", { [HEADERS.timestamp]: "11/19/2026 9:05:00", [HEADERS.shirt]: "S" }),
      response("ana.diaz@example.com", "Ana", "Diaz"),
      response("SAM.LEE@example.com", "Sam", "Lee", { [HEADERS.timestamp]: "12/1/2026 18:30:00", [HEADERS.shirt]: "L" }),
      response("sam.lee@example.com", "Sam", "Lee", { [HEADERS.timestamp]: "11/25/2026 9:05:00", [HEADERS.shirt]: "XL" }),
    ], [app(1, "Sam", "Lee"), app(2, "Ana", "Diaz")]);
    expect(matched).toHaveLength(2);
    const sam = matched.find(m => m.app.id === ID(1));
    expect([sam.rowNumber, sam.row[HEADERS.shirt], sam.superseded]).toEqual([4, "L", 2]);
    expect(count["earlier responses replaced by the same person's latest"]).toBe(2);
  });

  it("treats a second answer from a mistyped address as the same person", () => {
    const { matched } = run([
      response("sam.lee@example.com", "Sam", "Lee", { [HEADERS.timestamp]: "11/19/2026 9:00:00", [HEADERS.shirt]: "S" }),
      response("sam.lee@exmaple.com", "Sam", "Lee", { [HEADERS.timestamp]: "11/19/2026 9:10:00", [HEADERS.shirt]: "M" }),
    ], [app(1, "Sam", "Lee")]);
    expect(matched).toHaveLength(1);
    expect([matched[0].how, matched[0].row[HEADERS.shirt], matched[0].emails]).toEqual(["name", "M", ["sam.lee@example.com", "sam.lee@exmaple.com"]]);
  });

  it("reads the sheet's timestamps in order, across months and years", () => {
    expect(timestampValue("12/1/2026 18:30:00")).toBeGreaterThan(timestampValue("11/25/2026 9:05:00"));
    expect(timestampValue("1/2/2027 0:00:01")).toBeGreaterThan(timestampValue("12/31/2026 23:59:59"));
    expect(timestampValue("yesterday")).toBeNaN();
  });
});

describe("planPatches", () => {
  it("fills a blank application and marks where it came from", () => {
    const { patches, count } = run([response("sam.lee@example.com", "Sam", "Lee")], [app(1, "Sam", "Lee")]);
    expect(patches).toEqual([{
      id: ID(1), how: "email",
      before: { ...Object.fromEntries(Object.keys(FULL).map(c => [c, null])), logistics_source: null },
      after: { ...FULL, logistics_source: "dh27_form" },
    }]);
    expect(count["applications to change"]).toBe(1);
    expect(count["fields to fill"]).toBe(7);
  });

  it("never overwrites: a DH26-imported row keeps its values and source, gets its blanks, and conflicts are counted", () => {
    const now = app(1, "Sam", "Lee", {
      logistics_source: "dh26_import", emergency_contact_name: "pat example", emergency_contact_phone: "(858) 555-0199",
      emergency_contact_relation: "Parent", shirt_size: "L",
    });
    const { patches, count } = run([response("sam.lee@example.com", "Sam", "Lee")], [now]);
    expect(patches).toEqual([{
      id: ID(1), how: "email",
      before: { dietary_restrictions: null, overnight_stay: null, team_matching: null },
      after: { dietary_restrictions: "Peanuts", overnight_stay: "maybe", team_matching: "looking_for_team" },
    }]);
    expect(count["conflict shirt_size (portal value kept)"]).toBe(1);
    expect(count["conflict emergency_contact_phone (portal value kept)"]).toBe(1);
    expect(count["conflict emergency_contact_name (portal value kept)"]).toBeUndefined();   // same name, different case
    expect(count["applications with at least one conflict"]).toBe(1);
  });

  it("doesn't attach the form's phone to a different emergency contact already in the portal", () => {
    const now = app(1, "Sam", "Lee", { logistics_source: "dh26_import", emergency_contact_name: "Robin Sample", shirt_size: "M" });
    const { patches, count } = run([response("sam.lee@example.com", "Sam", "Lee")], [now]);
    expect(patches[0].after).toEqual({ dietary_restrictions: "Peanuts", overnight_stay: "maybe", team_matching: "looking_for_team" });
    expect(count["left blank: emergency_contact_phone (portal names a different emergency contact)"]).toBe(1);
  });

  it("leaves alone anyone who answered in the portal, and a row an earlier run filled", () => {
    const { patches, count } = run(
      [response("sam.lee@example.com", "Sam", "Lee"), response("ana.diaz@example.com", "Ana", "Diaz")],
      [app(1, "Sam", "Lee", { ...FULL, dietary_restrictions: null, shirt_size: "XL", logistics_source: "applicant" }),
        app(2, "Ana", "Diaz", { ...FULL, logistics_source: "dh27_form" })],
    );
    expect(patches).toEqual([]);
    expect(count["no change: answered in the portal"]).toBe(1);
    expect(count["note: answered in the portal with no dietary restrictions, form names one"]).toBe(1);
    expect(count["conflict shirt_size (portal value kept)"]).toBe(1);
    expect(count["no change: already imported from this form"]).toBe(1);
  });

  it("writes nothing for a field it couldn't map", () => {
    const { patches, count } = run(
      [response("sam.lee@example.com", "Sam", "Lee", { [HEADERS.ecPhone]: "07700 900123", [HEADERS.dietary]: "" })], [app(1, "Sam", "Lee")]);
    expect(Object.keys(patches[0].after).sort()).toEqual(
      ["emergency_contact_name", "emergency_contact_relation", "logistics_source", "overnight_stay", "shirt_size", "team_matching"]);
    expect(count["unmapped emergency_contact_phone (left blank)"]).toBe(1);
  });

  it("only ever plans event-detail columns", () => {
    const allowed = new Set([...Object.keys(FULL), "logistics_source"]);
    const { patches } = run([response("sam.lee@example.com", "Sam", "Lee")], [app(1, "Sam", "Lee", { status: "submitted", decision: "accepted" })]);
    for (const p of patches) for (const col of [...Object.keys(p.after), ...Object.keys(p.before)]) expect(allowed.has(col)).toBe(true);
  });
});

describe("writing and undoing", () => {
  const patch = { id: ID(1), before: { shirt_size: null, logistics_source: null }, after: { shirt_size: "M", logistics_source: "dh27_form" } };
  const topUp = { id: ID(2), before: { overnight_stay: null }, after: { overnight_stay: "yes" } };

  it("re-checks at write time that the columns are still blank and the source unchanged", () => {
    expect(patchPath(patch, null)).toBe(`/rest/v1/applications?id=eq.${ID(1)}&shirt_size=is.null&logistics_source=is.null&select=id`);
    expect(patchPath(topUp, "dh26_import")).toBe(`/rest/v1/applications?id=eq.${ID(2)}&overnight_stay=is.null&logistics_source=eq.dh26_import&select=id`);
  });

  it("counts a write only when exactly one row comes back, and carries on after a failure", async () => {
    const call = vi.fn()
      .mockResolvedValueOnce([])                      // changed since it was read
      .mockRejectedValueOnce(new Error("HTTP 400"))   // refused
      .mockResolvedValueOnce([{ id: ID(3) }]);
    const { count, bump } = counter();
    const result = await applyPatches([patch, topUp, { ...patch, id: ID(3) }], () => null, call, bump);
    expect(result).toEqual({ done: [ID(3)], failed: [ID(1), ID(2)] });
    expect(call.mock.calls[2][1]).toEqual({ method: "PATCH", body: patch.after, prefer: "return=representation" });
    expect(count).toEqual({ "applications changed": 1, "failed: not changed": 2 });
  });

  it("verifies by reading back", () => {
    expect(verifyApplied([patch, topUp], [
      { id: ID(1), shirt_size: "M", logistics_source: "dh27_form" }, { id: ID(2), overnight_stay: "no" },
    ])).toEqual([ID(2)]);
  });

  it("rolls back exactly what it wrote", () => {
    const full = { id: ID(1), before: { shirt_size: null, emergency_contact_name: null, logistics_source: null },
      after: { shirt_size: "M", emergency_contact_name: "Pat O'Example, Jr.", logistics_source: "dh27_form" } };
    expect(rollbackPatch(full, { ...full.after })).toEqual({
      path: `/rest/v1/applications?id=eq.${ID(1)}&shirt_size=eq.M&emergency_contact_name=eq.Pat%20O'Example%2C%20Jr.&logistics_source=eq.dh27_form&select=id`,
      body: { shirt_size: null, emergency_contact_name: null, logistics_source: null },
    });
  });

  it("on rollback keeps a value someone changed since, and then keeps the source too", () => {
    const { count, bump } = counter();
    const undo = rollbackPatch(patch, { shirt_size: "L", logistics_source: "applicant" }, bump);
    expect(undo).toBeNull();
    expect(count["kept: shirt_size changed since the import"]).toBe(1);
    const partial = { id: ID(1), before: { shirt_size: null, overnight_stay: null, logistics_source: null },
      after: { shirt_size: "M", overnight_stay: "yes", logistics_source: "dh27_form" } };
    expect(rollbackPatch(partial, { shirt_size: "L", overnight_stay: "yes", logistics_source: "dh27_form" }).body).toEqual({ overnight_stay: null });
  });

  it("rolls back a top-up without touching the DH26 source", () => {
    expect(rollbackPatch(topUp, { overnight_stay: "yes", logistics_source: "dh26_import" }).body).toEqual({ overnight_stay: null });
  });
});
