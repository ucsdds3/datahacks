import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The apply pages follow the event's "applications open" switch.
const db = vi.hoisted(() => ({
  event: { id: "event-1", applications_open: true, applications_open_at: null as string | null, applications_close_at: null as string | null },
  // Only the switch read (every column of the event) fails.
  windowError: null as null | { message: string },
  applications: [] as unknown[],
  session: { user: { id: "u1", email: "jane@example.com" } } as null | { user: { id: string; email: string } },
  listeners: [] as ((event: string, session: unknown) => void)[],
  /** event_roles rows for the signed-in person at the current event. */
  roles: [] as { role: string }[],
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: db.session } }),
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        db.listeners.push(cb);
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      signOut: async () => {},
    },
    from: (table: string) => {
      let columns = "";
      const result = async () =>
        table === "events" ? (db.windowError && columns === "*" ? { data: null, error: db.windowError } : { data: db.event, error: null })
        : table === "event_roles" ? { data: db.roles, error: null }
        : { data: db.applications, error: null };
      const query = {
        select: (cols: string) => { columns = cols; return query; }, eq: () => query, in: () => query, order: () => query, limit: result, maybeSingle: result,
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => result().then(resolve, reject),
      };
      return query;
    },
  },
}));

import { AuthProvider } from "@/context/AuthContext";
import { APPLICATIONS_CLOSE_GRACE_MS, closedTitle, deadlineText, hackerApplicationsClosed } from "@/portal/event";
import { readFileSync } from "node:fs";
import { APPLICATIONS_CLOSE } from "../../supabase/functions/_shared/applyReminder";
import { TIMELINE } from "./config";
import { ApplyLayout } from "./Apply";
import { sponsorJudge } from "./sponsorJudge";
import { act } from "@testing-library/react";
import { useParams } from "react-router-dom";

const Where = () => <h1>{`${useParams().role} login`}</h1>;

function renderApply(path = "/portal/apply/hacker") {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/portal/apply" element={<ApplyLayout />}>
              <Route path="hacker" element={<h1>hacker form</h1>} />
              <Route path="mentor-judge" element={<h1>mentor-judge form</h1>} />
            </Route>
            <Route path="/login/:role" element={<Where />} />
            <Route path="/portal" element={<h1>portal home</h1>} />
            <Route path="/portal/organizer" element={<h1>organizer console</h1>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  db.event = { id: "event-1", applications_open: true, applications_open_at: null, applications_close_at: null };
  db.windowError = null;
  db.applications = [];
  db.session = { user: { id: "u1", email: "jane@example.com" } };
  db.listeners = [];
  db.roles = [];
});

describe("organizers never get an application form", () => {
  it.each([["/portal/apply/hacker"], ["/portal/apply/mentor-judge"]])("an organizer opening %s goes to the console", async path => {
    db.roles = [{ role: "organizer" }];
    renderApply(path);
    expect(await screen.findByRole("heading", { name: "organizer console" })).toBeTruthy();
  });
});

describe("who gets which sign-in page", () => {
  it("a signed-out mentor link goes to the mentor sign-in, even with GitHub Pages' trailing slash", async () => {
    db.session = null;
    renderApply("/portal/apply/mentor-judge/");
    expect(await screen.findByRole("heading", { name: "mentor login" })).toBeTruthy();
  });

  it("a sponsor's judge link is remembered before the sign-in redirect drops ?sponsor=", async () => {
    db.session = null;
    localStorage.clear();
    renderApply("/portal/apply/mentor-judge/?sponsor=Pax%20Historia");
    expect(await screen.findByRole("heading", { name: "mentor login" })).toBeTruthy();
    expect(sponsorJudge()).toEqual({ name: "Pax Historia" });
  });

  it("?sponsor on the hacker form means nothing", async () => {
    db.session = null;
    localStorage.clear();
    renderApply("/portal/apply/hacker/?sponsor=Pax%20Historia");
    expect(await screen.findByRole("heading", { name: "hacker login" })).toBeTruthy();
    expect(sponsorJudge()).toBeNull();
  });

  it("a signed-out hacker link goes to the hacker sign-in", async () => {
    db.session = null;
    renderApply("/portal/apply/hacker/");
    expect(await screen.findByRole("heading", { name: "hacker login" })).toBeTruthy();
  });

  it("signing out while the form is open keeps the form (it says what happened) instead of leaving", async () => {
    renderApply();
    await screen.findByRole("heading", { name: "hacker form" });
    db.session = null;
    act(() => db.listeners.forEach(cb => cb("SIGNED_OUT", null)));
    await new Promise(r => setTimeout(r, 50));
    expect(screen.getByRole("heading", { name: "hacker form" })).toBeTruthy();
    expect(screen.queryByText(/login/)).toBeNull();
  });
});

