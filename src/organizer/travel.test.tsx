import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// A fake Supabase client: records RPCs and answers them from `fake`.
const fake = vi.hoisted(() => ({
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  reply: null as unknown,
  error: null as unknown,
}));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      fake.rpcCalls.push({ fn, args });
      return fake.error ? { data: null, error: fake.error } : { data: fake.reply, error: null };
    },
  },
}));
vi.mock("@/portal/event", () => ({ currentEventId: async () => "event-1" }));

import { TRAVEL_NONE_SENTENCE, fillTravel, travelLine, travelSentence } from "../../supabase/functions/_shared/travel";
import { TRAVEL_REIMBURSEMENT_TIERS } from "@/staff-portal/config";
import { TRAVEL_DISTANCES } from "@/staff-portal/formOptions";
import { DEFAULT_TEMPLATES, PLACEHOLDERS, fillTemplate, varsFor } from "./templates";
import ApplicationsTable from "./ApplicationsTable";
import { TravelAmount, TravelCounter } from "./TravelControls";
import { canBeReimbursed, isEastCoast, suggestTravel, travelCounts, travelFor } from "./travel";
import type { Row, Travel } from "./types";

/** An amount an organizer saved (only those count), next to what was suggested. */
const amount = (effective: number, suggested = effective): Travel => ({ suggested, override: effective, effective });
/** Nothing saved: the suggestion is only a hint, and the amount is $0. */
const unset = (suggested: number): Travel => ({ suggested, override: null, effective: 0 });

let n = 0;
const row = (extra: Partial<Row> = {}): Row =>
  ({
    id: `a${++n}`, applicant_type: "hacker", status: "submitted", decision: null, decision_version: 0, decided_by: null, decided_at: null,
    submitted_at: "2026-11-10T12:00:00-08:00", first_name: "Sam", last_name: "Example", email: "sam@example.edu", phone: null,
    school: "Example University", level_of_study: null, organization: null, heard_about: null, suggested_food: null, suggested_activity: null,
    decision_released_at: null, decision_emailed_at: null, code: null, checkedIn: false, passSentAt: null, waiverSignedAt: null,
    ...extra,
  }) as Row;

