import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Accepted people's answers to "Are you coming?" (the portal's AttendanceCard)
// in the console's tables: the "Coming?" column, the Accepted tab's counts and
// filter, the CSV, and one application's drawer.
const csv = vi.hoisted(() => ({ files: [] as { name: string; rows: unknown[][] }[] }));
vi.mock("./csv", async importOriginal => ({
  ...(await importOriginal<object>()),
  downloadCsv: (name: string, rows: unknown[][]) => csv.files.push({ name, rows }),
}));
vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));
vi.mock("@/portal/event", () => ({ currentEventId: async () => "event-1" }));

import ApplicationsTable from "./ApplicationsTable";
import ApplicationDetail from "./ApplicationDetail";
import { attendanceOf, attendanceTally, type Row } from "./types";

const YES = { answer: "confirmed" as const, at: "2027-01-02T10:00:00Z" };
const NO = { answer: "declined" as const, at: "2027-01-03T11:00:00Z" };
const row = (id: string, extra: Partial<Row> = {}) =>
  ({ id, status: "accepted", decision: "accepted", code: `DH27-${id}`, first_name: id, last_name: "Test", email: `${id}@example.com`, phone: null,
     school: "UC San Diego", level_of_study: null, organization: null, applicant_type: "hacker", checkedIn: false, submitted_at: null,
     attendance: null, ...extra }) as unknown as Row;

const rows = [
  row("ada", { attendance: YES }),
  row("bea", { attendance: NO, school: "UC Irvine" }),
  row("cy"),
  row("dee"),
  // Picked to accept but not released: can't answer yet, so neither counted nor "No answer".
  row("eve", { status: "submitted", code: null }),
  row("fay", { status: "submitted", decision: null, code: null }),
];

const accepted = () => fireEvent.click(screen.getByRole("tab", { name: /Accepted/ }));
const names = () => screen.getAllByRole("row").slice(1).map(r => within(r).getAllByRole("cell")[1].textContent);

beforeEach(() => {
  csv.files.length = 0;
});

describe("attendanceOf and attendanceTally", () => {
  it("say where each hacker stands", () => {
    expect(rows.map(attendanceOf)).toEqual(["confirmed", "declined", "none", "none", null, null]);
    // Unknown (a database from before the answers): nothing, not "No answer".
    expect(attendanceOf({ status: "accepted", attendance: undefined })).toBeNull();
    // An answer stays an answer if the acceptance is later changed and released.
    expect(attendanceOf({ status: "waitlisted", attendance: NO })).toBe("declined");
  });

  it("count only hackers released as accepted", () => {
    expect(attendanceTally(rows)).toEqual({ accepted: 4, confirmed: 1, declined: 1, none: 2 });
    // Released as accepted with a different decision staged: still accepted for them, so still counted.
    expect(attendanceTally([row("gus", { decision: "rejected", attendance: YES })])).toEqual({ accepted: 1, confirmed: 1, declined: 0, none: 0 });
    expect(attendanceTally([])).toEqual({ accepted: 0, confirmed: 0, declined: 0, none: 0 });
  });
});