describe("apply pages and the applications-open switch", () => {
  it("shows the form while applications are open", async () => {
    renderApply();
    expect(await screen.findByRole("heading", { name: "hacker form" })).toBeTruthy();
  });

  it("shows the opening date instead of the form while closed", async () => {
    db.event = { id: "event-1", applications_open: false, applications_open_at: "2999-11-03T17:00:00Z", applications_close_at: null };
    renderApply();
    expect(await screen.findByRole("heading", { name: "Applications open on November 3, 2999" })).toBeTruthy();
    expect(screen.queryByText("hacker form")).toBeNull();
  });

  it("says they aren't open when closed with no date", async () => {
    db.event = { id: "event-1", applications_open: false, applications_open_at: null, applications_close_at: null };
    renderApply();
    expect(await screen.findByRole("heading", { name: "Applications aren't open right now" })).toBeTruthy();
    expect(screen.queryByText("hacker form")).toBeNull();
  });

  it("shows the form if the switch can't be read (the database still enforces it)", async () => {
    db.event = { id: "event-1", applications_open: false, applications_open_at: null, applications_close_at: null };
    db.windowError = { message: "network down" };
    renderApply();
    expect(await screen.findByRole("heading", { name: "hacker form" })).toBeTruthy();
  });

  it("someone who already applied goes to the portal, open or not", async () => {
    db.event = { id: "event-1", applications_open: false, applications_open_at: null, applications_close_at: null };
    db.applications = [{ first_name: "Jane", last_name: "Doe", applicant_type: "hacker", status: "submitted", submitted_at: null }];
    renderApply();
    expect(await screen.findByRole("heading", { name: "portal home" })).toBeTruthy();
  });
});

