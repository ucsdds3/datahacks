import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The accepted hacker's Team page: teammates by email, one sensor kit per team.
const fake = vi.hoisted(() => ({
  team: {} as Record<string, unknown>,
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  rpcError: null as unknown,
  preview: false,
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: async (name: string, args: Record<string, unknown>) => {
      fake.rpcCalls.push({ name, args });
      if (fake.rpcError && name !== "my_team") return { data: null, error: fake.rpcError };
      return { data: fake.team, error: null };
    },
  },
}));
vi.mock("@/portal/event", async importOriginal => ({ ...(await importOriginal<object>()), currentEventId: async () => "event-1" }));
vi.mock("@/context/AuthContext", async importOriginal => ({
  ...(await importOriginal<object>()),
  useAuth: () => ({ session: { user: { id: "user-1" } }, loading: false }),
}));
vi.mock("./StaffPortalContext", () => ({ useStaffPortal: () => ({ preview: fake.preview }) }));

import Team from "./Team";

const me = { attendee_id: "a1", name: "Ana A", me: true };
const ben = { attendee_id: "a2", name: "Ben B", me: false };
const open = () =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Team /></QueryClientProvider>);

beforeEach(() => {
  fake.team = { on_roster: true, members: [me], sensor_kit: null };
  fake.rpcCalls.length = 0;
  fake.rpcError = null;
  fake.preview = false;
});

describe("Team page", () => {
  it("alone: lists you, no Leave button, and takes a teammate's email", async () => {
    open();
    expect(await screen.findByText("Ana A (you)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Leave team" })).toBeNull();
    expect(screen.getByText("Your team doesn't have a sensor kit out.")).toBeTruthy();
    fake.team = { on_roster: true, members: [me, ben], sensor_kit: null };
    fireEvent.change(screen.getByLabelText(/Teammate's email/), { target: { value: " ben@example.com " } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("Ben B")).toBeTruthy();
    expect(fake.rpcCalls.at(-1)).toEqual({ name: "add_teammate", args: { p_event_id: "event-1", p_email: "ben@example.com" } });
    expect((screen.getByLabelText(/Teammate's email/) as HTMLInputElement).value).toBe("");
  });

  it("says why in the database's words when an add is refused, and keeps the email", async () => {
    open();
    await screen.findByText("Ana A (you)");
    fake.rpcError = { message: "Cy C is already on another team. They can leave it on their portal first.", code: "P0001" };
    fireEvent.change(screen.getByLabelText(/Teammate's email/), { target: { value: "cy@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Cy C is already on another team. They can leave it on their portal first.");
    expect((screen.getByLabelText(/Teammate's email/) as HTMLInputElement).value).toBe("cy@example.com");
  });

  it("anyone can be removed, and you can leave", async () => {
    fake.team = { on_roster: true, members: [me, ben], sensor_kit: null };
    open();
    expect(await screen.findByRole("button", { name: "Leave team" })).toBeTruthy();
    fake.team = { on_roster: true, members: [me], sensor_kit: null };
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText("Ben B")).toBeNull());
    expect(fake.rpcCalls.at(-1)).toEqual({ name: "remove_teammate", args: { p_event_id: "event-1", p_attendee_id: "a2" } });
  });

  it("a full team has no add form, and shows the kit it holds", async () => {
    fake.team = {
      on_roster: true,
      members: [me, ben, { attendee_id: "a3", name: "Cy C", me: false }, { attendee_id: "a4", name: "Dee D", me: false }],
      sensor_kit: { item_number: "S-7", holder_id: "a2", holder: "Ben B" },
    };
    open();
    expect(await screen.findByText("Dee D")).toBeTruthy();
    expect(screen.queryByLabelText(/Teammate's email/)).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Your team has sensor kit S-7, signed out by Ben B.");
  });

  it("someone not on the check-in list yet gets no form", async () => {
    fake.team = { on_roster: false };
    open();
    expect(await screen.findByText("Your team page opens once you're on the check-in list.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("works in dev ?preview without the database", async () => {
    fake.preview = true;
    open();
    fireEvent.change(screen.getByLabelText(/Teammate's email/), { target: { value: "sam@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("sam")).toBeTruthy();
    expect(fake.rpcCalls).toEqual([]);
  });
});
