import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// An accepted hacker's RSVP deadline in the review drawer: everyone's, or one an
// organizer gave them (set_rsvp_deadline, *_rsvp_deadline_override.sql).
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

import ApplicationDetail from "./ApplicationDetail";
import { RsvpDeadline } from "./RsvpDeadlineControl";
import { showsRsvpDeadline, type Row } from "./types";

// Wednesday, December 30, 11:59:59 PM Pacific, as the database returns it.
const OWN = "2026-12-31T07:59:59+00:00";

let n = 0;
const row = (extra: Partial<Row> = {}): Row =>
  ({
    id: `a${++n}`, applicant_type: "hacker", status: "accepted", decision: "accepted", decision_version: 1, decided_by: null, decided_at: null,
    submitted_at: "2026-11-10T12:00:00-08:00", first_name: "Sam", last_name: "Example", email: "sam@example.edu", phone: "(858) 555-0142",
    school: "Example University", level_of_study: null, organization: null, heard_about: null, suggested_food: null, suggested_activity: null,
    decision_released_at: "2026-12-01T00:00:00Z", decision_emailed_at: null, code: "DH27-H001", checkedIn: false, passSentAt: null, waiverSignedAt: null,
    attendance: null, rsvpDeadline: null,
    ...extra,
  }) as Row;

const current = () => document.querySelector(".og-rsvp-when")!.textContent;
const dateBox = () => screen.getByLabelText("Custom RSVP deadline (11:59 PM Pacific that day)") as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;

beforeEach(() => {
  fake.rpcCalls = [];
  fake.reply = null;
  fake.error = null;
});

describe("who has an RSVP deadline in the drawer", () => {
  it("accepted hackers, released or picked to accept", () => {
    expect(showsRsvpDeadline(row())).toBe(true);
    expect(showsRsvpDeadline(row({ rsvpDeadline: OWN }))).toBe(true);
    expect(showsRsvpDeadline(row({ status: "submitted", decision: "accepted", decision_released_at: null }))).toBe(true);
  });

  it("not anyone else, nor when the deadlines couldn't be read", () => {
    expect(showsRsvpDeadline(row({ applicant_type: "mentor" }))).toBe(false);
    expect(showsRsvpDeadline(row({ applicant_type: "hybrid" }))).toBe(false);
    expect(showsRsvpDeadline(row({ status: "submitted", decision: null }))).toBe(false);
    expect(showsRsvpDeadline(row({ status: "submitted", decision: "waitlisted" }))).toBe(false);
    expect(showsRsvpDeadline(row({ status: "draft", decision: null }))).toBe(false);
    expect(showsRsvpDeadline(row({ status: "withdrawn" }))).toBe(false);
    expect(showsRsvpDeadline(row({ rsvpDeadline: undefined }))).toBe(false);
  });
});

describe("the drawer's RSVP deadline control", () => {
  it("shows everyone's deadline for a hacker without their own", () => {
    render(<RsvpDeadline eventId="event-1" row={row()} onChanged={() => {}} />);
    expect(current()).toBe("Wednesday, December 23, 11:59 PM Pacific (default)");
    expect(dateBox().value).toBe("2026-12-23");
    expect(dateBox().type).toBe("date");
    // Nothing to save until another day is picked, and nothing to reset.
    expect(saveButton().disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Reset to default" })).toBeNull();
  });

  it("saves the day picked as 11:59:59 PM Pacific that day, for this event and application", async () => {
    const onChanged = vi.fn();
    const r = row();
    fake.reply = { id: r.id, rsvp_deadline: OWN, effective: OWN };
    render(<RsvpDeadline eventId="event-1" row={r} onChanged={onChanged} />);
    fireEvent.change(dateBox(), { target: { value: "2026-12-30" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(fake.rpcCalls).toEqual([{ fn: "set_rsvp_deadline", args: { p_event_id: "event-1", p_application_id: r.id, p_deadline: "2026-12-31T07:59:59.000Z" } }]);
    expect(current()).toBe("Wednesday, December 30, 11:59 PM Pacific (custom)");
    expect(dateBox().value).toBe("2026-12-30");
    expect(screen.getByRole("button", { name: "Reset to default" })).toBeTruthy();
  });

  it("shows a custom deadline, and Reset to default clears it", async () => {
    const r = row({ rsvpDeadline: OWN });
    fake.reply = { id: r.id, rsvp_deadline: null, effective: "2026-12-24T07:59:59+00:00" };
    render(<RsvpDeadline eventId="event-1" row={r} onChanged={() => {}} />);
    expect(current()).toBe("Wednesday, December 30, 11:59 PM Pacific (custom)");
    expect(dateBox().value).toBe("2026-12-30");
    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    await waitFor(() => expect(current()).toBe("Wednesday, December 23, 11:59 PM Pacific (default)"));
    expect(fake.rpcCalls).toEqual([{ fn: "set_rsvp_deadline", args: { p_event_id: "event-1", p_application_id: r.id, p_deadline: null } }]);
    expect(dateBox().value).toBe("2026-12-23");
    expect(screen.queryByRole("button", { name: "Reset to default" })).toBeNull();
  });

  it("asks for a day when the box is cleared", () => {
    render(<RsvpDeadline eventId="event-1" row={row()} onChanged={() => {}} />);
    fireEvent.change(dateBox(), { target: { value: "" } });
    fireEvent.click(saveButton());
    expect(screen.getByRole("alert").textContent).toBe("Pick a day.");
    expect(fake.rpcCalls).toEqual([]);
  });

  it("says so when the save is refused, and keeps the deadline it had", async () => {
    fake.error = { message: "Not authorized", code: "P0001" };
    render(<RsvpDeadline eventId="event-1" row={row()} onChanged={() => {}} />);
    fireEvent.change(dateBox(), { target: { value: "2026-12-30" } });
    fireEvent.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't save the deadline: Not authorized (P0001)");
    expect(current()).toBe("Wednesday, December 23, 11:59 PM Pacific (default)");
  });

  it("shows nothing for a mentor, or when the deadlines couldn't be loaded", () => {
    const { container, unmount } = render(<RsvpDeadline eventId="event-1" row={row({ applicant_type: "judge" })} onChanged={() => {}} />);
    expect(container.innerHTML).toBe("");
    unmount();
    const again = render(<RsvpDeadline eventId="event-1" row={row({ rsvpDeadline: undefined })} onChanged={() => {}} />);
    expect(again.container.innerHTML).toBe("");
  });
});

describe("one application's drawer", () => {
  const open = (r: Row) =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ApplicationDetail row={r} onClose={() => {}} onChanged={() => {}} />
      </QueryClientProvider>,
    );

  it("has the RSVP deadline under Coming? for an accepted hacker", async () => {
    open(row({ rsvpDeadline: OWN }));
    const label = screen.getByText("RSVP deadline");
    expect(screen.getByText("Coming?").parentElement!.nextElementSibling).toBe(label.parentElement);
    expect(current()).toBe("Wednesday, December 30, 11:59 PM Pacific (custom)");
    // Usable once the event is known.
    await waitFor(() => expect(dateBox().disabled).toBe(false));
  });

  it("doesn't for a mentor, or a hacker who isn't accepted", () => {
    const first = open(row({ applicant_type: "mentor" }));
    expect(screen.queryByText("RSVP deadline")).toBeNull();
    first.unmount();
    open(row({ status: "submitted", decision: null, decision_released_at: null, code: null }));
    expect(screen.queryByText("RSVP deadline")).toBeNull();
  });
});
