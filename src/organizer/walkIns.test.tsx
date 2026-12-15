import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// A fake database: rpc answers from `fake.rpcs` and every call is recorded.
const fake = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  rpcs: {} as Record<string, (args: Record<string, unknown>) => unknown>,
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: async (name: string, args: Record<string, unknown>) => {
      fake.calls.push({ name, args });
      const answer = fake.rpcs[name];
      if (!answer) return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` } };
      try {
        return { data: answer(args), error: null };
      } catch (e) {
        return { data: null, error: e };
      }
    },
  },
}));

import WalkInsCard from "./WalkInsCard";
import { capProblem, isMissingFunction, loadToken, saveToken, type WalkIn, type WalkInOverview } from "./walkIns";

// Everyone here is made up.
const EVENT = "event-1";
const TOKEN = "0123456789abcdef".repeat(4);
const TOKEN2 = "fedcba9876543210".repeat(4);
const person = (n: number, extra: Partial<WalkIn> = {}): WalkIn => ({
  id: `walk-${n}`, attendee_id: `att-${n}`, code: `DH27-H40${n}`, name: `Walker ${n}`, email: `walker${n}@example.com`,
  school: "Example State University", emergency_contact_name: "Pat Walker", emergency_contact_phone: "(858) 555-0142",
  dietary_restrictions: null, created_at: "2027-01-16T18:00:00Z", checked_in_at: null, waiver_signed_at: null, ...extra,
});

let state: WalkInOverview;
const calls = (name: string) => fake.calls.filter(c => c.name === name);

beforeEach(() => {
  fake.calls.length = 0;
  localStorage.clear();
  state = { enabled: false, has_link: false, max_walk_ins: 50, rotated_at: null, walk_ins: [] };
  fake.rpcs = {
    walk_in_overview: () => structuredClone(state),
    set_walk_in_link: args => {
      const first = args.p_enabled === true && !state.has_link;
      if (typeof args.p_enabled === "boolean") state.enabled = args.p_enabled;
      if (typeof args.p_max_walk_ins === "number") state.max_walk_ins = args.p_max_walk_ins;
      if (first) state.has_link = true;
      return { enabled: state.enabled, max_walk_ins: state.max_walk_ins, has_link: state.has_link, ...(first ? { token: TOKEN } : {}) };
    },
    new_walk_in_link: () => { state.has_link = true; return { token: TOKEN2 }; },
    remove_walk_in: args => {
      const w = state.walk_ins.find(x => x.id === args.p_walk_in_id);
      if (!w) return { status: "not_found" };
      if (w.checked_in_at) return { status: "checked_in" };
      state.walk_ins = state.walk_ins.filter(x => x !== w);
      return { status: "removed" };
    },
    mark_waiver_seen: args => {
      const w = state.walk_ins.find(x => x.attendee_id === args.p_person_id)!;
      w.waiver_signed_at = "2027-01-16T18:30:00Z";
      return { status: "marked", signed_at: w.waiver_signed_at };
    },
  };
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

const changed = vi.fn();
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <WalkInsCard eventId={EVENT} onChanged={changed} />
  </QueryClientProvider>,
);
const theSwitch = () => screen.findByRole("switch", { name: "Walk-in link" });

describe("the cap and the missing-function check", () => {
  it("takes whole numbers from 0 to 1000", () => {
    expect(capProblem("50")).toBeNull();
    expect(capProblem("0")).toBeNull();
    expect(capProblem("")).not.toBeNull();
    expect(capProblem("2.5")).not.toBeNull();
    expect(capProblem("-1")).not.toBeNull();
    expect(capProblem("1001")).not.toBeNull();
  });

  it("knows a database without the walk-in functions", () => {
    expect(isMissingFunction({ code: "PGRST202", message: "Could not find the function public.walk_in_overview" })).toBe(true);
    expect(isMissingFunction({ code: "42501", message: "Not authorized" })).toBe(false);
  });

  it("only remembers a real secret", () => {
    saveToken(EVENT, "nope");
    expect(loadToken(EVENT)).toBeNull();
    saveToken(EVENT, TOKEN);
    expect(loadToken(EVENT)).toBe(TOKEN);
    expect(loadToken("event-2")).toBeNull();
    saveToken(EVENT, null);
    expect(loadToken(EVENT)).toBeNull();
  });
});

describe("Day of → Walk-ins", () => {
  it("is hidden on a database without the walk-in migration", async () => {
    delete fake.rpcs.walk_in_overview;
    const { container } = show();
    await waitFor(() => expect(calls("walk_in_overview")).toHaveLength(1));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("starts off, with no link shown and no helper paragraphs", async () => {
    const { container } = show();
    expect(await theSwitch()).not.toBeChecked();
    expect(screen.getByRole("heading", { name: /Walk-ins/ })).toHaveTextContent("0 of 50");
    expect(screen.queryByLabelText("Walk-in link", { selector: "input[readonly]" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Copy link/ })).toBeNull();
    expect(container.querySelectorAll("p")).toHaveLength(0);
    expect(container.querySelector(".og-hint")).toBeNull();
  });

  it("switching on makes the link, shows it, and remembers it in this browser", async () => {
    show();
    fireEvent.click(await theSwitch());
    const url = await screen.findByDisplayValue(`${window.location.origin}/walkin?k=${TOKEN}`);
    expect(url).toHaveAttribute("readonly");
    expect(calls("set_walk_in_link")[0].args).toEqual({ p_event_id: EVENT, p_enabled: true, p_max_walk_ins: null });
    expect(await theSwitch()).toBeChecked();
    expect(loadToken(EVENT)).toBe(TOKEN);
    expect(changed).toHaveBeenCalled();
  });

  it("copies the link and shows it as a QR code", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    state = { ...state, enabled: true, has_link: true };
    saveToken(EVENT, TOKEN);
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Copy link/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/walkin?k=${TOKEN}`));
    expect(await screen.findByRole("status")).toHaveTextContent("Link copied.");
    expect(screen.queryByRole("img", { name: "Walk-in link QR code" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show QR/ }));
    expect(screen.getByRole("img", { name: "Walk-in link QR code" })).toBeInTheDocument();
  });

  it("switching off sends enabled false and keeps the link for later", async () => {
    state = { ...state, enabled: true, has_link: true };
    saveToken(EVENT, TOKEN);
    show();
    fireEvent.click(await theSwitch());
    await waitFor(() => expect(calls("set_walk_in_link")).toHaveLength(1));
    expect(calls("set_walk_in_link")[0].args.p_enabled).toBe(false);
    await waitFor(async () => expect(await theSwitch()).not.toBeChecked());
    expect(loadToken(EVENT)).toBe(TOKEN);
  });

  it("New link asks first, then replaces the link shown", async () => {
    state = { ...state, enabled: true, has_link: true };
    saveToken(EVENT, TOKEN);
    show();
    (window.confirm as ReturnType<typeof vi.fn>).mockReturnValueOnce(false);
    fireEvent.click(await screen.findByRole("button", { name: "New link" }));
    expect(calls("new_walk_in_link")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "New link" }));
    expect(await screen.findByDisplayValue(`${window.location.origin}/walkin?k=${TOKEN2}`)).toBeInTheDocument();
    expect(screen.queryByDisplayValue(`${window.location.origin}/walkin?k=${TOKEN}`)).toBeNull();
    expect(loadToken(EVENT)).toBe(TOKEN2);
  });

  it("in a browser that didn't make the link, offers only New link, with the (i)", async () => {
    state = { ...state, enabled: true, has_link: true };
    show();
    expect(await screen.findByRole("button", { name: "New link" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copy link/ })).toBeNull();
    expect(screen.getByRole("button", { name: "About the link" })).toBeInTheDocument();
  });

  it("saves the cap, and refuses one out of range without asking the database", async () => {
    show();
    const input = await screen.findByLabelText("Most walk-ins");
    expect(input).toHaveValue(50);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("0 to 1000");
    expect(calls("set_walk_in_link")).toHaveLength(0);
    fireEvent.change(input, { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls("set_walk_in_link")).toHaveLength(1));
    expect(calls("set_walk_in_link")[0].args).toEqual({ p_event_id: EVENT, p_enabled: null, p_max_walk_ins: 80 });
    await waitFor(() => expect(screen.getByRole("heading", { name: /Walk-ins/ })).toHaveTextContent("0 of 80"));
  });

  it("lists who used the link, with check-in and waiver like everyone else's", async () => {
    state = {
      ...state, enabled: true, has_link: true,
      walk_ins: [person(1, { checked_in_at: "2027-01-16T18:05:00Z", waiver_signed_at: "2027-01-16T18:04:00Z", dietary_restrictions: "Vegetarian" }), person(2)],
    };
    show();
    const rows = within(await screen.findByRole("list", { name: "Walk-ins" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(screen.getByRole("heading", { name: /Walk-ins/ })).toHaveTextContent("2 of 50");
    expect(rows[0]).toHaveTextContent("Walker 1");
    expect(rows[0]).toHaveTextContent("walker1@example.com");
    expect(rows[0]).toHaveTextContent("DH27-H401");
    expect(rows[0]).toHaveTextContent("diet: Vegetarian");
    expect(rows[0]).toHaveTextContent("Checked in");
    expect(rows[0]).toHaveTextContent("Waiver");
    expect(within(rows[0]).queryByRole("button")).toBeNull();
    expect(rows[1]).toHaveTextContent("Not checked in");
    expect(within(rows[1]).getByRole("button", { name: "Mark waiver signed for Walker 2" })).toBeInTheDocument();
  });

  it("marks a walk-in's waiver by their roster row", async () => {
    state = { ...state, walk_ins: [person(2)] };
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Mark waiver signed for Walker 2" }));
    await waitFor(() => expect(calls("mark_waiver_seen")).toHaveLength(1));
    expect(calls("mark_waiver_seen")[0].args).toEqual({ p_event_id: EVENT, p_person_id: "att-2", p_note: null });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Mark waiver signed for Walker 2" })).toBeNull());
  });

  it("removes a walk-in after asking", async () => {
    state = { ...state, walk_ins: [person(2)] };
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Walker 2" }));
    expect(window.confirm).toHaveBeenCalled();
    await waitFor(() => expect(calls("remove_walk_in")).toHaveLength(1));
    expect(calls("remove_walk_in")[0].args).toEqual({ p_event_id: EVENT, p_walk_in_id: "walk-2" });
    await waitFor(() => expect(screen.queryByRole("list", { name: "Walk-ins" })).toBeNull());
    expect(screen.getByRole("status")).toHaveTextContent("Removed Walker 2.");
  });

  it("says what went wrong when the database refuses", async () => {
    fake.rpcs.set_walk_in_link = () => { throw { code: "42501", message: "Not authorized" }; };
    show();
    fireEvent.click(await theSwitch());
    expect(await screen.findByRole("status")).toHaveTextContent("Not authorized");
    expect(await theSwitch()).not.toBeChecked();
  });
});