describe("hacker applications closing by themselves (events.applications_close_at)", () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

  it("shows the hacker form before the deadline and during the grace", async () => {
    db.event.applications_close_at = ago(-86_400_000);
    const first = renderApply();
    expect(await screen.findByRole("heading", { name: "hacker form" })).toBeTruthy();
    first.unmount();
    db.event.applications_close_at = ago(APPLICATIONS_CLOSE_GRACE_MS - 30_000);
    renderApply();
    expect(await screen.findByRole("heading", { name: "hacker form" })).toBeTruthy();
  });

  it("shows closed, with the stated deadline, instead of the hacker form once the grace is over", async () => {
    db.event.applications_close_at = "2025-12-22T07:59:59Z";
    renderApply();
    expect(await screen.findByRole("heading", { name: "Applications are closed" })).toBeTruthy();
    expect(screen.getByText("Hacker applications closed on December 21 at 11:59 PM Pacific.")).toBeTruthy();
    expect(screen.queryByText("hacker form")).toBeNull();
  });

  it("keeps the mentor and judge form open after the hacker deadline", async () => {
    db.event.applications_close_at = "2025-12-22T07:59:59Z";
    renderApply("/portal/apply/mentor-judge");
    expect(await screen.findByRole("heading", { name: "mentor-judge form" })).toBeTruthy();
  });

  it("the switch being off still wins, for both forms", async () => {
    db.event = { id: "event-1", applications_open: false, applications_open_at: null, applications_close_at: "2025-12-22T07:59:59Z" };
    const first = renderApply();
    expect(await screen.findByRole("heading", { name: "Applications aren't open right now" })).toBeTruthy();
    first.unmount();
    renderApply("/portal/apply/mentor-judge");
    expect(await screen.findByRole("heading", { name: "Applications aren't open right now" })).toBeTruthy();
  });

  it("is closed from the deadline plus the grace, to the millisecond, and never without a close time", () => {
    const close = "2026-12-22T07:59:59.000Z"; // Monday December 21, 2026, 11:59:59 PM Pacific
    const at = (iso: string) => hackerApplicationsClosed(close, new Date(iso));
    expect(at("2026-12-22T07:59:59.000Z")).toBe(false);
    expect(at("2026-12-22T08:01:58.000Z")).toBe(false); // one second before the grace ends
    expect(at("2026-12-22T08:01:59.000Z")).toBe(true);  // Tuesday 12:01:59 AM Pacific
    expect(at("2026-12-22T08:02:00.000Z")).toBe(true);
    expect(hackerApplicationsClosed(null, new Date("2999-01-01"))).toBe(false);
    expect(hackerApplicationsClosed(undefined)).toBe(false);
    expect(hackerApplicationsClosed("not a date")).toBe(false);
    expect(deadlineText(close)).toBe("December 21 at 11:59 PM Pacific");
  });

  // The database decides; these keep the site's copies the same as it.
  it("the migration's deadline and grace are the site's", () => {
    const sql = readFileSync("supabase/migrations/20261214061000_applications_close_at.sql", "utf8");
    const stated = sql.match(/set applications_close_at = timestamptz '([^']+)'\s+where code = 'DH27'/)?.[1];
    expect(stated).toBe("2026-12-21 23:59:59-08");
    expect(new Date(stated!.replace(" ", "T") + ":00").getTime()).toBe(APPLICATIONS_CLOSE.getTime());
    expect(APPLICATIONS_CLOSE.getTime()).toBe(TIMELINE.regularDeadline.getTime());
    const minutes = sql.match(/applications_close_grace\(\) returns interval[\s\S]*?select interval '(\d+) minutes'/)?.[1];
    expect(Number(minutes) * 60_000).toBe(APPLICATIONS_CLOSE_GRACE_MS);
    expect(APPLICATIONS_CLOSE_GRACE_MS).toBe(120_000);
  });
});

describe("the apply page's frame", () => {
  it("uses the Nether look, the only theme in use", async () => {
    const { container } = renderApply();
    await screen.findByRole("heading", { name: "hacker form" });
    expect(container.querySelector(".sp-root.sp-nether")).toBeTruthy();
    expect(container.querySelector(".sp-root.sp-end")).toBeNull();
    expect(container.querySelector(".sp-theme-toggle")).toBeNull();
  });

  it("dev ?preview shows the form even after applying, so it can be looked at", async () => {
    db.event = { id: "event-1", applications_open: false, applications_open_at: null, applications_close_at: null };
    db.applications = [{ first_name: "Jane", last_name: "Doe", applicant_type: "hacker", status: "submitted", submitted_at: null }];
    renderApply("/portal/apply/hacker?preview");
    expect(await screen.findByRole("heading", { name: "hacker form" })).toBeTruthy();
  });
});

describe("closedTitle", () => {
  const now = new Date("2026-10-23T12:00:00Z");
  it("names a future date in Pacific time", () => {
    // 07:00 UTC on Nov 4 is still Nov 3 in San Diego.
    expect(closedTitle("2026-11-04T07:00:00Z", now)).toBe("Applications open on November 3, 2026");
  });
  it("past, missing or bad dates just say not open", () => {
    expect(closedTitle("2026-10-01T00:00:00Z", now)).toBe("Applications aren't open right now");
    expect(closedTitle(null, now)).toBe("Applications aren't open right now");
    expect(closedTitle("soon", now)).toBe("Applications aren't open right now");
  });
});
