import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// "Are you coming?" on an accepted hacker's, mentor's or judge's dashboard.
const fake = vi.hoisted(() => ({
  attendance: null as string | null,
  /** Their own RSVP deadline (applications.rsvp_deadline); null: the global one. */
  rsvpDeadline: null as string | null,
  /** Act like a database from before rsvp_deadline. */
  noDeadlineColumn: false,
  selects: [] as string[],
  selectError: null as unknown,
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  rpcError: null as unknown,
  eq: [] as [string, unknown][],
  session: null as unknown,
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: fake.session } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: () => {
      let columns = "";
      const builder = {
        select: (c: string) => { columns = c; fake.selects.push(c); return builder; },
        eq: (c: string, v: unknown) => { fake.eq.push([c, v]); return builder; },
        maybeSingle: async () => {
          if (fake.selectError) return { data: null, error: fake.selectError };
          if (fake.noDeadlineColumn && columns.includes("rsvp_deadline")) {
            return { data: null, error: { code: "42703", message: "column applications.rsvp_deadline does not exist" } };
          }
          return { data: { attendance: fake.attendance, ...(columns.includes("rsvp_deadline") ? { rsvp_deadline: fake.rsvpDeadline } : {}) }, error: null };
        },
      };
      return builder;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      fake.rpcCalls.push({ name, args });
      if (fake.rpcError) return { data: null, error: fake.rpcError };
      fake.attendance = args.p_attendance as string;
      return { data: { attendance: fake.attendance, attendance_at: "2027-01-02T10:00:00Z" }, error: null };
    },
  },
}));
vi.mock("@/portal/event", async importOriginal => ({ ...(await importOriginal<object>()), currentEventId: async () => "event-1" }));
vi.mock("@/context/AuthContext", async importOriginal => ({
  ...(await importOriginal<object>()),
  useAuth: () => ({ session: fake.session, loading: false }),
}));

import AttendanceCard from "./AttendanceCard";
import StaffPortalLayout from "./StaffPortalLayout";
import Dashboard from "./Dashboard";
import { GENERAL_CONTACT_EMAIL } from "./config";

const wrap = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

const button = (name: string) => screen.findByRole("button", { name });

/** Runs the rest of the test as if it's this moment (Pacific offsets in the string). */
const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
  onTestFinished(() => { vi.useRealTimers(); });
};

beforeEach(() => {
  fake.attendance = null;
  fake.rsvpDeadline = null;
  fake.noDeadlineColumn = false;
  fake.selects.length = 0;
  fake.selectError = null;
  fake.rpcCalls.length = 0;
  fake.rpcError = null;
  fake.eq.length = 0;
  fake.session = { user: { id: "user-1", email: "h@example.com" } };
});

