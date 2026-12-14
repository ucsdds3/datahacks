import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// A fake Supabase client: records RPCs and updates, and answers reads from `fake`.
const fake = vi.hoisted(() => ({
  detail: null as Record<string, unknown> | null,
  hackers: [] as Record<string, unknown>[],
  changes: [] as Record<string, unknown>[],
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
  updates: [] as { values: Record<string, unknown>; eq: [string, unknown][] }[],
  updateError: null as unknown,
}));

vi.mock("@/lib/supabaseClient", () => {
  const chain = () => {
    const call = { select: "", eq: [] as [string, unknown][], update: null as Record<string, unknown> | null, single: false };
    const answer = () => {
      if (call.update) {
        fake.updates.push({ values: call.update, eq: call.eq });
        return fake.updateError ? { data: null, error: fake.updateError } : { data: [{ id: call.eq[0][1] }], error: null };
      }
      if (call.single) return { data: fake.detail, error: null };
      return { data: fake.hackers, error: null };
    };
    const builder = {
      select: (columns: string) => { call.select = columns; return builder; },
      update: (values: Record<string, unknown>) => { call.update = values; return builder; },
      eq: (column: string, value: unknown) => { call.eq.push([column, value]); return builder; },
      order: () => builder,
      range: () => builder,
      maybeSingle: () => { call.single = true; return builder; },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(answer()).then(resolve, reject),
    };
    return builder;
  };
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    fake.rpcCalls.push({ fn, args });
    if (fn === "withdrawals_and_edits") return { data: fake.changes, error: null };
    return { data: { status: "ok" }, error: null };
  };
  return { supabase: { from: chain, rpc } };
});
vi.mock("@/portal/event", () => ({ currentEventId: async () => "event-1" }));
const downloads = vi.hoisted(() => [] as { name: string; rows: unknown[][] }[]);
vi.mock("./csv", async original => ({
  ...(await original<typeof import("./csv")>()),
  downloadCsv: (name: string, rows: unknown[][]) => { downloads.push({ name, rows }); },
}));

import ApplicationDetail from "./ApplicationDetail";
import ApplicationsTable from "./ApplicationsTable";
import { choices, editChanges, editErrorMessage, editFields, stored } from "./applicationEdit";
import { stageProblems } from "./data";
import { LOGISTICS_CSV } from "./logistics";
import { isStaged, unsentDecisionRows, type Application, type Row } from "./types";

const row = (id: string, extra: Partial<Row> = {}) =>
  ({
    id, applicant_type: "hacker", status: "submitted", decision: null, decision_version: 0, decided_by: null, decided_at: null,
    first_name: id, last_name: "Example", email: `${id}@example.com`, phone: "(858) 555-0101", school: "UC San Diego",
    level_of_study: null, organization: null, heard_about: null, suggested_food: null, suggested_activity: null,
    submitted_at: "2026-11-20T00:00:00Z", decision_released_at: null, decision_emailed_at: null,
    code: null, checkedIn: false, passSentAt: null, waiverSignedAt: null, ...extra,
  }) as Row;

const application = (extra: Partial<Application> = {}) =>
  ({
    id: "ana", user_id: "user-1", event_id: "event-1", applicant_type: "hacker", status: "accepted", submitted_at: "2026-11-20T00:00:00Z",
    first_name: "Ana", last_name: "Example", email: "ana@example.com", phone: "(858) 555-0101",
    school: "UC San Diego", level_of_study: "Undergraduate (3+ year: bachelor's)", major: "Data Science", minor: null, graduation_year: "2028",
    organization: null, role_title: null, resume_url: null, linkedin_url: "https://www.linkedin.com/in/example",
    github_url: "https://github.com/example", devpost_url: null, judging_track: null, bio: null,
    emergency_contact_name: "Sam Example", emergency_contact_phone: "(858) 555-0102", emergency_contact_relation: "Parent",
    dietary_restrictions: null, shirt_size: "M", overnight_stay: "yes", team_matching: "looking_for_team", logistics_source: "applicant",
    decision: null, decided_by: null, decided_at: null, decision_version: 0, ...extra,
  }) as Application;

