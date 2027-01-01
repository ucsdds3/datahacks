import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The waiver page while it waits for a signature made on DocuSign (PowerForm mode): it asks the
// database again when the tab is looked at and on a slow poll, and stops once the waiver is on file.
const db = vi.hoisted(() => ({ signed: false, reads: 0 }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));
vi.mock("./waiverFunction", () => ({
  callWaiverFunction: vi.fn(),
  fetchWaiverOnFile: vi.fn(async () => { db.reads++; return db.signed; }),
}));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ session: { user: { id: "u1", email: "sam@example.com", user_metadata: {} } } }) }));
vi.mock("@/portal/receivedEmail", () => ({ useReceivedEmailCheck: () => {} }));

import { StaffPortalProvider } from "./StaffPortalContext";
import Waiver from "./Waiver";
import { WAIVER_RECHECK_MS } from "./waiverRecheck";
import { DOCUSIGN } from "./config";
import type { StaffApplication } from "./useStaffAccess";

const application = { id: "app-1", type: "hacker", status: "accepted", firstName: "Sam", lastName: "Example", email: "sam@example.com", submittedAt: null } as unknown as StaffApplication;

function renderPage(status = "accepted", preview = false) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/portal/hacker/waiver"]}>
        <StaffPortalProvider application={{ ...application, status } as StaffApplication} preview={preview}>
          <Waiver />
        </StaffPortalProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const setVisibility = (state: "visible" | "hidden") =>
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });

const shipped = { ...DOCUSIGN };
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  db.signed = false;
  db.reads = 0;
  Object.assign(DOCUSIGN, shipped, { mode: "powerform", waiverPublished: true });
  setVisibility("visible");
});
afterEach(() => {
  vi.useRealTimers();
  Object.assign(DOCUSIGN, shipped);
});

describe("the waiver page picks a new signature up by itself", () => {
  it("says it shows within a few minutes, not a day", async () => {
    renderPage();
    await flush();
    expect(screen.getByText(/Signed\? It shows here within a few minutes\. DocuSign also emails you a copy/)).toBeInTheDocument();
  });

  it("re-checks on a slow poll, shows Signed when it's recorded, then stops", async () => {
    renderPage();
    await flush();
    expect(db.reads).toBe(1);
    expect(screen.getByText("Not on file yet")).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(WAIVER_RECHECK_MS); });
    expect(db.reads).toBe(2);
    expect(screen.getByText("Not on file yet")).toBeInTheDocument();

    db.signed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIVER_RECHECK_MS); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); }); // the read's answer reaches the page
    expect(db.reads).toBe(3);
    expect(screen.getByText("Signed")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Waiver on file" })).toBeInTheDocument();

    // On file: no more polling, and coming back to the tab doesn't ask either.
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIVER_RECHECK_MS * 4); });
    act(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); }); // the read's answer reaches the page
    expect(db.reads).toBe(3);
  });

  it("re-checks when the tab is looked at again", async () => {
    renderPage();
    await flush();
    expect(db.reads).toBe(1);

    db.signed = true;
    setVisibility("hidden");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await flush();
    expect(db.reads).toBe(1); // leaving the tab asks nothing

    setVisibility("visible");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await flush();
    expect(db.reads).toBe(2);
    expect(screen.getByText("Signed")).toBeInTheDocument();
  });

  it("re-checks when the window gets focus back", async () => {
    renderPage();
    await flush();
    db.signed = true;
    act(() => { window.dispatchEvent(new Event("focus")); });
    await flush();
    expect(db.reads).toBe(2);
    expect(screen.getByText("Signed")).toBeInTheDocument();
  });

  it("doesn't poll while the tab is hidden", async () => {
    renderPage();
    await flush();
    setVisibility("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIVER_RECHECK_MS * 3); });
    expect(db.reads).toBe(1);
  });

  it("stops when the page is left", async () => {
    const page = renderPage();
    await flush();
    page.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIVER_RECHECK_MS * 3); });
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(db.reads).toBe(1);
  });

  it("never polls in the dev preview", async () => {
    renderPage("accepted", true);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(WAIVER_RECHECK_MS * 3); });
    act(() => { window.dispatchEvent(new Event("focus")); });
    await flush();
    expect(db.reads).toBe(0);
  });
});
