import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

// Where /auth/callback sends someone after Google: organizers always to the console.
const db = vi.hoisted(() => ({
  organizer: false,
  application: null as null | { id: string },
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: "u1", email: "org@example.com" } } } }) },
    from: (table: string) => {
      const result = async () =>
        table === "events" ? { data: { id: "event-1" }, error: null }
        : table === "event_roles" ? { data: db.organizer ? { role: "organizer" } : null, error: null }
        : { data: db.application, error: null };
      const query = {
        select: () => query, eq: () => query, limit: () => query, maybeSingle: result,
        upsert: async () => ({ error: null }),
      };
      return query;
    },
  },
}));

import AuthCallback from "./AuthCallback";

const Where = () => <div data-testid="where">{useLocation().pathname}</div>;

function renderCallback(search: string) {
  render(
    <MemoryRouter initialEntries={[`/auth/callback?${search}`]}>
      <Routes>
        <Route path="/auth/callback" element={<AuthCallback />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const landed = () => waitFor(() => expect(screen.getByTestId("where")).toBeTruthy()).then(() => screen.getByTestId("where").textContent);

beforeEach(() => {
  db.organizer = false;
  db.application = null;
  localStorage.clear();
});

describe("after Google sign-in", () => {
  it.each([["hacker"], ["staff"], ["organizer"]])("an organizer who used the %s button goes to the console", async as => {
    db.organizer = true;
    renderCallback(`as=${as}`);
    expect(await landed()).toBe("/portal/organizer");
  });

  it("an organizer who also applied still goes to the console, not their portal", async () => {
    db.organizer = true;
    db.application = { id: "app-1" };
    renderCallback("as=staff&next=%2Fportal%2Fjudge%2Fwaiver");
    expect(await landed()).toBe("/portal/organizer");
  });

  it("someone new from the hacker button goes to the hacker form", async () => {
    renderCallback("as=hacker");
    expect(await landed()).toBe("/portal/apply/hacker");
  });

  it("someone new from the mentor/judge button goes to that form", async () => {
    renderCallback("as=staff");
    expect(await landed()).toBe("/portal/apply/mentor-judge");
  });

  it("an applicant goes back to the portal page that sent them to sign in", async () => {
    db.application = { id: "app-1" };
    renderCallback("as=hacker&next=%2Fportal%2Fhacker%2Fwaiver");
    expect(await landed()).toBe("/portal/hacker/waiver");
  });

  it("the organizer button for a non-organizer still opens the console, which says organizers only", async () => {
    renderCallback("as=organizer");
    expect(await landed()).toBe("/portal/organizer");
  });

  it("approving an AI assistant goes back to the consent page, organizer or not", async () => {
    db.organizer = true;
    renderCallback(`as=hacker&next=${encodeURIComponent("/oauth/consent?authorization_id=abc")}`);
    expect(await landed()).toBe("/oauth/consent");
  });
});