describe("the hackers table", () => {
  it("shows a Coming? column and, on the Accepted tab, the counts", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    expect(screen.queryByText(/released as accepted/)).toBeNull();
    // Nobody to filter on the Applied tab.
    expect(screen.queryByRole("combobox", { name: "Coming?" })).toBeNull();

    accepted();
    expect(screen.getByText(/released as accepted/).textContent).toBe("Coming? Of 4 released as accepted: 1 confirmed, 1 declined, 2 no answer yet. Deadline: Wednesday, December 23.");
    const headers = screen.getAllByRole("columnheader").map(h => h.textContent);
    expect(headers.indexOf("Coming?")).toBe(headers.indexOf("Waiver") - 1);
    const coming = (name: string) => {
      const r = screen.getAllByRole("row").find(x => within(x).queryByText(`${name} Test`))!;
      return within(r).getAllByRole("cell")[headers.indexOf("Coming?")].textContent;
    };
    expect(coming("ada")).toBe("Confirmed");
    expect(coming("bea")).toBe("Declined");
    expect(coming("cy")).toBe("No answer");
    expect(coming("eve")).toBe("");
  });

  it("filters the Accepted tab by answer", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    accepted();
    const filter = screen.getByRole("combobox", { name: "Coming?" });
    expect(within(filter).getAllByRole("option").map(o => o.textContent)).toEqual(["All", "Confirmed", "Declined", "No answer"]);
    expect(names()).toEqual(["ada Test", "bea Test", "cy Test", "dee Test", "eve Test"]);
    fireEvent.change(filter, { target: { value: "confirmed" } });
    expect(names()).toEqual(["ada Test"]);
    fireEvent.change(filter, { target: { value: "declined" } });
    expect(names()).toEqual(["bea Test"]);
    fireEvent.change(filter, { target: { value: "none" } });
    expect(names()).toEqual(["cy Test", "dee Test"]);

    // Other tabs aren't filtered by it.
    fireEvent.click(screen.getByRole("tab", { name: /Applied/ }));
    expect(names()).toEqual(["fay Test"]);
  });

  it("says so when nobody has that answer", () => {
    render(<ApplicationsTable kind="hacker" rows={rows.filter(r => r.id !== "bea")} onChanged={() => {}} />);
    accepted();
    fireEvent.change(screen.getByRole("combobox", { name: "Coming?" }), { target: { value: "declined" } });
    expect(screen.getByText("Nobody matches that search.")).toBeTruthy();
  });

  it("counts follow the school toggle, like the tabs", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    accepted();
    fireEvent.click(screen.getByRole("button", { name: "UCSD" }));
    expect(screen.getByText(/released as accepted/).textContent).toBe("Coming? Of 3 released as accepted: 1 confirmed, 0 declined, 2 no answer yet. Deadline: Wednesday, December 23.");
  });

  it("puts the answer and when it was given in the CSV", () => {
    render(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    accepted();
    fireEvent.click(screen.getByRole("button", { name: /^CSV/ }));
    const [header, ...body] = csv.files[0].rows as string[][];
    const col = (name: string) => header.indexOf(name);
    const byName = Object.fromEntries(body.map(r => [r[0], r]));
    expect(byName["ada Test"][col("Coming?")]).toBe("Confirmed");
    expect(byName["ada Test"][col("Coming? (answered at)")]).toBe(YES.at);
    expect(byName["bea Test"][col("Coming?")]).toBe("Declined");
    expect(byName["bea Test"][col("Coming? (answered at)")]).toBe(NO.at);
    expect(byName["cy Test"][col("Coming?")]).toBe("No answer");
    expect(byName["cy Test"][col("Coming? (answered at)")]).toBe("");
  });

  it("shows nothing about it when the answers couldn't be loaded", () => {
    render(<ApplicationsTable kind="hacker" rows={rows.map(r => ({ ...r, attendance: undefined }))} onChanged={() => {}} />);
    accepted();
    expect(screen.queryByRole("columnheader", { name: "Coming?" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Coming?" })).toBeNull();
    expect(screen.queryByText(/released as accepted/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^CSV/ }));
    expect(csv.files[0].rows[0]).not.toContain("Coming?");
  });

});

describe("the mentors and judges table", () => {
  const staffRows = rows.map(r => ({ ...r, applicant_type: "judge" }) as Row);

  it("shows their answers too, with counts but no deadline", () => {
    render(<ApplicationsTable kind="staff" rows={staffRows} onChanged={() => {}} />);
    accepted();
    expect(screen.getByText(/released as accepted/).textContent).toBe("Coming? Of 4 released as accepted: 1 confirmed, 1 declined, 2 no answer yet.");
    const headers = screen.getAllByRole("columnheader").map(h => h.textContent);
    expect(headers).toContain("Coming?");
    fireEvent.change(screen.getByRole("combobox", { name: "Coming?" }), { target: { value: "none" } });
    expect(names()).toEqual(["cy Test", "dee Test"]);
  });

  it("shows nothing about it when the answers couldn't be loaded", () => {
    render(<ApplicationsTable kind="staff" rows={staffRows.map(({ attendance: _, ...r }) => r as Row)} onChanged={() => {}} />);
    accepted();
    expect(screen.queryByRole("columnheader", { name: "Coming?" })).toBeNull();
    expect(screen.queryByText(/released as accepted/)).toBeNull();
  });
});

describe("one application's drawer", () => {
  const open = (r: Row) =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ApplicationDetail row={r} onClose={() => {}} onChanged={() => {}} />
      </QueryClientProvider>,
    );

  it("says what they answered and when", () => {
    open(row("bea", { attendance: NO }));
    expect(screen.getByText("Coming?").nextSibling?.textContent).toBe(`Declined (${new Date(NO.at).toLocaleString()})`);
  });

  it("says when an accepted hacker hasn't answered, and nothing for anyone else", () => {
    const first = open(row("cy"));
    expect(screen.getByText("Coming?").nextSibling?.textContent).toBe("No answer");
    first.unmount();
    open(row("fay", { status: "submitted", decision: null, code: null }));
    expect(screen.queryByText("Coming?")).toBeNull();
  });
});
