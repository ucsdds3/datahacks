import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// "Are you coming to DataHacks?" on an accepted hacker's dashboard.
const fake = vi.hoisted(() => ({
  attendance: null as string | null,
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
      const builder = {
        select: () => builder,
        eq: (c: string, v: unknown) => { fake.eq.push([c, v]); return builder; },
        maybeSingle: async () => ({ data: fake.selectError ? null : { attendance: fake.attendance }, error: fake.selectError }),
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

beforeEach(() => {
  fake.attendance = null;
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
    expect(screen.getByText("Please let us know by Wednesday, December 23.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I'll be there" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "I can't make it" })).toBeTruthy();
    expect(fake.eq).toEqual([["user_id", "user-1"], ["event_id", "event-1"], ["applicant_type", "hacker"]]);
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
    fake.attendance = "confirmed";
    wrap(<AttendanceCard />);
    fireEvent.click(await button("I can't make it"));
    expect(screen.getByRole("heading", { name: "Can't make it?" })).toBeTruthy();
    const question = screen.getByText("Are you sure? You can change your answer until Wednesday, December 23. After that, email info@ds3.club.");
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
    fake.attendance = "declined";
    wrap(<AttendanceCard />);
    expect(await screen.findByText("You can change your answer until Wednesday, December 23.")).toBeTruthy();
    expect(screen.queryByText(/Changed your mind\? Email/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "I'll be there after all" }));
    expect(await screen.findByText("You told us you'll be there.")).toBeTruthy();
    expect(fake.rpcCalls[0].args).toEqual({ p_event_id: "event-1", p_attendance: "confirmed" });
  });

  it("after the deadline a decline is final here: no buttons, and how to reach us", async () => {
    fake.attendance = "declined";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-24T00:00:01-08:00"));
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
      expect(await screen.findByText("Please let us know by Wednesday, December 23.")).toBeTruthy();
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

  for (const portal of ["mentor", "judge", "hybrid"] as const) {
    it(`doesn't ask accepted ${portal}s`, async () => {
      dashboard(portal, "accepted");
      await screen.findByText(/Hello/);
      expect(screen.queryByRole("heading", { name: "Are you coming to DataHacks?" })).toBeNull();
    });
  }
});
