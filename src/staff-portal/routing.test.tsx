import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// sign-in -> /portal -> Supabase says what they applied as -> that portal.
const supabase = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string } },
  rows: [] as unknown[],
  queryError: null as null | { message: string },
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: supabase.session } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      signOut: async () => {},
    },
    // events: the current event. event_roles: none, so a hacker until accepted.
    // applications: their mentor/judge application rows.
    from: (table: string) => {
      const result = async () =>
        table === "events" ? { data: { id: "event-1" }, error: null }
        : table === "event_roles" ? { data: [], error: null }
        : { data: supabase.rows, error: supabase.queryError };
      const query = {
        select: () => query, eq: () => query, in: () => query, order: () => query, limit: result, maybeSingle: result,
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => result().then(resolve, reject),
      };
      return query;
    },
    functions: { invoke: async () => ({ data: null, error: null }) },
  },
}));

import { AuthProvider } from "@/context/AuthContext";
import PortalHome from "./StaffGate";
import StaffPortalLayout from "./StaffPortalLayout";
import Dashboard from "./Dashboard";
import Handbook from "./Handbook";
import HackerGuide from "./HackerGuide";
import { HACKER_GUIDE_SLUGS } from "./config";
import JudgingPortal from "./JudgingPortal";

const Where = () => {
  const { pathname, search } = useLocation();
  return <><div data-testid="where">{pathname}</div><div data-testid="search">{search}</div></>;
};