const wrap = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  fake.detail = application();
  fake.hackers = [];
  fake.changes = [];
  fake.rpcCalls.length = 0;
  fake.updates.length = 0;
  fake.updateError = null;
  downloads.length = 0;
});

describe("withdrawn applications in the console", () => {
  const rows = [
    row("ana"),
    row("ben", { status: "accepted", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z" }),
    row("cal", { status: "withdrawn", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z" }),
  ];

  it("have their own Withdrawn tab: not applied or accepted, and never selectable", () => {
    wrap(<ApplicationsTable kind="hacker" rows={rows} onChanged={() => {}} />);
    expect(screen.getByRole("tab", { name: /^Applied 1/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Accepted 1/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /^Withdrawn 1/ }));
    const table = screen.getByRole("table");
    expect(within(table).getByText("Withdrawn")).toHaveClass("og-badge", "withdrawn");
    expect(within(table).queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.getByText(/They aren't decided, released, emailed or sent a pass/)).toBeInTheDocument();
  });

  it("never count as staged or as an unsent decision email, so release and the unsent prompt skip them", () => {
    expect(rows.filter(isStaged).map(r => r.id)).toEqual([]);
    expect(unsentDecisionRows(rows).map(r => r.id)).toEqual(["ben"]);
  });

  it("say why a decision didn't stick", () => {
    expect(stageProblems({ updated: [], conflicts: [], drafts: [], withdrawn: ["w1"], missing: [] }, () => "x"))
      .toBe("1 is withdrawn, so can't get a decision. Restore it first.");
    expect(stageProblems({ updated: [], conflicts: [], drafts: [], withdrawn: ["w1", "w2"], missing: [] }, () => "x"))
      .toBe("2 are withdrawn, so can't get a decision. Restore them first.");
  });
});

describe("withdrawing from the drawer", () => {
  it("asks first, takes an optional reason, and emails nobody", async () => {
    const onChanged = vi.fn();
    wrap(<ApplicationDetail row={row("ana", { status: "accepted", decision: "accepted", code: "DH27-H001" })} onClose={() => {}} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole("button", { name: "Withdraw…" }));
    const confirm = screen.getByRole("group", { name: "Withdraw this application" });
    expect(confirm).toHaveTextContent("Withdraw ana Example's application? They won't be emailed.");
    expect(confirm).toHaveTextContent("They lose their accepted access and their check-in code.");
    expect(fake.rpcCalls.some(c => c.fn === "withdraw_application")).toBe(false);

    fireEvent.change(within(confirm).getByRole("textbox", { name: /Reason/ }), { target: { value: " Asked by email " } });
    fireEvent.click(within(confirm).getByRole("button", { name: "Withdraw application" }));
    expect(await screen.findByText("Withdrawn. Nobody was emailed.")).toBeInTheDocument();
    expect(fake.rpcCalls.filter(c => c.fn === "withdraw_application")).toEqual([
      { fn: "withdraw_application", args: { p_event_id: "event-1", p_application_id: "ana", p_reason: "Asked by email" } },
    ]);
    expect(onChanged).toHaveBeenCalled();
  });

  it("does nothing on Cancel", async () => {
    wrap(<ApplicationDetail row={row("ana")} onClose={() => {}} onChanged={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Withdraw…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Withdraw this application" })).not.toBeInTheDocument();
    expect(fake.rpcCalls.some(c => c.fn === "withdraw_application")).toBe(false);
  });

  it("shows who withdrew it and why, can't decide it, and restores it", async () => {
    fake.changes = [{
      id: "cal", withdrawn_at: "2026-12-03T17:00:00Z", withdrawn_by: "org@example.com", withdraw_reason: "Applied twice",
      withdrawn_from_status: "submitted", edited_at: null, edited_by: null,
    }];
    fake.detail = application({ id: "cal", status: "withdrawn" });
    wrap(<ApplicationDetail row={row("cal", { status: "withdrawn", decision: "accepted" })} onClose={() => {}} onChanged={() => {}} />);
    expect(await screen.findByText(/by org@example\.com/)).toBeInTheDocument();
    expect(screen.getByText("Reason: Applied twice")).toBeInTheDocument();
    expect(screen.getByText("Restoring puts it back as submitted, with no decision released. Nobody is emailed.")).toBeInTheDocument();
    for (const name of ["Accept", "Waitlist", "Reject", "Clear"]) expect(screen.getByRole("button", { name })).toBeDisabled();
    expect(screen.getByText("Withdrawn, so this can't be decided. Restore it first.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(await screen.findByText("Restored. Nobody was emailed.")).toBeInTheDocument();
    expect(fake.rpcCalls.filter(c => c.fn === "restore_application")).toEqual([
      { fn: "restore_application", args: { p_event_id: "event-1", p_application_id: "cal" } },
    ]);
  });
});

describe("editing from the drawer", () => {
  const openEditor = async () => {
    wrap(<ApplicationDetail row={row("ana", { status: "accepted" })} onClose={() => {}} onChanged={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit details" }));
    return screen.getByRole("form", { name: "Edit application" });
  };

  it("saves only what changed, cleaned like the applicant form, to this application at this event", async () => {
    const form = await openEditor();
    fireEvent.change(within(form).getByLabelText("First name"), { target: { value: "  Anya  " } });
    fireEvent.change(within(form).getByLabelText("Phone"), { target: { value: "8585550142" } });
    fireEvent.change(within(form).getByLabelText("T-shirt size"), { target: { value: "L" } });
    fireEvent.change(within(form).getByLabelText(/Dietary restrictions/), { target: { value: "Vegan\n" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("Saved. They weren't emailed.")).toBeInTheDocument();
    expect(fake.updates).toEqual([{
      values: { first_name: "Anya", phone: "(858) 555-0142", dietary_restrictions: "Vegan", shirt_size: "L" },
      eq: [["id", "ana"], ["event_id", "event-1"]],
    }]);
    expect(screen.queryByRole("form", { name: "Edit application" })).not.toBeInTheDocument();
  });

  it("says what's wrong instead of saving", async () => {
    const form = await openEditor();
    fireEvent.change(within(form).getByLabelText("GitHub"), { target: { value: "" } });
    fireEvent.change(within(form).getByLabelText("LinkedIn"), { target: { value: "http://linkedin.com/in/example" } });
    fireEvent.change(within(form).getByLabelText("Emergency contact's phone"), { target: { value: "555" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));

    expect(await within(form).findByText("GitHub can't be empty.")).toBeInTheDocument();
    expect(within(form).getByText("LinkedIn should be a link starting with https://.")).toBeInTheDocument();
    expect(within(form).getByText(/^Emergency contact's phone: Enter a 10-digit phone number/)).toBeInTheDocument();
    expect(within(form).getByLabelText("GitHub")).toHaveAttribute("aria-invalid", "true");
    expect(fake.updates).toEqual([]);
  });

  it("shows the database's refusal", async () => {
    fake.updateError = { code: "23514", message: 'new row for relation "applications" violates check constraint "application_major_check"' };
    const form = await openEditor();
    fireEvent.change(within(form).getByLabelText("Major"), { target: { value: "Math" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Couldn't save: the database doesn't accept that major.");
  });

  it("closes without saving when nothing changed", async () => {
    const form = await openEditor();
    fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Edit application" })).not.toBeInTheDocument());
    expect(fake.updates).toEqual([]);
  });

  it("names who last edited it", async () => {
    fake.changes = [{
      id: "ana", withdrawn_at: null, withdrawn_by: null, withdraw_reason: null, withdrawn_from_status: null,
      edited_at: "2026-12-04T18:00:00Z", edited_by: "org@example.com",
    }];
    wrap(<ApplicationDetail row={row("ana")} onClose={() => {}} onChanged={() => {}} />);
    expect(await screen.findByText(/Details last edited by org@example\.com/)).toBeInTheDocument();
  });
});

describe("what organizers can edit", () => {
  it("is the applicant form's fields for each kind of application, never email, status or decision", () => {
    expect(editFields("hacker")).toEqual([
      "first_name", "last_name", "phone", "school", "major", "level_of_study", "graduation_year", "linkedin_url", "github_url", "devpost_url",
      "emergency_contact_name", "emergency_contact_phone", "emergency_contact_relation",
      "dietary_restrictions", "shirt_size", "overnight_stay", "team_matching",
    ]);
    expect(editFields("mentor")).toEqual(["first_name", "last_name", "phone", "organization", "role_title", "linkedin_url", "bio"]);
    expect(editFields("judge")).toEqual(["first_name", "last_name", "phone", "organization", "role_title", "linkedin_url", "judging_track"]);
    expect(editFields("hybrid")).toEqual(["first_name", "last_name", "phone", "organization", "role_title", "linkedin_url", "judging_track", "bio"]);
    for (const type of ["hacker", "mentor", "judge", "hybrid"] as const) {
      expect(editFields(type)).not.toEqual(expect.arrayContaining(["email"]));
      for (const field of ["email", "user_id", "event_id", "resume_path", "status", "decision"]) expect(editFields(type) as string[]).not.toContain(field);
    }
  });

  it("leaves untouched gaps alone, so an older application can still be fixed", () => {
    const old = application({ shirt_size: null, overnight_stay: null, team_matching: null, emergency_contact_name: null, emergency_contact_phone: null });
    const form = { ...Object.fromEntries(editFields("hacker").map(f => [f, old[f] ?? ""])), phone: "(858) 555-0199" };
    expect(editChanges(old, form)).toEqual({ changes: { phone: "(858) 555-0199" }, problems: {} });
  });

  it("stores what the forms store: one line, trimmed, international phones without spaces, blanks as null", () => {
    expect(stored("first_name", " An\tya ")).toBe("An ya");
    expect(stored("phone", "+44 20 7946 0958")).toBe("+442079460958");
    expect(stored("devpost_url", "  ")).toBeNull();
    expect(stored("dietary_restrictions", "No nuts\nNo shellfish ")).toBe("No nuts\nNo shellfish");
  });

  it("keeps a saved answer the form's list has moved past (an old graduation year)", () => {
    expect(choices("graduation_year", "2019")[0]).toEqual(["2019", "2019"]);
    expect(choices("overnight_stay", "yes")).toEqual([["yes", "Yes"], ["no", "No"], ["maybe", "Maybe"]]);
  });

  it("explains a refusal from the database", () => {
    expect(editErrorMessage({ code: "23514", message: 'violates check constraint "application_emergency_contact_phone_check"' }))
      .toBe("Couldn't save: the database doesn't accept that emergency contact's phone. Check it and try again.");
    expect(editErrorMessage({ code: "42501", message: "Organizers can't change an application's email, account, event, resume, status or decision directly." }))
      .toMatch(/^Couldn't save: Organizers can't change/);
  });
});

describe("hackers CSV", () => {
  it("adds each hacker's event details, in the form's words", async () => {
    fake.hackers = [
      { id: "ana", shirt_size: "M", dietary_restrictions: "Vegan", emergency_contact_name: "Sam Example", emergency_contact_phone: "(858) 555-0102",
        emergency_contact_relation: "Parent", overnight_stay: "maybe", team_matching: "team_needs_members" },
    ];
    wrap(<ApplicationsTable kind="hacker" rows={[row("ana"), row("old")]} onChanged={() => {}} eventId="event-1" />);
    fireEvent.click(screen.getByRole("button", { name: /CSV/ }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    const [header, ana, old] = downloads[0].rows;
    const at = (name: string) => header.indexOf(name);
    expect(header.slice(-LOGISTICS_CSV.length)).toEqual([
      "T-shirt size", "Dietary restrictions", "Emergency contact", "Emergency contact phone", "Emergency contact relationship", "Staying overnight", "Teammates",
    ]);
    expect([ana[at("T-shirt size")], ana[at("Staying overnight")], ana[at("Teammates")], ana[at("Emergency contact phone")]])
      .toEqual(["M", "Maybe", "Yes, my team is looking for more members", "(858) 555-0102"]);
    expect(old.slice(-LOGISTICS_CSV.length).every(v => v === "")).toBe(true);
  });

  it("isn't added for mentors and judges", async () => {
    wrap(<ApplicationsTable kind="staff" rows={[row("men", { applicant_type: "mentor" })]} onChanged={() => {}} eventId="event-1" />);
    fireEvent.click(screen.getByRole("button", { name: /CSV/ }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0].rows[0]).not.toContain("T-shirt size");
  });
});
