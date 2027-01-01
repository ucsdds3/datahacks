import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// sign-in -> /portal -> Supabase says what they applied as -> that portal.
const supabase = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string } },
  rows: [] as unknown[],
  queryError: null as null | { message: string },
  /** What my_travel_reimbursement answers: the signed-in hacker's own amount, or null. */
  travel: null as number | null,
  /** event_roles rows for the signed-in person at the current event. */
  roles: [] as { role: string }[],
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
        : table === "event_roles" ? { data: supabase.roles, error: null }
        : { data: supabase.rows, error: supabase.queryError };
      const query = {
        select: () => query, eq: () => query, in: () => query, order: () => query, limit: result, maybeSingle: result,
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => result().then(resolve, reject),
      };
      return query;
    },
    functions: { invoke: async () => ({ data: null, error: null }) },
    rpc: async (fn: string) => ({ data: fn === "my_travel_reimbursement" ? supabase.travel : null, error: null }),
  },
}));

import { AuthProvider } from "@/context/AuthContext";
import PortalHome from "./StaffGate";
import StaffPortalLayout from "./StaffPortalLayout";
import Dashboard from "./Dashboard";
import Handbook from "./Handbook";
import HackerGuide from "./HackerGuide";
import { HACKER_GUIDE_SLUGS, HACKER_PORTAL_PAGES, STAFF_RUN_OF_SHOW } from "./config";
import { travelSentence } from "../../supabase/functions/_shared/travel";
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
            <Route path="/portal/organizer" element={<h1>organizer console</h1>} />
            {(["hacker", "mentor", "judge", "hybrid"] as const).map(portal => (
              <Route key={portal} path={`/portal/${portal}`} element={<StaffPortalLayout portal={portal} />}>
                <Route index element={<Dashboard />} />
                <Route path="handbook" element={<Handbook />} />
                <Route path="questions" element={<h1>application page</h1>} />
                <Route path="schedule" element={<h1>run of show page</h1>} />
                <Route path="waiver" element={<h1>waiver page</h1>} />
                {portal === "hacker" && <Route path="mentors" element={<h1>mentors page</h1>} />}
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
const SHIPPED_PAGES = { ...HACKER_PORTAL_PAGES };
/** Switches hidden hacker pages back on for one test (config.ts HACKER_PORTAL_PAGES). */
const switchOn = (pages: Partial<typeof HACKER_PORTAL_PAGES>) => Object.assign(HACKER_PORTAL_PAGES, pages);
const ALL_ON = { overview: true, tracks: true, mentors: true, runOfShow: true };

beforeEach(() => {
  supabase.session = null;
  supabase.rows = [];
  supabase.queryError = null;
  supabase.travel = null;
  supabase.roles = [];
  Object.assign(HACKER_PORTAL_PAGES, SHIPPED_PAGES);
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

describe("organizers always land on the console", () => {
  it("an organizer with no application goes to the console", async () => {
    supabase.session = { user: { id: "u1", email: "org@example.com" } };
    supabase.roles = [{ role: "organizer" }];
    renderAt("/portal");
    await waitFor(() => expect(at()).toBe("/portal/organizer"));
  });

  it.each([["hacker"], ["judge"], ["hybrid"]])("an organizer who also applied as a %s still goes to the console", async type => {
    signedIn(type);
    supabase.roles = [{ role: "organizer" }];
    renderAt("/portal");
    await waitFor(() => expect(at()).toBe("/portal/organizer"));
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

describe("the hacker portal's pages", () => {
  const nav = () => within(screen.getByRole("navigation", { name: "Portal" }));
  const links = () => nav().getAllByRole("link").map(a => a.textContent?.trim());
  const items = () => [...screen.getByRole("navigation", { name: "Portal" }).querySelectorAll(".sp-nav-link")].map(el => el.textContent?.trim());

  it("ships with Overview, Tracks & judging and Mentors hidden and Run of show greyed out", () => {
    expect(SHIPPED_PAGES).toEqual({ overview: false, tracks: false, mentors: false, runOfShow: false });
  });

  it("an accepted hacker gets Status, Liability Waiver and a greyed-out Run of show, in one flat list", async () => {
    signedIn("hacker");
    renderAt("/portal/hacker");
    await screen.findByText("Hello, Jane Doe!");
    expect(items()).toEqual(["Status", "Liability Waiver", "Team", "Run of show"]);
    expect(links()).toEqual(["Status", "Liability Waiver", "Team"]);
    expect(nav().queryByRole("group")).toBeNull();
    expect(document.querySelector(".sp-nav-group, .sp-nav-group-label")).toBeNull();
    expect(nav().queryByText(/^(Application|Event info)$/i)).not.toBeInTheDocument();
  });

  it("Run of show is there but isn't a link: nothing to click, focus or follow", async () => {
    signedIn("hacker");
    renderAt("/portal/hacker");
    await screen.findByText("Hello, Jane Doe!");
    const item = nav().getByText("Run of show");
    expect(item.tagName).toBe("SPAN");
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveClass("disabled");
    expect(item).not.toHaveAttribute("href");
    expect(item).not.toHaveAttribute("tabindex");
    expect(item.closest("a")).toBeNull();
    expect(nav().queryByRole("link", { name: "Run of show" })).toBeNull();
  });

  it("Travel shows, between the waiver and the run of show, only to a hacker with an amount", async () => {
    signedIn("hacker");
    supabase.travel = 100;
    renderAt("/portal/hacker");
    await screen.findByText("Hello, Jane Doe!");
    await waitFor(() => expect(items()).toEqual(["Status", "Liability Waiver", "Team", "Travel", "Run of show"]));
  });

  it("the Travel page states their amount, the project requirement, and nothing unconfirmed", async () => {
    signedIn("hacker");
    supabase.travel = 150;
    renderAt("/portal/hacker/travel");
    expect(await screen.findByRole("heading", { level: 1, name: "Travel" })).toBeInTheDocument();
    const main = document.querySelector("main")!;
    expect(main.textContent).toContain("You're eligible for up to $150 in travel reimbursement.");
    expect(main.textContent).toContain("Congrats! You're eligible for up to $150 in travel reimbursement.");
    expect(main.textContent).toContain("To receive it, you need to submit a project at DataHacks.");
    expect(main.textContent).toContain("We'll post the details on this page soon");
    expect(main.textContent).not.toMatch(/draft|coming soon|to be confirmed|isn't guaranteed|case by case|run of show|overview/i);
    expect(at()).toBe("/portal/hacker/travel");
  });

  it.each([
    ["no amount", null], ["an amount of 0", 0], ["something that isn't an amount", "100" as unknown as number],
  ])("a hacker with %s has no Travel tab and can't open the page by its address", async (_, travel) => {
    signedIn("hacker");
    supabase.travel = travel;
    renderAt("/portal/hacker/travel");
    await waitFor(() => expect(at()).toBe("/portal/hacker"));
    await screen.findByText("Hello, Jane Doe!");
    expect(items()).toEqual(["Status", "Liability Waiver", "Team", "Run of show"]);
    expect(screen.queryByText(/travel reimbursement/i)).not.toBeInTheDocument();
  });

  it.each(["pending", "waitlisted", "rejected", "withdrawn"])("a %s hacker gets Status only, even if the database had an amount", async status => {
    signedIn("hacker", status);
    supabase.travel = 100;
    renderAt("/portal/hacker/travel");
    await waitFor(() => expect(at()).toBe("/portal/hacker"));
    await screen.findByText("Hello, Jane Doe!");
    expect(items()).toEqual(["Status"]);
  });

  it.each(["questions", "schedule", "overview", "tracks", "mentors", "handbook"])("/portal/hacker/%s goes to Status", async page => {
    signedIn("hacker");
    supabase.travel = 100;
    renderAt(`/portal/hacker/${page}`);
    await waitFor(() => expect(at()).toBe("/portal/hacker"));
    expect(await screen.findByText("Hello, Jane Doe!")).toBeInTheDocument();
    expect(screen.queryByText(/application page|run of show page|mentors page/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: /Overview|Tracks/ })).not.toBeInTheDocument();
  });

  it("before a decision, the old Application page goes to Status too", async () => {
    signedIn("hacker", "pending");
    renderAt("/portal/hacker/questions");
    await waitFor(() => expect(at()).toBe("/portal/hacker"));
    expect(await screen.findByText("Application submitted")).toBeInTheDocument();
    expect(screen.queryByText("application page")).not.toBeInTheDocument();
  });

  it("the waiver page still opens", async () => {
    signedIn("hacker");
    renderAt("/portal/hacker/waiver");
    expect(await screen.findByRole("heading", { name: "waiver page" })).toBeInTheDocument();
  });

  it("each hidden page comes back with its switch", async () => {
    switchOn(ALL_ON);
    signedIn("hacker");
    supabase.travel = 100;
    renderAt("/portal/hacker");
    await screen.findByText("Hello, Jane Doe!");
    await waitFor(() => expect(links()).toEqual(["Status", "Overview", "Liability Waiver", "Team", "Travel", "Run of show", "Tracks & judging", "Mentors"]));
    expect(nav().getByRole("link", { name: "Run of show" })).toHaveAttribute("href", "/portal/hacker/schedule");
  });

  it.each([["overview", "Overview"], ["tracks", "Tracks & judging"]] as const)("switched on, /%s opens", async (slug, title) => {
    switchOn({ [slug]: true });
    signedIn("hacker");
    renderAt(`/portal/hacker/${slug}`);
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeInTheDocument();
    expect(at()).toBe(`/portal/hacker/${slug}`);
  });

  it("switched on, the run of show page opens", async () => {
    switchOn({ runOfShow: true });
    signedIn("hacker");
    renderAt("/portal/hacker/schedule");
    expect(await screen.findByRole("heading", { name: "run of show page" })).toBeInTheDocument();
  });

  it("the pages stay closed until they're accepted, whatever is switched on", async () => {
    switchOn(ALL_ON);
    signedIn("hacker", "pending");
    renderAt("/portal/hacker/tracks");
    await waitFor(() => expect(at()).toBe("/portal/hacker"));
    expect(screen.queryByRole("link", { name: /Tracks|Mentors/ })).not.toBeInTheDocument();
    expect(items()).toEqual(["Status"]);
  });

  it("mentors keep their handbook", async () => {
    signedIn("mentor");
    renderAt("/portal/mentor/handbook");
    expect(await screen.findByRole("heading", { level: 1, name: "Mentor Handbook" })).toBeInTheDocument();
    expect(nav().queryByRole("link", { name: "Overview" })).not.toBeInTheDocument();
  });
});

describe("mentors' and judges' run of show is down until it's reviewed", () => {
  const nav = () => within(screen.getByRole("navigation", { name: "Portal" }));
  const links = () => nav().getAllByRole("link").map(a => a.textContent?.trim());

  it("ships switched off", () => {
    expect(STAFF_RUN_OF_SHOW).toBe(false);
  });

  it.each([
    ["mentor", "Mentor Handbook"],
    ["judge", "Judge Handbook"],
    ["hybrid", "Mentor & Judge Handbook"],
  ])("an accepted %s has no Run of show, and its address goes to Status", async (type, handbook) => {
    signedIn(type);
    renderAt(`/portal/${type}/schedule`);
    await waitFor(() => expect(at()).toBe(`/portal/${type}`));
    await waitFor(() => expect(links()).toContain(handbook));
    expect(links()).not.toContain("Run of show");
    expect(screen.queryByRole("heading", { name: "run of show page" })).not.toBeInTheDocument();
  });
});

describe("the handbook has the 2027 details", () => {
  const main = () => document.querySelector("main")!;
  const shows = async (text: string) => waitFor(() => expect(main().textContent).toContain(text));
  // The mentor/judge acceptance email's wording.
  const MENTORING = "We need you on Saturday, January 16, from 12:00 to 4:00 PM. Coffee is served the whole time, and lunch is at 1:00 PM.";
  const JUDGING = "We need you on Sunday, January 17, from 12:00 to 4:00 PM. It starts with a campus tour from 12:00 to 1:00, then judge onboarding at 1:00 PM, when we'll serve you food.";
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
    switchOn(ALL_ON);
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
    switchOn(ALL_ON);
    supabase.travel = 100;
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
    expect(await screen.findByRole("link", { name: "Liability Waiver" })).toBeInTheDocument();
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
