import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import Stats, { STATS_TITLE } from "./Stats";

const SAMPLE = {
  event: "DH27",
  hackers: 180, schools: 23, first_time: 81, attended_before: 30, countries: 3, mentors_judges: 12,
  accounts: 250, accounts_submitted: 190,
  top_schools: [{ label: "University of California, San Diego", count: 96 }, { label: "San Diego State University", count: 11 }, { label: "Other", count: 73 }],
  levels: [{ label: "Undergraduate (3+ year: bachelor's)", count: 150 }, { label: "Other", count: 30 }],
  majors: [
    { label: "Data Science", count: 70 }, { label: "Computer Science", count: 60 },
    { label: "Other", count: 50, more: [{ label: "Cognitive Science", count: 9 }, { label: "Economics", count: 6 }], rest: 35 },
  ],
  graduation_years: [{ label: "2028", count: 70 }, { label: "2027", count: 60 }, { label: "Other", count: 50 }],
  food: [{ label: "Boba", count: 40 }, { label: "Pizza", count: 12 }, { label: "Other", count: 90 }],
  activities: [{ label: "Smash Bros", count: 15 }, { label: "Poker", count: 9 }],
  per_day: [
    { date: "2026-11-03", count: 120, total: 120 },
    { date: "2026-11-04", count: 0, total: 120 },
    { date: "2026-11-05", count: 60, total: 180 },
  ],
};
const EMPTY = { ...SAMPLE, hackers: 0, schools: 0, first_time: 0, attended_before: 0, countries: 0, top_schools: [], levels: [], graduation_years: [], per_day: [] };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/stats"]}><Stats /></MemoryRouter>
    </QueryClientProvider>,
  );
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon.jwt.key");
  fetchMock = vi.fn(async () => json(200, SAMPLE));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("live stats page", () => {
  it("shows the counts and the lists, with no applicant goal", async () => {
    renderPage();
    expect(await screen.findByText("hacker applications so far")).toBeInTheDocument();
    expect(document.title).toBe(STATS_TITLE);
    expect(STATS_TITLE).toBe("DataHacks 2027 · Live stats");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("DataHacks 2027 live stats");
    expect(screen.getByText("Live")).toBeInTheDocument();

    const cards = screen.getByRole("heading", { name: "Overview" }).parentElement!;
    expect(within(cards).getByText("180")).toBeInTheDocument();
    expect(within(cards).getByText("45%")).toBeInTheDocument(); // 81 of 180 first-timers
    expect(within(cards).getByText("81 applicants are new to hackathons")).toBeInTheDocument();
    expect(screen.queryByText(/goal/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByText("From 3 countries · 30 have been to DataHacks before")).toBeInTheDocument();

    const schools = screen.getByRole("region", { name: "Top schools" });
    expect(within(schools).getAllByRole("listitem").map(li => li.textContent)).toEqual([
      "University of California, San Diego96", "San Diego State University11", "Other73",
    ]);
    // Graduation years in calendar order, Other last.
    const years = screen.getByRole("region", { name: "Graduation year" });
    expect(within(years).getAllByRole("listitem").map(li => li.textContent)).toEqual(["202760", "202870", "Other50"]);
    // A list with nothing big enough to name says so.
    expect(within(screen.getByRole("region", { name: "Level of study" })).queryByText(/Not enough applications yet/)).not.toBeInTheDocument();

    // The chart's table, for screen readers.
    expect(screen.getByRole("table", { name: "Hacker applications by day" })).toBeInTheDocument();
    expect(screen.getByText(/Last updated .* · refreshes every 60 seconds/)).toBeInTheDocument();
    for (const link of screen.getAllByRole("link", { name: "Apply now" })) expect(link).toHaveAttribute("href", "/apply/");
    expect(screen.getByRole("link", { name: "DataHacks home" })).toHaveAttribute("href", "/");
  });

  it("the Overview tracks accounts made this cycle against hacker and mentor/judge applications, apart", async () => {
    renderPage();
    const overview = (await screen.findByRole("heading", { name: "Overview" })).parentElement!;
    const funnel = within(overview).getByRole("region", { name: "From account to application" });
    // The same counts as the cards above: 180 hackers, 12 mentors and judges.
    expect(within(funnel).getAllByRole("listitem").map(li => li.textContent)).toEqual([
      "Accounts created250", "Hacker applications180 of 250 (72%)", "Mentor & judge applications12 of 250 (5%)",
    ]);
    // The explanation sits behind an "i", tied to it for screen readers.
    const info = within(funnel).getByRole("button", { name: "About accounts and applications" });
    expect(info).toHaveAccessibleDescription(/organizers who haven't applied/);
  });

  it("an \"i\" opens its note on a tap or keyboard focus, and closes on Escape, a second tap or a tap elsewhere", async () => {
    renderPage();
    const info = await screen.findByRole("button", { name: "About applications over time" });
    const tip = info.parentElement!;
    expect(tip).not.toHaveClass("open");
    fireEvent.click(info);
    expect(tip).toHaveClass("open");
    fireEvent.click(info);
    expect(tip).not.toHaveClass("open");
    fireEvent.focus(info);
    expect(tip).toHaveClass("open");
    fireEvent.keyDown(info, { key: "Escape" });
    expect(tip).not.toHaveClass("open");
    // A tap opens it; a tap anywhere else closes it.
    fireEvent.click(info);
    expect(tip).toHaveClass("open");
    fireEvent.pointerDown(document.body);
    expect(tip).not.toHaveClass("open");
    expect(info).toHaveAccessibleDescription(/Each day shows how many came in that day/);
  });

  it("the chart switches between the running total and each day's applications", async () => {
    renderPage();
    const total = await screen.findByRole("button", { name: "Running total" });
    const each = screen.getByRole("button", { name: "Each day" });
    expect(total).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("group", { name: /^Running total by day\. Nov 5: 180 applications/ })).toBeInTheDocument();
    fireEvent.click(each);
    expect(each).toHaveAttribute("aria-pressed", "true");
    expect(total).toHaveAttribute("aria-pressed", "false");
    const plot = screen.getByRole("group", { name: /^New applications each day\. Nov 5: 60\./ });
    expect(plot.querySelectorAll("rect.bar")).toHaveLength(3);
    fireEvent.keyDown(plot, { key: "Home" });
    expect(screen.getByRole("group", { name: /^New applications each day\. Nov 3: 120\./ })).toBeInTheDocument();
  });

  it("shows what hackers asked for: food and activities", async () => {
    renderPage();
    const wants = (await screen.findByRole("region", { name: "What hackers want" }));
    expect(within(within(wants).getByRole("region", { name: "Food & snacks" })).getAllByRole("listitem").map(li => li.textContent))
      .toEqual(["Boba40", "Pizza12", "Other90"]);
    expect(within(within(wants).getByRole("region", { name: "Activities & mini games" })).getAllByRole("listitem").map(li => li.textContent))
      .toEqual(["Smash Bros15", "Poker9"]);
    expect(within(wants).getByRole("button", { name: "About what hackers want" })).toHaveAccessibleDescription(/grouped by keyword/);
  });

  it("Other opens to the groups of 5+ past the top, then everything else", async () => {
    renderPage();
    const majors = await screen.findByRole("region", { name: "Majors" });
    const labels = () => within(majors).getAllByRole("listitem").map(li => li.textContent);
    expect(labels()).toEqual(["Data Science70", "Computer Science60", "Other · show 2 more50"]);
    const other = within(majors).getByRole("button", { name: "Other · show 2 more" });
    expect(other).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(other);
    expect(other).toHaveAttribute("aria-expanded", "true");
    expect(labels()).toEqual(["Data Science70", "Computer Science60", "Other · hide50", "Cognitive Science9", "Economics6", "Everything else35"]);
    fireEvent.click(other);
    expect(labels()).toHaveLength(3);
    // An Other with nothing named inside it stays a plain row.
    const schools = screen.getByRole("region", { name: "Top schools" });
    expect(within(schools).queryByRole("button")).not.toBeInTheDocument();
  });

  it("before the database sends food and activities, that section stays out", async () => {
    fetchMock.mockImplementation(async () => json(200, { ...SAMPLE, food: undefined, activities: undefined }));
    renderPage();
    expect(await screen.findByText("hacker applications so far")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "What hackers want" })).not.toBeInTheDocument();
  });

  it("before the database sends the accounts counts, the rest of the page shows without them", async () => {
    fetchMock.mockImplementation(async () => json(200, { ...SAMPLE, accounts: undefined, accounts_submitted: undefined }));
    renderPage();
    expect(await screen.findByText("hacker applications so far")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Top schools" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "From account to application" })).not.toBeInTheDocument();
    expect(screen.queryByText("Accounts created")).not.toBeInTheDocument();
  });

  it("Refresh fetches again", async () => {
    renderPage();
    await screen.findByText("hacker applications so far");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByRole("button", { name: "Refresh" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("no applications yet: says applications just opened, with Apply", async () => {
    fetchMock.mockImplementation(async () => json(200, EMPTY));
    renderPage();
    expect(await screen.findByRole("heading", { name: "Applications just opened" })).toBeInTheDocument();
    expect(screen.queryByText("hacker applications so far")).not.toBeInTheDocument();
    const apply = screen.getAllByRole("link", { name: "Apply now" });
    expect(apply).toHaveLength(2);
    for (const link of apply) expect(link).toHaveAttribute("href", "/apply/");
  });

  it("stats switched off: says they're paused, with no numbers", async () => {
    fetchMock.mockImplementation(async () => json(400, { code: "P0002", message: "There are no public stats for that event." }));
    renderPage();
    expect(await screen.findByRole("heading", { name: "Live stats are paused" })).toBeInTheDocument();
    expect(screen.getByText("Paused")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1); // not retried
  });

  it("a failure says so, and Try again recovers", async () => {
    fetchMock.mockImplementation(async () => json(503, { message: "unavailable" }));
    renderPage();
    expect(await screen.findByRole("heading", { name: "Couldn't load the stats" })).toBeInTheDocument();
    expect(screen.getByText("Offline")).toBeInTheDocument();
    fetchMock.mockImplementation(async () => json(200, SAMPLE));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("hacker applications so far")).toBeInTheDocument();
  });
});
