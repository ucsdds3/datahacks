import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The organizer's own waiver row, as "waivers self read" returns it.
const db = vi.hoisted(() => ({
  row: null as null | { signed_at: string },
  error: null as null | { message: string },
  reads: 0,
  filters: [] as [string, string][],
}));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: (column: string, value: string) => { db.filters.push([column, value]); return query; },
        maybeSingle: async () => {
          db.reads += 1;
          return table === "waivers" ? { data: db.row, error: db.error } : { data: null, error: null };
        },
      };
      return query;
    },
  },
}));

import OrganizerWaiverBanner from "./OrganizerWaiverBanner";
import { googleName } from "./teamWaivers";

function renderBanner() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <OrganizerWaiverBanner eventId="event-1" userId="user-1" email="pat@example.com" name="Pat Organizer" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  db.row = null;
  db.error = null;
  db.reads = 0;
  db.filters = [];
});

describe("organizer waiver banner", () => {
  it("asks an organizer with no waiver to sign the PowerForm, filled in with their name and login email", async () => {
    renderBanner();
    expect(await screen.findByText("Your waiver isn't on file")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /Sign the waiver/ });
    const url = new URL(link.getAttribute("href")!);
    expect(url.hostname).toBe("www.docusign.net");
    expect(url.searchParams.get("Participant_UserName")).toBe("Pat Organizer");
    expect(url.searchParams.get("Participant_Email")).toBe("pat@example.com");
    // No application, so no DataHacks id: the completion email is matched by that login email.
    expect(url.searchParams.has("datahacks_id")).toBe(false);
    expect(link).toHaveAttribute("target", "_blank");
    expect(db.filters).toEqual([["event_id", "event-1"], ["user_id", "user-1"]]);
  });

  it("shows nothing once the waiver is on file", async () => {
    db.row = { signed_at: "2026-12-31T20:00:00Z" };
    const { container } = renderBanner();
    await waitFor(() => expect(db.reads).toBe(1));
    expect(container).toBeEmptyDOMElement();
  });

  it("shows nothing when the waiver can't be read, so the console works as normal", async () => {
    db.error = { message: "offline" };
    const { container } = renderBanner();
    await waitFor(() => expect(db.reads).toBe(1));
    expect(container).toBeEmptyDOMElement();
  });

  it("goes away by itself when they come back to the tab after signing", async () => {
    renderBanner();
    expect(await screen.findByText("Your waiver isn't on file")).toBeInTheDocument();
    db.row = { signed_at: "2026-12-31T20:05:00Z" };
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.queryByText("Your waiver isn't on file")).toBeNull());
  });
});

describe("googleName", () => {
  it("takes Google's full name, else its name, else nothing", () => {
    expect(googleName({ full_name: " Ana Ruiz ", name: "Ana" })).toBe("Ana Ruiz");
    expect(googleName({ name: "Ana" })).toBe("Ana");
    expect(googleName({})).toBe("");
    expect(googleName(undefined)).toBe("");
  });
});