describe("AttendanceCard", () => {
  it("reads the applicant's own hacker application and asks", async () => {
    wrap(<AttendanceCard />);
    expect(await screen.findByRole("heading", { name: "Are you coming to DataHacks?" })).toBeTruthy();
    expect(screen.getByText("Please let us know by Wednesday, January 6.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I'll be there" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "I can't make it" })).toBeTruthy();
    expect(fake.eq).toEqual([["user_id", "user-1"], ["event_id", "event-1"], ["applicant_type", "hacker"]]);
    // With their own deadline, if an organizer gave them one.
    expect(fake.selects).toEqual(["attendance, rsvp_deadline"]);
  });

  it("\"I'll be there\" saves through the RPC and shows they're coming, with a way to say they can't", async () => {
    wrap(<AttendanceCard />);
    fireEvent.click(await button("I'll be there"));
    expect(await screen.findByRole("heading", { name: "See you at DataHacks!" })).toBeTruthy();
    expect(screen.getByText("You told us you'll be there.")).toBeTruthy();
    // The deadline is only for people who haven't answered.
    expect(screen.queryByText(/let us know by/)).toBeNull();
    expect(fake.rpcCalls).toEqual([{ name: "set_attendance", args: { p_event_id: "event-1", p_attendance: "confirmed" } }]);
    expect(screen.queryByRole("button", { name: "I'll be there" })).toBeNull();
    expect(screen.getByRole("button", { name: "I can't make it" })).toBeTruthy();
  });

  it("switching to \"I can't make it\" asks first, and Go back keeps them coming", async () => {
    at("2026-12-20T12:00:00-08:00");
    fake.attendance = "confirmed";
    wrap(<AttendanceCard />);
    fireEvent.click(await button("I can't make it"));
    expect(screen.getByRole("heading", { name: "Can't make it?" })).toBeTruthy();
    const question = screen.getByText("Are you sure? You can change your answer until Wednesday, January 6. After that, email info@ds3.club.");
    await waitFor(() => expect(document.activeElement).toBe(question));
    expect(fake.rpcCalls).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(screen.getByText("You told us you'll be there.")).toBeTruthy();
    expect(fake.rpcCalls).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "I can't make it" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, I can't make it" }));
    expect(await screen.findByRole("heading", { name: "Thanks for letting us know" })).toBeTruthy();
    expect(fake.rpcCalls).toEqual([{ name: "set_attendance", args: { p_event_id: "event-1", p_attendance: "declined" } }]);
  });

  it("declining without confirming first also asks", async () => {
    wrap(<AttendanceCard />);
    fireEvent.click(await button("I can't make it"));
    expect(screen.getByRole("heading", { name: "Can't make it?" })).toBeTruthy();
    expect(screen.getByText(/Are you sure\?/)).toBeTruthy();
    expect(fake.rpcCalls).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Yes, I can't make it" }));
    expect(await screen.findByText("You told us you can't make it to DataHacks.")).toBeTruthy();
    expect(fake.rpcCalls[0].args).toEqual({ p_event_id: "event-1", p_attendance: "declined" });
  });

  it("before the deadline, someone who declined can switch back to coming", async () => {
    at("2026-12-20T12:00:00-08:00");
    fake.attendance = "declined";
    wrap(<AttendanceCard />);
    expect(await screen.findByText("You can change your answer until Wednesday, January 6.")).toBeTruthy();
    expect(screen.queryByText(/Changed your mind\? Email/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "I'll be there after all" }));
    expect(await screen.findByText("You told us you'll be there.")).toBeTruthy();
    expect(fake.rpcCalls[0].args).toEqual({ p_event_id: "event-1", p_attendance: "confirmed" });
  });

  it("after the deadline a decline is final here: no buttons, and how to reach us", async () => {
    fake.attendance = "declined";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-07T00:00:01-08:00"));
    onTestFinished(() => { vi.useRealTimers(); });
    wrap(<AttendanceCard />);
    expect(await screen.findByRole("heading", { name: "Thanks for letting us know" })).toBeTruthy();
    expect(screen.getByText("You told us you can't make it to DataHacks.")).toBeTruthy();
    expect(screen.getByText(/Changed your mind\? Email/).textContent).toBe(`Changed your mind? Email ${GENERAL_CONTACT_EMAIL}.`);
    expect(screen.getByRole("link", { name: GENERAL_CONTACT_EMAIL }).getAttribute("href")).toBe(`mailto:${GENERAL_CONTACT_EMAIL}`);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says when saving fails, in the database's words, and shows what's on file", async () => {
    fake.rpcError = new Error("You've already told us you can't make it.");
    wrap(<AttendanceCard />);
    fireEvent.click(await button("I'll be there"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save that. You've already told us you can't make it.");
    // Declined in another tab: the reload shows it.
    fake.attendance = "declined";
    fireEvent.click(screen.getByRole("button", { name: "I'll be there" }));
    expect(await screen.findByRole("heading", { name: "Thanks for letting us know" })).toBeTruthy();
  });

  it("the deadline is soft: after it, the card still shows the date and takes an answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-10T12:00:00-08:00"));
    try {
      wrap(<AttendanceCard />);
      expect(await screen.findByText("Please let us know by Wednesday, January 6.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "I'll be there" }));
      expect(await screen.findByText("You told us you'll be there.")).toBeTruthy();
      expect(fake.rpcCalls[0].args).toEqual({ p_event_id: "event-1", p_attendance: "confirmed" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays hidden if it can't load (say, before the database has the column)", async () => {
    fake.selectError = new Error("column applications.attendance does not exist");
    const { container } = wrap(<AttendanceCard />);
    await new Promise(r => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });

  it("works on its own in dev ?preview, without the database", async () => {
    wrap(<AttendanceCard preview />);
    fireEvent.click(await button("I'll be there"));
    expect(await screen.findByText("You told us you'll be there.")).toBeTruthy();
    expect(fake.rpcCalls).toHaveLength(0);
  });
});

describe("dashboard", () => {
  const dashboard = (portal: "hacker" | "mentor" | "judge" | "hybrid", status: string) =>
    wrap(
      <MemoryRouter initialEntries={[`/portal/${portal}?preview&status=${status}`]}>
        <Routes>
          <Route path={`/portal/${portal}`} element={<StaffPortalLayout portal={portal} />}>
            <Route index element={<Dashboard />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

  it("asks accepted hackers", async () => {
    dashboard("hacker", "accepted");
    expect(await screen.findByRole("heading", { name: "Are you coming to DataHacks?" })).toBeTruthy();
  });

  for (const status of ["pending", "waitlisted", "rejected"]) {
    it(`doesn't ask ${status} hackers`, async () => {
      dashboard("hacker", status);
      await screen.findByText(/Hello/);
      expect(screen.queryByRole("heading", { name: "Are you coming to DataHacks?" })).toBeNull();
      expect(screen.queryByRole("button", { name: "I'll be there" })).toBeNull();
    });
  }

  const STAFF_QUESTION = { mentor: "Are you still coming to mentor?", judge: "Are you still coming to judge?", hybrid: "Are you still coming to mentor and judge?" };
  for (const portal of ["mentor", "judge", "hybrid"] as const) {
    it(`asks accepted ${portal}s, in their own words`, async () => {
      dashboard(portal, "accepted");
      expect(await screen.findByRole("heading", { name: STAFF_QUESTION[portal] })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Are you coming to DataHacks?" })).toBeNull();
    });

    for (const status of ["pending", "waitlisted", "rejected"]) {
      it(`doesn't ask ${status} ${portal}s`, async () => {
        dashboard(portal, status);
        await screen.findByText(/Hello/);
        expect(screen.queryByRole("heading", { name: STAFF_QUESTION[portal] })).toBeNull();
        expect(screen.queryByRole("button", { name: /I'll be there/ })).toBeNull();
      });
    }
  }
});

describe("AttendanceCard for mentors and judges", () => {
  it("reads the judge's own judge application and asks about Sunday", async () => {
    wrap(<AttendanceCard role="judge" />);
    expect(await screen.findByRole("heading", { name: "Are you still coming to judge?" })).toBeTruthy();
    expect(screen.getByText("Judging is on Sunday, January 17.")).toBeTruthy();
    // No RSVP deadline for them.
    expect(screen.queryByText(/let us know by/)).toBeNull();
    expect(fake.eq).toEqual([["user_id", "user-1"], ["event_id", "event-1"], ["applicant_type", "judge"]]);
  });

  it("a mentor is asked about Saturday", async () => {
    wrap(<AttendanceCard role="mentor" />);
    expect(await screen.findByRole("heading", { name: "Are you still coming to mentor?" })).toBeTruthy();
    expect(screen.getByText("Mentoring is on Saturday, January 16.")).toBeTruthy();
    expect(fake.eq).toContainEqual(["applicant_type", "mentor"]);
  });

  it("\"I'll be there\" saves through the staff RPC", async () => {
    wrap(<AttendanceCard role="judge" />);
    fireEvent.click(await button("I'll be there"));
    expect(await screen.findByRole("heading", { name: "See you at DataHacks!" })).toBeTruthy();
    expect(screen.getByText("You told us you'll be there.")).toBeTruthy();
    expect(fake.rpcCalls).toEqual([{ name: "set_staff_attendance", args: { p_event_id: "event-1", p_attendance: "confirmed" } }]);
  });

  it("a mentor-and-judge confirms both days at once, and is told what to do if they can make only one", async () => {
    wrap(<AttendanceCard role="hybrid" />);
    expect(await screen.findByRole("heading", { name: "Are you still coming to mentor and judge?" })).toBeTruthy();
    expect(screen.getByText("Mentoring is on Saturday, January 16, and judging is on Sunday, January 17.")).toBeTruthy();
    expect(screen.getByText(/Can only make one of the days\?/).textContent).toBe(`Can only make one of the days? Email ${GENERAL_CONTACT_EMAIL}.`);
    expect(fake.eq).toContainEqual(["applicant_type", "hybrid"]);
    fireEvent.click(screen.getByRole("button", { name: "I'll be there both days" }));
    expect(await screen.findByText("You told us you'll be there both days.")).toBeTruthy();
    expect(fake.rpcCalls[0]).toEqual({ name: "set_staff_attendance", args: { p_event_id: "event-1", p_attendance: "confirmed" } });
  });

  it("declining asks first, without a deadline", async () => {
    fake.attendance = "confirmed";
    wrap(<AttendanceCard role="judge" />);
    fireEvent.click(await button("I can't make it"));
    expect(screen.getByText("Are you sure? You can change your answer here later.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I can't make it" }));
    expect(await screen.findByRole("heading", { name: "Thanks for letting us know" })).toBeTruthy();
    expect(screen.getByText("You told us you can't make it.")).toBeTruthy();
    expect(fake.rpcCalls).toEqual([{ name: "set_staff_attendance", args: { p_event_id: "event-1", p_attendance: "declined" } }]);
  });

  it("can always switch back to coming, even past hackers' deadline", async () => {
    fake.attendance = "declined";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-10T12:00:00-08:00"));
    onTestFinished(() => { vi.useRealTimers(); });
    wrap(<AttendanceCard role="mentor" />);
    expect(await screen.findByText("You told us you can't make it.")).toBeTruthy();
    expect(screen.queryByText(/change your answer until/)).toBeNull();
    expect(screen.queryByText(/Changed your mind\? Email/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "I'll be there after all" }));
    expect(await screen.findByText("You told us you'll be there.")).toBeTruthy();
    expect(fake.rpcCalls[0].args).toEqual({ p_event_id: "event-1", p_attendance: "confirmed" });
  });
});

describe("AttendanceCard for a hacker with their own RSVP deadline", () => {
  // Wednesday, January 13, 11:59:59 PM Pacific (a week after everyone's), as the database returns it (applications.rsvp_deadline).
  const OWN = "2027-01-14T07:59:59+00:00";

  it("asks them by their date, not everyone's", async () => {
    at("2027-01-13T12:00:00-08:00");
    fake.rsvpDeadline = OWN;
    wrap(<AttendanceCard />);
    expect(await screen.findByText("Please let us know by Wednesday, January 13, 11:59 PM PT. After that, RSVPs close and your spot goes to someone on the waitlist.")).toBeTruthy();
    expect(screen.queryByText(/January 6/)).toBeNull();
  });

  it("after their own deadline with no answer, RSVPs are closed and the spot is gone", async () => {
    at("2027-01-14T00:00:01-08:00");
    fake.rsvpDeadline = OWN;
    wrap(<AttendanceCard />);
    expect(await screen.findByRole("heading", { name: "RSVPs are closed" })).toBeTruthy();
    expect(screen.getByText("The deadline to tell us you're coming was Wednesday, January 13, so your spot has gone to someone on the waitlist.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link", { name: GENERAL_CONTACT_EMAIL })).toBeTruthy();
  });

  it("up to the last second of their deadline, they can still say they're coming", async () => {
    at("2027-01-13T23:59:58-08:00");
    fake.rsvpDeadline = OWN;
    wrap(<AttendanceCard />);
    fireEvent.click(await button("I'll be there"));
    expect(await screen.findByText("You told us you'll be there.")).toBeTruthy();
  });

  it("someone who said they're coming keeps their spot after the deadline", async () => {
    at("2027-01-14T00:00:01-08:00");
    fake.attendance = "confirmed";
    fake.rsvpDeadline = OWN;
    wrap(<AttendanceCard />);
    expect(await screen.findByText("You told us you'll be there.")).toBeTruthy();
    expect(screen.queryByText("RSVPs are closed")).toBeNull();
  });

  it("someone on everyone's deadline with no answer still sees the buttons after it (only their own date is a cutoff)", async () => {
    at("2027-01-10T12:00:00-08:00");
    wrap(<AttendanceCard />);
    expect(await screen.findByText("Please let us know by Wednesday, January 6.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I'll be there" })).toBeTruthy();
  });

  it("past everyone's deadline, someone who declined can still switch back until theirs", async () => {
    at("2027-01-10T12:00:00-08:00");
    fake.attendance = "declined";
    fake.rsvpDeadline = OWN;
    wrap(<AttendanceCard />);
    expect(await screen.findByText("You can change your answer until Wednesday, January 13.")).toBeTruthy();
    expect(screen.queryByText(/Changed your mind\? Email/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "I'll be there after all" }));
    expect(await screen.findByText("You told us you'll be there.")).toBeTruthy();
    expect(fake.rpcCalls).toEqual([{ name: "set_attendance", args: { p_event_id: "event-1", p_attendance: "confirmed" } }]);
  });

  it("the are-you-sure question gives their date, and it stays after they answer", async () => {
    at("2027-01-10T12:00:00-08:00");
    fake.attendance = "confirmed";
    fake.rsvpDeadline = OWN;
    wrap(<AttendanceCard />);
    fireEvent.click(await button("I can't make it"));
    expect(screen.getByText(`Are you sure? You can change your answer until Wednesday, January 13. After that, email ${GENERAL_CONTACT_EMAIL}.`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I can't make it" }));
    expect(await screen.findByText("You can change your answer until Wednesday, January 13.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I'll be there after all" })).toBeTruthy();
  });

  it("after their own deadline a decline is final here", async () => {
    at("2027-01-14T00:00:01-08:00");
    fake.attendance = "declined";
    fake.rsvpDeadline = OWN;
    wrap(<AttendanceCard />);
    expect(await screen.findByText(/Changed your mind\? Email/)).toBeTruthy();
    expect(screen.queryByText(/change your answer until/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("at the same moment, someone without one is past everyone's deadline", async () => {
    at("2027-01-10T12:00:00-08:00");
    fake.attendance = "declined";
    wrap(<AttendanceCard />);
    expect(await screen.findByText(/Changed your mind\? Email/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("on a database from before the column, the card still shows, with everyone's deadline", async () => {
    fake.noDeadlineColumn = true;
    wrap(<AttendanceCard />);
    expect(await screen.findByText("Please let us know by Wednesday, January 6.")).toBeTruthy();
    expect(fake.selects).toEqual(["attendance, rsvp_deadline", "attendance"]);
  });

  it("mentors and judges still have no deadline", async () => {
    at("2027-01-10T12:00:00-08:00");
    fake.attendance = "declined";
    fake.rsvpDeadline = OWN;
    wrap(<AttendanceCard role="judge" />);
    expect(await screen.findByText("You told us you can't make it.")).toBeTruthy();
    expect(screen.queryByText(/change your answer until/)).toBeNull();
    expect(screen.getByRole("button", { name: "I'll be there after all" })).toBeTruthy();
  });
});
