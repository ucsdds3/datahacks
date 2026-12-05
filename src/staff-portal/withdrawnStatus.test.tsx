import { describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// An application an organizer withdrew (*_withdraw_and_edit.sql): what the applicant's portal shows.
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
import { toStatus } from "./useStaffAccess";

const dashboard = (status: string) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/portal/hacker?preview&status=${status}`]}>
        <Routes>
          <Route path="/portal/hacker" element={<StaffPortalLayout portal="hacker" />}>
            <Route index element={<Dashboard />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("a withdrawn application", () => {
  it("reads as withdrawn, not under review", () => {
    expect(toStatus("withdrawn")).toBe("withdrawn");
    expect(toStatus("submitted")).toBe("pending");
    expect(toStatus("accepted")).toBe("accepted");
  });

  it("says so on the status page, with who to ask, and nothing to sign or opt into", async () => {
    // With MLH on (dev preview), so its card would show if it were offered.
    window.history.replaceState(null, "", "/?preview&mlh");
    try {
      dashboard("pending");
      expect(await screen.findByRole("region", { name: "One more step: MLH" })).toBeInTheDocument();
      cleanup();

      dashboard("withdrawn");
      await screen.findByText(/Hello/);
      expect(screen.getAllByText("Withdrawn").length).toBeGreaterThan(0);
      expect(screen.getByText("Your application was withdrawn. Questions? Email info@ds3.club.")).toBeInTheDocument();
      expect(screen.queryByText(/Liability waiver/)).not.toBeInTheDocument();
      expect(screen.queryByRole("switch")).not.toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "One more step: MLH" })).not.toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });
});
