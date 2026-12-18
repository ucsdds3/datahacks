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

import GlassesCard from "./GlassesCard";
import { glassesFunctionUrl, labelProblem, pairingText, type Glasses } from "./glasses";

// Everyone here is made up.
const EVENT = "event-1";
const KEY = "dhg_" + "0123456789abcdef".repeat(4);
const pair = (n: number, extra: Partial<Glasses> = {}): Glasses => ({
  id: `g-${n}`, label: `Desk ${n}`, added_by_name: "Evan", added_at: "2027-01-16T17:00:00Z", last_used_at: null, scans: 0, ...extra,
});

let list: Glasses[];
const calls = (name: string) => fake.calls.filter(c => c.name === name);

beforeEach(() => {
  fake.calls.length = 0;
  list = [];
  fake.rpcs = {
    glasses_list: () => structuredClone(list),
    add_glasses: args => {
      const label = (args.p_label as string | null) ?? `Glasses ${list.length + 1}`;
      list.unshift(pair(list.length + 1, { label }));
      return { id: list[0].id, label, key: KEY };
    },
    remove_glasses: args => {
      const before = list.length;
      list = list.filter(g => g.id !== args.p_id);
      return list.length < before;
    },
  };
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <GlassesCard eventId={EVENT} />
  </QueryClientProvider>,
);

describe("labelProblem", () => {
  it("allows blank and up to 40 characters", () => {
    expect(labelProblem("")).toBeNull();
    expect(labelProblem("x".repeat(40))).toBeNull();
    expect(labelProblem("x".repeat(41))).toMatch(/40 characters/);
  });
});

describe("glassesFunctionUrl", () => {
  it("has one slash before functions, whatever the site's Supabase address ends with", () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://abcdefghijklmnopqrst.supabase.co/");
    expect(glassesFunctionUrl()).toBe("https://abcdefghijklmnopqrst.supabase.co/functions/v1/glasses-checkin");
    vi.stubEnv("VITE_SUPABASE_URL", "https://auth.ds3atucsd.com");
    expect(glassesFunctionUrl()).toBe("https://auth.ds3atucsd.com/functions/v1/glasses-checkin");
    vi.unstubAllEnvs();
  });
});

describe("pairingText", () => {
  it("is the function address and the key", () => {
    expect(pairingText(KEY, "https://abcdefghijklmnopqrst.supabase.co/functions/v1/glasses-checkin"))
      .toBe(`https://abcdefghijklmnopqrst.supabase.co/functions/v1/glasses-checkin#${KEY}`);
  });
});

describe("GlassesCard", () => {
  it("hides on a database without the glasses migration", async () => {
    delete fake.rpcs.glasses_list;
    const { container } = show();
    await waitFor(() => expect(calls("glasses_list")).toHaveLength(1));
    expect(container).toBeEmptyDOMElement();
  });

  it("lists the glasses with their scans", async () => {
    list = [pair(2, { scans: 14, last_used_at: "2027-01-16T18:05:00Z" }), pair(1, { scans: 1 })];
    show();
    const rows = within(await screen.findByRole("list", { name: "Glasses" })).getAllByRole("listitem");
    expect(rows.map(r => r.textContent)).toEqual([
      expect.stringMatching(/^Desk 214 scansadded by Evan · last scan .+Remove$/),
      "Desk 11 scanadded by Evan · not used yetRemove",
    ]);
  });

  it("adds a pair and shows its pairing code once", async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    show();
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "  Front desk " } });
    fireEvent.click(screen.getByRole("button", { name: "Add glasses" }));

    expect(await screen.findByLabelText("Pairing code for Front desk", { selector: "div" })).toBeInTheDocument();
    expect(calls("add_glasses")[0].args).toEqual({ p_event_id: EVENT, p_label: "Front desk" });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`/functions/v1/glasses-checkin#${KEY}$`))));

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("Pairing code for Front desk", { selector: "div" })).toBeNull();
    expect(within(screen.getByRole("list", { name: "Glasses" })).getByText("Front desk")).toBeInTheDocument();
  });

  it("leaves the name to the database when it's blank", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add glasses" }));
    await screen.findByLabelText("Pairing code for Glasses 1", { selector: "div" });
    expect(calls("add_glasses")[0].args).toEqual({ p_event_id: EVENT, p_label: null });
  });

  it("refuses a name that's too long", async () => {
    show();
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "x".repeat(41) } });
    fireEvent.click(screen.getByRole("button", { name: "Add glasses" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Keep the name to 40 characters.");
    expect(calls("add_glasses")).toHaveLength(0);
  });

  it("removes a pair after asking", async () => {
    list = [pair(1)];
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Desk 1" }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("They stop checking people in right away."));
    expect(await screen.findByRole("status")).toHaveTextContent("Removed Desk 1.");
    expect(calls("remove_glasses")[0].args).toEqual({ p_event_id: EVENT, p_id: "g-1" });
    await waitFor(() => expect(screen.queryByRole("list", { name: "Glasses" })).toBeNull());
  });

  it("keeps the pair when the remove is cancelled", async () => {
    vi.mocked(window.confirm).mockReturnValue(false);
    list = [pair(1)];
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Desk 1" }));
    expect(calls("remove_glasses")).toHaveLength(0);
  });
});
