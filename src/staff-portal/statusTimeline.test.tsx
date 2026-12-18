import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The Status page's "Your application" timeline: which step is done, which is the one they're at
// (highlighted), and which is still ahead. Dev ?preview, so no sign-in or database.
vi.mock("@/lib/supabaseClient", () => {
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit"]) builder[m] = () => builder;
  builder.maybeSingle = async () => ({ data: null, error: null });
  return {
    supabase: {
      auth: {
        getSession: async () => ({ data: { session: null } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
      from: () => builder,
      rpc: async () => ({ data: null, error: null }),
    },
  };
});
vi.mock("@/portal/event", async importOriginal => ({ ...(await importOriginal<object>()), currentEventId: async () => "event-1" }));

import StaffPortalLayout from "./StaffPortalLayout";
import Dashboard from "./Dashboard";
import { TIMELINE, type PortalRole } from "./config";

function timeline(portal: PortalRole, status: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/portal/${portal}?preview&status=${status}`]}>
        <Routes>
          <Route path={`/portal/${portal}`} element={<StaffPortalLayout portal={portal} />}>
            <Route index element={<Dashboard />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const steps = [...document.querySelectorAll(".sp-progress li")];
  return Object.fromEntries(steps.map(li => [li.querySelector("strong")!.textContent, li.className || "ahead"]));
}

afterEach(() => { vi.useRealTimers(); cleanup(); });

describe("a hacker's timeline", () => {
  it("under review: that step is the current one", () => {
    expect(timeline("hacker", "pending")).toEqual({ "Application submitted": "done", "Under review": "current", Decision: "ahead", DataHacks: "ahead" });
  });

  it.each(["accepted", "waitlisted", "rejected", "withdrawn"])("%s: Decision is the current step, and DataHacks is still ahead", status => {
    expect(timeline("hacker", status)).toEqual({ "Application submitted": "done", "Under review": "done", Decision: "current", DataHacks: "ahead" });
    const current = document.querySelectorAll('.sp-progress li[aria-current="step"]');
    expect(current).toHaveLength(1);
    expect(current[0].querySelector("strong")!.textContent).toBe("Decision");
    // Only finished steps get the tick; the others keep their number.
    expect([...document.querySelectorAll(".sp-progress .sp-step-marker")].map(m => m.textContent)).toEqual(["", "", "3", "4"]);
  });

  it("accepted, once the event has started: DataHacks is the current step", () => {
    vi.useFakeTimers({ now: new Date(TIMELINE.eventStart.getTime() + 60_000), toFake: ["Date"] });
    expect(timeline("hacker", "accepted")).toEqual({ "Application submitted": "done", "Under review": "done", Decision: "done", DataHacks: "current" });
  });

  it("waitlisted or rejected stay on Decision during the event", () => {
    vi.useFakeTimers({ now: new Date(TIMELINE.eventStart.getTime() + 60_000), toFake: ["Date"] });
    expect(timeline("hacker", "waitlisted")).toMatchObject({ Decision: "current", DataHacks: "ahead" });
    cleanup();
    expect(timeline("hacker", "rejected")).toMatchObject({ Decision: "current", DataHacks: "ahead" });
  });

  it("an accepted hacker is told the two things to do, with no handbook or run of show", () => {
    timeline("hacker", "accepted");
    expect(document.body.textContent).toContain("You're in! Sign the liability waiver and tell us if you're coming.");
    expect(screen.getByText("You're in!")).toHaveClass("sp-verdict");
    expect(document.querySelector(".sp-progress")!.textContent).not.toMatch(/handbook|run of show/i);
  });
});

describe("mentors and judges keep their timeline as it was", () => {
  it.each(["mentor", "judge", "hybrid"] as const)("an accepted %s", portal => {
    expect(timeline(portal, "accepted")).toEqual({ "Application submitted": "done", "Under review": "done", Decision: "done", DataHacks: "current" });
    // The run of show is down until it's reviewed (STAFF_RUN_OF_SHOW), so it isn't promised.
    expect(document.body.textContent).toContain("You're in! The handbook and liability waiver are now open in the sidebar.");
  });

  it("a mentor under review", () => {
    expect(timeline("mentor", "pending")).toEqual({ "Application submitted": "done", "Under review": "current", Decision: "ahead", DataHacks: "ahead" });
  });
});