function renderAt(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <Where />
          <Routes>
            <Route path="/login/hacker" element={<h1>hacker login</h1>} />
            <Route path="/login/mentor" element={<h1>mentor login</h1>} />
            <Route path="/portal/apply" element={<h1>apply</h1>} />
            <Route path="/portal/apply/mentor-judge" element={<h1>mentor-judge form</h1>} />
            <Route path="/login/judge" element={<h1>judge login</h1>} />
            <Route path="/portal" element={<PortalHome />} />
            {(["hacker", "mentor", "judge", "hybrid"] as const).map(portal => (
              <Route key={portal} path={`/portal/${portal}`} element={<StaffPortalLayout portal={portal} />}>
                <Route index element={<Dashboard />} />
                <Route path="handbook" element={<Handbook />} />
                {portal === "hacker" && HACKER_GUIDE_SLUGS.map(slug => <Route key={slug} path={slug} element={<HackerGuide page={slug} />} />)}
                {(portal === "judge" || portal === "hybrid") && <Route path="judging" element={<JudgingPortal />} />}
              </Route>
            ))}
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

const signedIn = (type: string, status = "accepted") => {
  supabase.session = { user: { id: "u1", email: "jane@example.com" } };
  supabase.rows = [{ first_name: "Jane", last_name: "Doe", applicant_type: type, status }];
};
const at = () => screen.getByTestId("where").textContent;

beforeEach(() => {
  supabase.session = null;
  supabase.rows = [];
  supabase.queryError = null;
  localStorage.clear();
});

describe("after sign-in, /portal opens the portal for the application's type", () => {
  it.each([["mentor"], ["judge"], ["hybrid"]])("%s -> /portal/%s", async type => {
    signedIn(type);
    renderAt("/portal");
    await waitFor(() => expect(at()).toBe(`/portal/${type}`));
    expect(await screen.findByText("Hello, Jane Doe!")).toBeInTheDocument();
  });

  it("shows the handbook name and Judging Portal button for each type", async () => {
    signedIn("hybrid");
    renderAt("/portal");
    expect(await screen.findByText("Mentor & Judge Handbook")).toBeInTheDocument();
    expect(screen.getByText("Judging Portal")).toBeInTheDocument();
  });

  it("mentors get no Judging Portal button", async () => {
    signedIn("mentor");
    renderAt("/portal");
    expect(await screen.findByText("Mentor Handbook")).toBeInTheDocument();
    expect(screen.queryByText("Judging Portal")).not.toBeInTheDocument();
  });

  it("judges get the Judge Handbook and Judging Portal", async () => {
    signedIn("judge");
    renderAt("/portal");
    expect(await screen.findByText("Judge Handbook")).toBeInTheDocument();
    expect(screen.getByText("Judging Portal")).toBeInTheDocument();
  });
});

describe("the status comes from the application", () => {
  it.each([
    ["accepted", "Accepted"],
    ["waitlisted", "Waitlisted"],
    ["rejected", "Not accepted"],
    ["pending", "Under review"],
    ["submitted", "Under review"],
  ])("%s -> %s", async (status, label) => {
    signedIn("mentor", status);
    renderAt("/portal/mentor");
    expect(await screen.findByText(label, { selector: ".sp-status" })).toBeInTheDocument();
  });

  it("before acceptance, only Status and Application are open", async () => {
    signedIn("mentor", "pending");
    renderAt("/portal/mentor");
    await screen.findByText("Hello, Jane Doe!");
    expect(screen.getByRole("link", { name: /Application/ })).toBeInTheDocument();
    for (const page of ["Liability Waiver", "Mentor Handbook", "Run of show"]) {
      expect(screen.queryByRole("link", { name: new RegExp(page) })).not.toBeInTheDocument();
    }
  });

  it("an accepted-only page sends a pending applicant back to Status", async () => {
    signedIn("mentor", "pending");
    renderAt("/portal/mentor/handbook");
    await waitFor(() => expect(at()).toBe("/portal/mentor"));
  });
});

describe("people on the wrong portal are moved to their own", () => {
  it("mentor opening /portal/judge", async () => {
    signedIn("mentor");
    renderAt("/portal/judge");
    await waitFor(() => expect(at()).toBe("/portal/mentor"));
  });

  it("mentor opening the judging page", async () => {
    signedIn("mentor");
    renderAt("/portal/judge/judging");
    await waitFor(() => expect(at()).toBe("/portal/mentor"));
  });

  it("judge opening /portal/mentor/handbook keeps the page", async () => {
    signedIn("judge");
    renderAt("/portal/mentor/handbook");
    await waitFor(() => expect(at()).toBe("/portal/judge/handbook"));
  });

  it("hybrid opening /portal/judge/judging keeps the judging page", async () => {
    signedIn("hybrid");
    renderAt("/portal/judge/judging");
    await waitFor(() => expect(at()).toBe("/portal/hybrid/judging"));
  });
});

describe("the hacker handbook is a page per topic", () => {
  const nav = () => within(screen.getByRole("navigation", { name: "Portal" }));
  const links = () => nav().getAllByRole("link").map(a => a.textContent?.trim());

  it("accepted hackers get each page, in order, and the Mentors tab", async () => {
    signedIn("hacker");
    renderAt("/portal/hacker");
    await screen.findByText("Hello, Jane Doe!");
    expect(links()).toEqual([
      "Status", "Application", "Overview", "Travel", "Run of show", "Tracks & judging", "Mentors", "Liability Waiver",
    ]);
    expect(screen.queryByText("Hacker Handbook")).not.toBeInTheDocument();
  });

  it("the pages stay closed until they're accepted", async () => {
    signedIn("hacker", "pending");
    renderAt("/portal/hacker/tracks");
    await waitFor(() => expect(at()).toBe("/portal/hacker"));
    expect(screen.queryByRole("link", { name: /Tracks|Mentors/ })).not.toBeInTheDocument();
  });

  it("opens a page", async () => {
    signedIn("hacker");
    renderAt("/portal/hacker/travel");
    expect(await screen.findByRole("heading", { level: 1, name: "Travel" })).toBeInTheDocument();
    expect(screen.getByText(/isn't guaranteed/)).toBeInTheDocument();
  });

  it("old handbook links open Overview", async () => {
    signedIn("hacker");
    renderAt("/portal/hacker/handbook");
    await waitFor(() => expect(at()).toBe("/portal/hacker/overview"));
  });


  it("mentors keep their handbook", async () => {
    signedIn("mentor");
    renderAt("/portal/mentor/handbook");
    expect(await screen.findByRole("heading", { level: 1, name: "Mentor Handbook" })).toBeInTheDocument();
    expect(nav().queryByRole("link", { name: "Overview" })).not.toBeInTheDocument();
  });
});

describe("the handbook has the 2027 details", () => {
  const main = () => document.querySelector("main")!;
  const shows = async (text: string) => waitFor(() => expect(main().textContent).toContain(text));
  const MENTORING = "Mentoring is on Saturday, January 16, from 11:00 AM to 4:00 PM.";
  const JUDGING = "Judging is on Sunday, January 17, from 12:00 PM to 4:00 PM.";
  const CRITERIA = "innovation, technical depth, impact and presentation";

  it.each([
    ["mentor", "Mentor Handbook", [MENTORING], [JUDGING, CRITERIA]],
    ["judge", "Judge Handbook", [JUDGING, CRITERIA], [MENTORING]],
    ["hybrid", "Mentor & Judge Handbook", [MENTORING, JUDGING, CRITERIA], []],
  ])("%s: their own part, plus venue, ID, in person and contact", async (type, title, has, hasNot) => {
    signedIn(type);
    renderAt(`/portal/${type}/handbook`);
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    for (const text of [...has, "Price Center West Ballroom", "in person only", "Bring a government-issued ID.", "info@ds3.club"]) await shows(text);
    for (const text of hasNot) expect(main().textContent).not.toContain(text);
    expect(main().textContent).not.toContain("student ID");
  });

  it("hackers: who can attend and both IDs, with recent graduates", async () => {
    signedIn("hacker");
    renderAt("/portal/hacker/overview");
    await shows("Hackers must be 18 or older by January 16, 2027, and be college students (undergraduate or graduate) or recent graduates.");
    await shows("Bring a student ID and a government-issued ID. You need both to check in.");
    await shows("Recent graduates can bring their student ID or other proof of their university.");
  });

  // What the 2026 demo handbook had and 2027 doesn't: dates, venue, links, rules and contacts.
  const LEFTOVERS = /2026|April|Rec Gym|Demo content|datahacks@ucsd\.edu|TWO tracks|own judges|dataset|menu|Devpost|Discord|Instagram/i;
  const PAGES = [
    ...HACKER_GUIDE_SLUGS.map(slug => ["hacker", slug]),
    ["mentor", "handbook"], ["judge", "handbook"], ["hybrid", "handbook"],
  ];

  it.each(PAGES)("%s /%s: nothing left from 2026, and only portal and email links", async (type, page) => {
    signedIn(type);
    renderAt(`/portal/${type}/${page}`);
    await waitFor(() => expect(main().querySelector("h1")).not.toBeNull());
    expect(main().textContent).not.toMatch(LEFTOVERS);
    for (const a of main().querySelectorAll("a[href]")) {
      expect(a.getAttribute("href")).toMatch(new RegExp(`^(#|/portal/${type}/|mailto:info@ds3\\.club$)`));
    }
  });
});

describe("people who can't open a portal", () => {
  it("signed out -> login", async () => {
    renderAt("/portal");
    await waitFor(() => expect(at()).toBe("/login/hacker"));
  });

  it("signed out on the judge portal -> judge login", async () => {
    renderAt("/portal/judge");
    await waitFor(() => expect(at()).toBe("/login/judge"));
  });

  it("no application yet -> Apply", async () => {
    signedIn("mentor");
    supabase.rows = [];
    renderAt("/portal");
    await waitFor(() => expect(at()).toBe("/portal/apply"));
  });

  it("hackers get their own section", async () => {
    signedIn("hacker");
    renderAt("/portal");
    await waitFor(() => expect(at()).toBe("/portal/hacker"));
    expect(await screen.findByRole("link", { name: /Overview/ })).toBeInTheDocument();
  });

  it("Supabase error", async () => {
    signedIn("mentor");
    supabase.queryError = { message: "boom" };
    renderAt("/portal");
    expect(await screen.findByText("We couldn't load your portal")).toBeInTheDocument();
    expect(screen.queryByText("boom")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("can't reach Supabase: plain English, not 'TypeError: Failed to fetch'", async () => {
    signedIn("mentor");
    supabase.queryError = { message: "TypeError: Failed to fetch" };
    renderAt("/portal");
    expect(await screen.findByText(/couldn't reach DataHacks/)).toBeInTheDocument();
    expect(screen.queryByText(/TypeError/)).toBeNull();
  });

  it("a deep link comes back after sign-in", async () => {
    supabase.session = null;
    renderAt("/portal/mentor/handbook");
    await waitFor(() => expect(at()).toBe("/login/mentor"));
    expect(new URLSearchParams(screen.getByTestId("search").textContent!).get("next")).toBe("/portal/mentor/handbook");
  });

  it("a mentor or judge link with no application yet opens the mentor/judge form", async () => {
    signedIn("mentor");
    supabase.rows = [];
    localStorage.removeItem("datahacks.applyAs");
    renderAt("/portal/judge");
    await waitFor(() => expect(at()).toBe("/portal/apply/mentor-judge"));
  });
});