const staged = (travel: Travel | null) => row({ decision: "accepted", travel });
const released = (travel: Travel | null) => row({ status: "accepted", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z", code: "DH27-H001", travel });

beforeEach(() => {
  fake.rpcCalls = [];
  fake.reply = null;
  fake.error = null;
});

describe("the suggested amount (a copy of the database's rule, for ?preview)", () => {
  const asked = (travel_distance: string | null, travel_region: string | null = null, extra: Record<string, unknown> = {}) =>
    ({ applicant_type: "hacker" as const, school: "Example University", wants_travel_stipend: true, travel_distance, travel_region, city_of_residence: null, ...extra });

  it("has an amount for every distance on the form", () => {
    expect(TRAVEL_DISTANCES.map(d => suggestTravel(asked(d, "Chicago")))).toEqual([0, 0, 50, 100, 150]);
  });

  it("is $150 over 500 miles from the East Coast and $100 from anywhere else", () => {
    expect(suggestTravel(asked("Over 500 miles", "Boston, MA"))).toBe(150);
    expect(suggestTravel(asked("Over 500 miles", "my parents' house", { city_of_residence: "Philadelphia" }))).toBe(150);
    expect(suggestTravel(asked("Over 500 miles", "Ann Arbor, Michigan"))).toBe(100);
    expect(suggestTravel(asked("Over 500 miles", "home"))).toBe(100);
    // Still in California this far out is the Bay Area amount, even for a city with an East Coast namesake.
    // Where they're traveling from comes before the city they live in.
    expect(suggestTravel(asked("Over 500 miles", "West Lafayette, IN", { city_of_residence: "West Windsor, NJ" }))).toBe(100);
    expect(suggestTravel(asked("Over 500 miles", "West Lafayette, Indiana", { city_of_residence: "Boston" }))).toBe(100);
    expect(suggestTravel(asked("Over 500 miles", "Boston, MA", { city_of_residence: "San Jose" }))).toBe(150);
    expect(suggestTravel(asked("Over 500 miles", "Berkeley, CA"))).toBe(50);
    // The place they name counts for "200–500 miles" too.
    expect(suggestTravel(asked("200–500 miles", "Pittsburgh, Pennsylvania"))).toBe(150);
    expect(suggestTravel(asked("200–500 miles", "Richmond, CA"))).toBe(50);
    expect(suggestTravel(asked("200–500 miles", "Berkeley"))).toBe(50);
    expect(suggestTravel(asked("Over 500 miles", "Richmond, California"))).toBe(50);
    expect(suggestTravel(asked("Over 500 miles", "flying", { city_of_residence: "San Jose" }))).toBe(50);
  });

  it("is $0 for UCSD, for anyone who didn't ask, and for mentors", () => {
    expect(suggestTravel(asked("From outside the US", "Toronto", { school: "UC San Diego" }))).toBe(0);
    expect(suggestTravel(asked("From outside the US", "Toronto", { school: "ucsd" }))).toBe(0);
    expect(suggestTravel(asked("Over 500 miles", "Boston", { wants_travel_stipend: false }))).toBe(0);
    expect(suggestTravel(asked("Over 500 miles", "Boston", { wants_travel_stipend: null }))).toBe(0);
    expect(suggestTravel(asked("Over 500 miles", "Boston", { applicant_type: "mentor" }))).toBe(0);
    expect(suggestTravel(asked(null, "Boston"))).toBe(0);
    expect(canBeReimbursed(asked(null, null, { school: "University of San Diego" }))).toBe(true);
    // Off the list unless an organizer saved an exception above $0 (*_travel_organizer_exception.sql).
    expect(travelFor(asked("Over 500 miles", "Boston", { school: "UC San Diego" }), null)).toBeNull();
    expect(travelFor(asked("Over 500 miles", "Boston", { school: "UC San Diego" }), 0)).toBeNull();
    expect(travelFor(asked("Over 500 miles", "Boston", { school: "UC San Diego" }), 50)).toEqual({ suggested: 0, override: 50, effective: 50 });
    expect(travelFor(asked("Over 500 miles", "Boston", { wants_travel_stipend: false }), 50)).toEqual({ suggested: 0, override: 50, effective: 50 });
    expect(travelFor(asked("Over 500 miles", "Boston", { applicant_type: "mentor" }), 50)).toBeNull();
    expect(travelFor(asked("Over 500 miles", "Boston"), 0)).toEqual({ suggested: 150, override: 0, effective: 0 });
    // Only a saved amount counts: with none, the suggestion is a hint and the amount is $0, as in the database.
    expect(travelFor(asked("Over 500 miles", "Boston"), null)).toEqual({ suggested: 150, override: null, effective: 0 });
    expect(travelFor(asked("Over 500 miles", "Boston"), undefined)).toEqual({ suggested: 150, override: null, effective: 0 });
    expect(travelFor(asked("Over 500 miles", "Boston"), 150)).toEqual({ suggested: 150, override: 150, effective: 150 });
  });

  // The same lists as supabase/tests/travel_reimbursement.test.sql.
  it("recognises the East Coast by state, capital-letter code, or city", () => {
    for (const text of ["Boston, MA", "NYC", "new york city", "Washington, D.C.", "Washington DC", "East Coast", "New England",
      "Newark, NJ", "Pittsburgh", "West Virginia", "Miami, Florida", "Chapel Hill", "Durham NC", "flying from PA", "Georgia Tech, Atlanta"]) {
      expect(isEastCoast(text), text).toBe(true);
    }
    for (const text of ["Seattle, Washington", "Chicago, IL", "Austin, Texas", "Ann Arbor", "Portland", "Columbia, Missouri", "Denver, CO",
      "pa and ma's house", "come pick me up", "Indianapolis", "New Mexico", "Yorkshire", "", "Madison, Wisconsin"]) {
      expect(isEastCoast(text), text).toBe(false);
    }
    expect(isEastCoast(null)).toBe(false);
  });
});

describe("the counter above the Hackers table", () => {
  it("has the caps in config: 19 at $50, 10 at $100, 7 at $150", () => {
    expect(TRAVEL_REIMBURSEMENT_TIERS).toEqual([{ amount: 50, cap: 19 }, { amount: 100, cap: 10 }, { amount: 150, cap: 7 }]);
  });

  it("counts accepted hackers (staged or released) by the amount that counts", () => {
    const rows = [
      staged(amount(50)), released(amount(50, 150)),                         // an override of $50 counts as $50
      staged(amount(100)), released(amount(150)),
      staged(amount(75, 150)), released(amount(400, 100)),                   // custom amounts
      staged(amount(0, 150)), staged(amount(0)), released(null), staged(null), // none, UCSD or didn't ask
      staged(unset(150)), released(unset(50)),                                // nothing saved: the suggestion doesn't count
      row({ travel: amount(150) }),                                           // applied, not accepted
      row({ decision: "waitlisted", travel: amount(150) }),
      row({ status: "accepted", decision: "rejected", travel: amount(150) }), // released as accepted, now picked to reject
      row({ status: "withdrawn", decision: "accepted", travel: amount(150) }),
      row({ status: "draft", travel: amount(150) }),
      { ...released(amount(150)), attendance: { answer: "declined" as const, at: "2026-12-03T17:30:00Z" } }, // said they aren't coming
      { ...released(amount(50)), attendance: { answer: "confirmed" as const, at: "2026-12-03T17:30:00Z" } },
      row({ applicant_type: "mentor", status: "accepted", decision: "accepted", travel: amount(150) }),
      row({ decision: "accepted" }),                                          // amounts not loaded
    ];
    expect(travelCounts(rows)).toEqual({
      tiers: [{ amount: 50, cap: 19, count: 3 }, { amount: 100, cap: 10, count: 1 }, { amount: 150, cap: 7, count: 1 }],
      other: 2,
    });
  });

  it("shows each tier against its cap, and custom amounts as Other", () => {
    const rows = [
      ...Array.from({ length: 7 }, () => staged(amount(50))),
      ...Array.from({ length: 3 }, () => released(amount(100))),
      ...Array.from({ length: 7 }, () => staged(amount(150))),
      staged(amount(75, 50)),
    ];
    render(<TravelCounter rows={rows} />);
    const counter = screen.getByRole("group", { name: "Travel reimbursement for accepted hackers" });
    expect(counter.textContent).toContain("$50: 7 of 19");
    expect(counter.textContent).toContain("$100: 3 of 10");
    expect(counter.textContent).toContain("$150: 7 of 7 (full)");
    expect(counter.textContent).toContain("Other: 1");
    expect(within(counter).getByText("7 of 7").parentElement!.className).toContain("full");
    expect(within(counter).getByText("7 of 19").parentElement!.className).not.toContain("full");
  });

  it("says how far over a tier is", () => {
    render(<TravelCounter rows={Array.from({ length: 9 }, () => staged(amount(150)))} />);
    const tier = screen.getByText("9 of 7").parentElement!;
    expect(tier.textContent).toBe("$150: 9 of 7 (2 over)");
    expect(tier.className).toContain("full");
  });
});

describe("the Hackers table", () => {
  it("filters to one reimbursement amount, with how many are at each in the tab", () => {
    render(<ApplicationsTable kind="hacker" rows={[row({ travel: amount(150) }), row({ travel: amount(150) }), row({ travel: amount(50) }), row({ travel: amount(75) }), row({ school: "UC San Diego", travel: null })]} onChanged={() => {}} />);
    const filter = screen.getByLabelText("Travel reimbursement") as HTMLSelectElement;
    expect([...filter.options].map(o => o.textContent)).toEqual(["All", "$50 (1)", "$100 (0)", "$150 (2)", "Other amount (1)", "None (1)"]);
    expect(document.querySelectorAll("tbody tr")).toHaveLength(5);
    fireEvent.change(filter, { target: { value: "150" } });
    expect(document.querySelectorAll("tbody tr")).toHaveLength(2);
    fireEvent.change(filter, { target: { value: "other" } });
    expect(document.querySelectorAll("tbody tr")).toHaveLength(1);
  });

  const counter = () => screen.queryByRole("group", { name: "Travel reimbursement for accepted hackers" });

  it("shows the counter for every accepted hacker, whatever tab or school filter is showing", () => {
    render(<ApplicationsTable kind="hacker" rows={[staged(amount(50)), released(amount(150)), row({ travel: amount(150) }), row({ school: "UC San Diego", travel: null })]} onChanged={() => {}} />);
    expect(counter()!.textContent).toContain("$50: 1 of 19");
    expect(counter()!.textContent).toContain("$150: 1 of 7");
    fireEvent.click(screen.getByRole("button", { name: "UCSD" }));
    expect(counter()!.textContent).toContain("$50: 1 of 19");
  });

  it("has no counter on the mentors and judges table, or when the amounts couldn't be loaded", () => {
    const { unmount } = render(<ApplicationsTable kind="staff" rows={[row({ applicant_type: "mentor", travel: null })]} onChanged={() => {}} />);
    expect(counter()).toBeNull();
    unmount();
    render(<ApplicationsTable kind="hacker" rows={[row({ decision: "accepted" })]} onChanged={() => {}} />);
    expect(counter()).toBeNull();
  });
});

describe("the drawer's amount dropdown", () => {
  const select = () => screen.getByLabelText("Most they can be reimbursed for travel") as HTMLSelectElement;

  it("starts on None with nothing saved, marks the suggestion, and offers the three tiers and a custom amount", () => {
    render(<TravelAmount eventId="event-1" row={row({ travel: unset(100) })} onChanged={() => {}} />);
    expect(select().value).toBe("0");
    expect([...select().options].map(o => o.textContent)).toEqual(["None", "$50", "$100 (suggested)", "$150", "Custom amount…"]);
    expect(screen.queryByLabelText("Custom amount in dollars")).toBeNull();
  });

  it("starts on a saved amount, the suggested one included", () => {
    render(<TravelAmount eventId="event-1" row={row({ travel: amount(100) })} onChanged={() => {}} />);
    expect(select().value).toBe("100");
    expect(select().selectedOptions[0].textContent).toBe("$100 (suggested)");
  });

  it("has no explaining sentences under it", () => {
    for (const travel of [unset(100), amount(100), amount(0, 100), amount(75, 100)]) {
      const { unmount } = render(<TravelAmount eventId="event-1" row={row({ travel })} onChanged={() => {}} />);
      expect(screen.getByRole("status").textContent).toBe("");
      expect(document.body.textContent).not.toMatch(/Suggested from|acceptance email|Set by an organizer/);
      unmount();
    }
  });

  it("is offered at None for a hacker off the list (UCSD, or didn't ask), so an organizer can make an exception", () => {
    render(<TravelAmount eventId="event-1" row={row({ school: "UC San Diego", travel: null })} onChanged={() => {}} />);
    expect(select().value).toBe("0");
    expect([...select().options].map(o => o.textContent)).toEqual(["None (suggested)", "$50", "$100", "$150", "Custom amount…"]);
  });

  it("saves an exception like any other amount", async () => {
    const onChanged = vi.fn();
    fake.reply = { id: "ucsd-1", suggested: 0, override: 50, effective: 50 };
    render(<TravelAmount eventId="event-1" row={row({ id: "ucsd-1", school: "UC San Diego", travel: null })} onChanged={onChanged} />);
    fireEvent.change(select(), { target: { value: "50" } });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(fake.rpcCalls).toEqual([{ fn: "set_travel_reimbursement", args: { p_event_id: "event-1", p_application_id: "ucsd-1", p_amount: 50 } }]);
    expect(select().value).toBe("50");
  });

  it("shows nothing for a mentor or judge, or when the amounts couldn't be loaded", () => {
    const { container, unmount } = render(<TravelAmount eventId="event-1" row={row({ applicant_type: "mentor", travel: null })} onChanged={() => {}} />);
    expect(container.innerHTML).toBe("");
    unmount();
    const again = render(<TravelAmount eventId="event-1" row={row({ travel: undefined })} onChanged={() => {}} />);
    expect(again.container.innerHTML).toBe("");
  });

  it("saves a pick right away, for this event and application", async () => {
    const onChanged = vi.fn();
    const r = row({ travel: amount(100) });
    fake.reply = { id: r.id, suggested: 100, override: 150, effective: 150 };
    render(<TravelAmount eventId="event-1" row={r} onChanged={onChanged} />);
    fireEvent.change(select(), { target: { value: "150" } });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(fake.rpcCalls).toEqual([{ fn: "set_travel_reimbursement", args: { p_event_id: "event-1", p_application_id: r.id, p_amount: 150 } }]);
    expect(select().value).toBe("150");
  });

  it("saves None as $0", async () => {
    const r = row({ travel: amount(100) });
    fake.reply = { id: r.id, suggested: 100, override: 0, effective: 0 };
    render(<TravelAmount eventId="event-1" row={r} onChanged={() => {}} />);
    fireEvent.change(select(), { target: { value: "0" } });
    await waitFor(() => expect(select().value).toBe("0"));
    expect(fake.rpcCalls[0].args.p_amount).toBe(0);
  });

  it("picking the suggested amount saves that amount, never 'no amount'", async () => {
    for (const travel of [amount(50, 100), unset(100)]) {
      fake.rpcCalls = [];
      const r = row({ travel });
      fake.reply = { id: r.id, suggested: 100, override: 100, effective: 100 };
      const { unmount } = render(<TravelAmount eventId="event-1" row={r} onChanged={() => {}} />);
      fireEvent.change(select(), { target: { value: "100" } });
      await waitFor(() => expect(select().value).toBe("100"));
      expect(fake.rpcCalls).toEqual([{ fn: "set_travel_reimbursement", args: { p_event_id: "event-1", p_application_id: r.id, p_amount: 100 } }]);
      unmount();
    }
  });

  it("takes a custom whole-dollar amount, and refuses anything else", async () => {
    const r = row({ travel: amount(100) });
    render(<TravelAmount eventId="event-1" row={r} onChanged={() => {}} />);
    fireEvent.change(select(), { target: { value: "custom" } });
    expect(fake.rpcCalls).toEqual([]);
    const input = screen.getByLabelText("Custom amount in dollars");
    for (const bad of ["12.50", "-5", "lots", "5000"]) {
      fireEvent.change(input, { target: { value: bad } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(screen.getByRole("alert").textContent).toContain("whole number of dollars from 0 to 1000");
    }
    expect(fake.rpcCalls).toEqual([]);
    fake.reply = { id: r.id, suggested: 100, override: 75, effective: 75 };
    fireEvent.change(input, { target: { value: "75" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fake.rpcCalls).toHaveLength(1));
    expect(fake.rpcCalls[0].args.p_amount).toBe(75);
    await waitFor(() => expect((screen.getByLabelText("Custom amount in dollars") as HTMLInputElement).value).toBe("75"));
    expect(select().value).toBe("custom");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens on Custom with the amount for a saved custom amount", () => {
    render(<TravelAmount eventId="event-1" row={row({ travel: amount(75, 100) })} onChanged={() => {}} />);
    expect(select().value).toBe("custom");
    expect((screen.getByLabelText("Custom amount in dollars") as HTMLInputElement).value).toBe("75");
  });

  it("says so when the save is refused, and keeps the old amount", async () => {
    fake.error = { message: "Not authorized", code: "P0001" };
    render(<TravelAmount eventId="event-1" row={row({ travel: amount(100) })} onChanged={() => {}} />);
    fireEvent.change(select(), { target: { value: "150" } });
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't save the amount");
    expect(select().value).toBe("100");
  });

  it("warns that a change won't reach someone already emailed", () => {
    const r = released(amount(100));
    render(<TravelAmount eventId="event-1" row={{ ...r, decision_emailed_at: "2026-12-01T00:01:00Z" }} onChanged={() => {}} />);
    expect(screen.getByRole("status").textContent).toContain("Already emailed");
    expect(screen.getByRole("button", { name: "About changing this amount" })).toBeInTheDocument();
    expect(document.body.textContent).toContain("a change here isn't sent to them");
  });
});

describe("the {{travel}} placeholder", () => {
  it("is offered, and in the accepted hackers' default email only", () => {
    expect(PLACEHOLDERS).toContain("travel");
    expect(Object.entries(DEFAULT_TEMPLATES).filter(([, t]) => /\{\{travel\}\}/.test(t.subject + t.body)).map(([k]) => k)).toEqual(["accepted:hacker"]);
  });

  it("becomes the sentence for an accepted hacker with an amount", () => {
    expect(travelSentence(100)).toBe("You're eligible for up to $100 in travel reimbursement. To receive it, you need to submit a project at DataHacks. Please keep your travel receipts, and we'll follow up with how to claim it.");
    const filled = fillTemplate(DEFAULT_TEMPLATES["accepted:hacker"].body, varsFor(released(amount(150, 100))));
    expect(filled).toContain("https://datahacks.ds3ucsd.com/portal\n\nYou're eligible for up to $150 in travel reimbursement. To receive it, you need to submit a project at DataHacks. Please keep your travel receipts, and we'll follow up with how to claim it.\n\nYour check-in pass will arrive");
    expect(filled).not.toContain("{{");
  });

  it("leaves no blank paragraph for someone who never asked", () => {
    for (const r of [released(null), released(undefined as unknown as null)]) {
      const filled = fillTemplate(DEFAULT_TEMPLATES["accepted:hacker"].body, varsFor(r));
      expect(filled).toContain("https://datahacks.ds3ucsd.com/portal\n\nYour check-in pass will arrive");
      expect(filled).not.toMatch(/\n\n\n/);
      expect(filled).not.toContain("reimbursement");
    }
  });

  it("tells someone who asked and gets nothing that there is none", () => {
    expect(TRAVEL_NONE_SENTENCE).toBe("We received many competitive applications this year, and unfortunately we aren't able to offer you travel reimbursement. We'd still love to see you at DataHacks.");
    // Nothing saved for someone who asked is $0: the suggestion is never promised.
    const notSet = fillTemplate(DEFAULT_TEMPLATES["accepted:hacker"].body, varsFor(released(unset(150))));
    expect(notSet).toContain(TRAVEL_NONE_SENTENCE);
    expect(notSet).not.toContain("eligible for up to");
    expect(travelLine(null)).toBe("");
    expect(travelLine(100)).toBe(travelSentence(100));
    expect(travelLine(0)).toBe(TRAVEL_NONE_SENTENCE);
    const filled = fillTemplate(DEFAULT_TEMPLATES["accepted:hacker"].body, varsFor(released(amount(0, 100))));
    expect(filled).toContain(`https://datahacks.ds3ucsd.com/portal\n\n${TRAVEL_NONE_SENTENCE}\n\nYour check-in pass will arrive`);
    expect(filled).not.toContain("eligible for up to");
  });

  it("is empty for anyone who isn't a released, accepted hacker", () => {
    expect(varsFor(staged(amount(100))).travel).toBe("");
    expect(varsFor(row({ status: "waitlisted", travel: amount(100) })).travel).toBe("");
    expect(varsFor(row({ applicant_type: "mentor", status: "accepted", travel: amount(100) })).travel).toBe("");
    expect(varsFor(released(amount(100))).travel).toContain("up to $100");
  });

  it("closes up around an empty placeholder wherever it sits", () => {
    expect(fillTravel("a\n\n{{travel}}\n\nb", "")).toBe("a\n\nb");
    expect(fillTravel("a\n\n{{ travel }}", "")).toBe("a");
    expect(fillTravel("{{travel}}\n\nb", "")).toBe("b");
    expect(fillTravel("a\n{{travel}}\nb", "")).toBe("a\nb");
    expect(fillTravel("a\r\n\r\n{{travel}}\r\n\r\nb", "")).toBe("a\r\n\r\nb");
    expect(fillTravel("See you there. {{travel}} Bye.", "")).toBe("See you there. Bye.");
    expect(fillTravel("a\n\n{{travel}}\n\nb", "S.")).toBe("a\n\nS.\n\nb");
    expect(fillTravel("no placeholder\n\n\nhere", "")).toBe("no placeholder\n\n\nhere");
    expect(travelSentence(0)).toBe("");
    expect(travelSentence(-50)).toBe("");
    expect(travelSentence(12.5)).toBe("");
  });
});
