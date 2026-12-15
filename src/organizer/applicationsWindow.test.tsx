import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const db = vi.hoisted(() => ({ event: null as null | Record<string, unknown>, error: null as null | { message: string } }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    from: () => {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => (db.error ? { data: null, error: db.error } : { data: db.event, error: null }) };
      return query;
    },
  },
}));

import ApplicationsWindowNote, { windowLabel } from "./ApplicationsWindow";

const CLOSE = "2026-12-22T07:59:59.000Z"; // Monday December 21, 2026, 11:59:59 PM Pacific

beforeEach(() => {
  db.event = { id: "event-1", applications_open: true, applications_open_at: null, applications_close_at: CLOSE };
  db.error = null;
});

describe("the console's hacker applications line", () => {
  it("says open with the close time, closed after it, and closed when the switch is off", () => {
    const w = { open: true, opensAt: null, closesAt: CLOSE };
    expect(windowLabel(w, new Date("2026-12-20T00:00:00Z"))).toBe("Open · close December 21 at 11:59 PM Pacific");
    expect(windowLabel(w, new Date("2026-12-22T08:01:58Z"))).toBe("Open · close December 21 at 11:59 PM Pacific");
    expect(windowLabel(w, new Date("2026-12-22T08:01:59Z"))).toBe("Closed December 21 at 11:59 PM Pacific");
    expect(windowLabel({ ...w, open: false }, new Date("2026-12-20T00:00:00Z"))).toBe("Closed");
    expect(windowLabel({ ...w, closesAt: null }, new Date("2999-01-01T00:00:00Z"))).toBe("Open · no close time");
  });

  it("shows the event's state and close time, with the grace behind an (i)", async () => {
    db.event!.applications_close_at = "2999-12-22T07:59:59.000Z";
    render(<ApplicationsWindowNote />);
    const line = await screen.findByRole("group", { name: "Hacker applications" });
    expect(line.textContent).toContain("Open · close December 21 at 11:59 PM Pacific");
    expect(screen.getByRole("button", { name: "About the close time" })).toBeInTheDocument();
    expect(document.body.textContent).toContain("still taken for 2 minutes after this");
  });

  it("has no (i) with no close time, and shows nothing when the event can't be read", async () => {
    db.event!.applications_close_at = null;
    const first = render(<ApplicationsWindowNote />);
    expect((await screen.findByRole("group", { name: "Hacker applications" })).textContent).toContain("Open · no close time");
    expect(screen.queryByRole("button", { name: "About the close time" })).toBeNull();
    first.unmount();
    db.error = { message: "network down" };
    const { container } = render(<ApplicationsWindowNote />);
    await new Promise(r => setTimeout(r, 20));
    expect(container.innerHTML).toBe("");
  });
});
