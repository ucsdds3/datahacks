import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The "Released" filter on the console's tables: everyone, only decisions
// already released, or only staged ones (the tab's "N not released").
const staged = vi.hoisted(() => [] as { ids: string[]; decision: string | null }[]);
vi.mock("./data", () => ({
  stageDecision: async (items: { id: string }[], decision: string | null) => {
    staged.push({ ids: items.map(i => i.id), decision });
    return { updated: items.map(i => ({ id: i.id, version: 1 })), conflicts: [], drafts: [], missing: [] };
  },
  stageProblems: () => null,
  useEventId: () => ({ data: "event-1" }),
  useApplication: () => ({ data: undefined, isPending: false, isError: false }),
}));
const csv = vi.hoisted(() => ({ files: [] as { name: string; rows: unknown[][] }[] }));
vi.mock("./csv", async importOriginal => ({
  ...(await importOriginal<object>()),
  downloadCsv: (name: string, rows: unknown[][]) => csv.files.push({ name, rows }),
}));
vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));
vi.mock("@/portal/event", () => ({ currentEventId: async () => "event-1" }));

import ApplicationsTable from "./ApplicationsTable";
import { isStaged, type Row } from "./types";

const RELEASED_AT = "2026-12-01T00:00:00Z";
let phone = 100;
const row = (id: string, status: string, decision: string | null, extra: Partial<Row> = {}) =>
  ({
    id, status, decision, decision_version: 1, decided_by: null, decided_at: null,
    decision_released_at: decision !== null && decision === status ? RELEASED_AT : null, decision_emailed_at: null,
    code: status === "accepted" ? `DH27-${id}` : null, passSentAt: null, checkedIn: false, waiverSignedAt: null,
    first_name: id, last_name: "Test", email: `${id}@example.com`, phone: `858-555-0${++phone}`,
    applicant_type: "hacker", submitted_at: "2026-11-20T00:00:00Z", school: "Example University",
    level_of_study: null, organization: null, heard_about: null, suggested_food: null, suggested_activity: null,
    ...extra,
  }) as unknown as Row;

const rows = [
  // Accepted tab: two released, two not (one new, one moving from the waitlist).
  row("ana", "accepted", "accepted"),
  row("ben", "accepted", "accepted", { school: "UC San Diego" }),
  row("cal", "submitted", "accepted"),
  row("dot", "waitlisted", "accepted", { school: "UC San Diego" }),
  // Waitlisted tab: one released, one not.
  row("eli", "waitlisted", "waitlisted"),
  row("fox", "submitted", "waitlisted"),
  // Rejected tab: one released, one released as accepted and now picked to reject.
  row("gus", "rejected", "rejected"),
  row("hal", "accepted", "rejected"),
  // Applied, a draft and a withdrawn application: never staged.
  row("ivy", "submitted", null),
  row("jo", "draft", null, { submitted_at: null }),
  row("kit", "withdrawn", "accepted"),
];

const filter = () => screen.queryByRole("combobox", { name: "Released" }) as HTMLSelectElement | null;
const pick = (value: string) => fireEvent.change(filter()!, { target: { value } });
const openTab = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));
const names = () => screen.queryAllByRole("row").slice(1).map(r => within(r).getAllByRole("cell")[1].textContent);

beforeEach(() => {
  staged.length = 0;
  csv.files.length = 0;
});

describe("the Released filter", () => {
  it("is on the decision tabs only, with All, Released and Not released", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    expect(filter()).toBeNull();
    for (const tab of [/^Accepted/, /^Waitlisted/, /^Rejected/]) {
      openTab(tab);
      expect([...filter()!.options].map(o => o.textContent)).toEqual(["All", "Released", "Not released"]);
    }
    for (const tab of [/^Applied/, /^Drafts/, /^Withdrawn/]) {
      openTab(tab);
      expect(filter()).toBeNull();
    }
  });

  it("shows only the decisions not released yet: the same people as the tab's count and the row badge", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    openTab(/^Accepted/);
    expect(screen.getByRole("tab", { name: /^Accepted/ }).textContent).toBe("Accepted 4 (2 not released)");
    expect(names()).toEqual(["ana Test", "ben Test", "cal Test", "dot Test"]);

    pick("not-released");
    expect(names()).toEqual(["cal Test", "dot Test"]);
    expect(screen.getAllByText("Not released", { selector: ".og-badge" })).toHaveLength(2);
    expect(rows.filter(r => isStaged(r) && r.decision === "accepted").map(r => r.id)).toEqual(["cal", "dot"]);

    pick("released");
    expect(names()).toEqual(["ana Test", "ben Test"]);
    expect(screen.queryAllByText("Not released", { selector: ".og-badge" })).toHaveLength(0);

    pick("all");
    expect(names()).toHaveLength(4);
  });

  it("keeps its choice across the decision tabs", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    openTab(/^Accepted/);
    pick("not-released");
    openTab(/^Waitlisted/);
    expect(filter()!.value).toBe("not-released");
    expect(names()).toEqual(["fox Test"]);
    openTab(/^Rejected/);
    // Released as accepted, now picked to reject: not released.
    expect(names()).toEqual(["hal Test"]);
    // Not applied where it isn't shown.
    openTab(/^Applied/);
    expect(names()).toEqual(["ivy Test"]);
  });

  it("works with the search and the school toggle", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    openTab(/^Accepted/);
    pick("not-released");
    fireEvent.click(screen.getByRole("button", { name: "UCSD" }));
    expect(names()).toEqual(["dot Test"]);
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search" }), { target: { value: "cal@example.com" } });
    expect(names()).toEqual(["cal Test"]);
    fireEvent.change(screen.getByRole("textbox", { name: "Search" }), { target: { value: "ana" } });
    expect(names()).toEqual([]);
    expect(screen.getByText("Nobody matches that search.")).toBeInTheDocument();
  });

  it("narrows select all and bulk decisions to the rows it shows", async () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    openTab(/^Accepted/);
    pick("not-released");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Waitlist" }));
    await waitFor(() => expect(screen.queryByText(/selected$/)).toBeNull());
    expect(staged).toHaveLength(1);
    expect(staged[0]).toEqual({ ids: ["cal", "dot"], decision: "waitlisted" });
  });

  it("clears the selection when it changes", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    openTab(/^Accepted/);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(screen.getByText("4 selected")).toBeInTheDocument();
    pick("released");
    expect(screen.queryByText(/selected$/)).toBeNull();
  });

  it("narrows the CSV to the rows it shows", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    openTab(/^Accepted/);
    pick("not-released");
    fireEvent.click(screen.getByRole("button", { name: "CSV" }));
    expect(csv.files).toHaveLength(1);
    const [headers, ...body] = csv.files[0].rows;
    const email = (headers as string[]).indexOf("Email");
    expect(body.map(r => r[email])).toEqual(["cal@example.com", "dot@example.com"]);
  });

  it("is on the mentors and judges table too", () => {
    const staff = [
      row("lea", "accepted", "accepted", { applicant_type: "mentor" }),
      row("max", "submitted", "accepted", { applicant_type: "judge" }),
    ];
    render(<ApplicationsTable kind="staff" rows={staff} onChanged={() => {}} />);
    openTab(/^Accepted/);
    pick("not-released");
    expect(names()).toEqual(["max Test"]);
    pick("released");
    expect(names()).toEqual(["lea Test"]);
  });
});
