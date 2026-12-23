import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { REMINDER_SUBJECT, reminderEmail } from "../../supabase/functions/_shared/applyReminder";

// The Email page's card for the "finish your application" reminder.

const fake = vi.hoisted(() => ({
  counts: { due: 712, reminded: 0, open: true } as { due: number; reminded: number; open: boolean } | null,
  quota: { used: 100, limit: 1800, remaining: 1700, frees_at: null } as object | null,
  invoke: vi.fn(),
  rpcs: [] as { name: string; args: unknown }[],
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    functions: { invoke: (...args: unknown[]) => fake.invoke(...args) },
    rpc: async (name: string, args: unknown) => {
      fake.rpcs.push({ name, args });
      if (name === "apply_reminder_counts") return fake.counts ? { data: fake.counts, error: null } : { data: null, error: { code: "PGRST202", message: "no function" } };
      if (name === "email_quota") return { data: fake.quota, error: null };
      return { data: null, error: null };
    },
  },
}));

import ApplyReminderCard from "./ApplyReminderCard";

const renderCard = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ApplyReminderCard eventId="event-1" />
    </QueryClientProvider>,
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-12T12:00:00-08:00"));
  fake.counts = { due: 712, reminded: 0, open: true };
  fake.quota = { used: 100, limit: 1800, remaining: 1700, frees_at: null };
  fake.invoke.mockReset();
  fake.rpcs = [];
});

afterEach(() => { vi.useRealTimers(); });

describe("ApplyReminderCard", () => {
  it("shows the counts, the exact email and the Gmail quota, and sends nothing until confirmed", async () => {
    renderCard();
    expect(await screen.findByText("712 people")).toBeInTheDocument();
    expect(screen.getByText("0 people")).toBeInTheDocument();
    expect(fake.rpcs).toContainEqual({ name: "apply_reminder_counts", args: { p_event_id: "event-1" } });

    // The designed email, in a frame that can run nothing.
    const preview = screen.getByTitle("The reminder email");
    expect(screen.getByText(REMINDER_SUBJECT)).toBeInTheDocument();
    expect(preview.getAttribute("srcdoc")).toBe(reminderEmail("Alex").html);
    expect(preview.getAttribute("sandbox")).toBe("");
    expect(await screen.findByText(/Gmail sending:/)).toHaveTextContent("1,700 of 1,800 left");

    fireEvent.click(screen.getByRole("button", { name: /Send the reminder/ }));
    expect(screen.getByText(/Send this reminder to 712 people from DataHacks Team/)).toBeInTheDocument();
    expect(fake.invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: /Send the reminder/ })).toBeInTheDocument();
    expect(fake.invoke).not.toHaveBeenCalled();
  });

  it("sends in batches after the confirm, showing progress, and only ever posts the event id", async () => {
    let release: () => void = () => {};
    const replies = [
      { sent: 40, failed: [], stopped: null, stillDue: 672 },
      { sent: 40, failed: [], stopped: "time", stillDue: 632 },
      { sent: 632, failed: [], stopped: null, stillDue: 0 },
    ];
    fake.invoke.mockImplementation(async () => {
      const data = replies.shift();
      if (replies.length === 1) await new Promise<void>(resolve => { release = resolve; });
      if (replies.length === 0) fake.counts = { due: 0, reminded: 712, open: true };
      return { data, error: null };
    });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /Send the reminder/ }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, send to 712 people" }));
    expect(await screen.findByText("Sending… 40 of 712 sent")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    release();
    expect(await screen.findByText("Sent the reminder to 712 people.")).toBeInTheDocument();
    expect(fake.invoke).toHaveBeenCalledTimes(3);
    for (const call of fake.invoke.mock.calls) expect(call).toEqual(["send-apply-reminder", { body: { eventId: "event-1" } }]);
    // Nobody left: the counts update and the button goes.
    expect(await screen.findByText("712 people")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Send the reminder|Yes, send/ })).toBeNull());
  });

  it("keeps to labels and buttons: the explanation sits behind the (i), and the test copy is on the Testing page", async () => {
    renderCard();
    const info = await screen.findByRole("button", { name: "About this reminder" });
    expect(info).toHaveAccessibleDescription(/Each person gets it once, ever/);
    expect(screen.queryByText(/REMINDER_BODY|supabase\/functions/)).toBeNull();
    expect(document.querySelector(".og-hint")).toBeNull();
    expect(screen.queryByRole("button", { name: /Send test/ })).toBeNull();
  });

  it("warns beforehand when the quota won't cover everyone, and says so when it runs out", async () => {
    fake.quota = { used: 1740, limit: 1800, remaining: 60, frees_at: null };
    const replies = [
      { sent: 40, failed: [], stopped: null, stillDue: 672 },
      { sent: 20, failed: [], stopped: "daily_limit", stillDue: 652 },
    ];
    fake.invoke.mockImplementation(async () => {
      const data = replies.shift();
      if (replies.length === 0) fake.counts = { due: 652, reminded: 60, open: true };
      return { data, error: null };
    });
    renderCard();
    expect(await screen.findByText(/Only 60 more emails can go out today/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Send the reminder/ }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, send to 712 people" }));
    expect(await screen.findByText(/Sent the reminder to 60 people\. Gmail's daily limit is reached, so 652 people still haven't had it\./)).toHaveTextContent("nobody gets it twice");
    expect(fake.invoke).toHaveBeenCalledTimes(2);
    // It can be resumed: the button is back, for the people left.
    expect(await screen.findByText("652 people")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Send the reminder/ })).not.toBeDisabled();
  });

  it("reports a failed request and what went out before it", async () => {
    fake.invoke
      .mockResolvedValueOnce({ data: { sent: 40, failed: [], stopped: null, stillDue: 672 }, error: null })
      .mockResolvedValueOnce({ data: null, error: { name: "FunctionsFetchError", message: "Failed to fetch" } });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /Send the reminder/ }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, send to 712 people" }));
    expect(await screen.findByText(/Couldn't reach the email service.*Sent the reminder to 40 people\./)).toBeInTheDocument();
  });

  it("shows nothing when nobody is due and nobody was reminded, or it can't be counted", async () => {
    fake.counts = { due: 0, reminded: 0, open: true };
    const first = renderCard();
    await waitFor(() => expect(fake.rpcs.some(r => r.name === "apply_reminder_counts")).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();
    fake.counts = null;
    const second = renderCard();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(second.container).toBeEmptyDOMElement();
  });

  it("everyone reminded: the counts stay, with no send button", async () => {
    fake.counts = { due: 0, reminded: 712, open: true };
    renderCard();
    expect(await screen.findByText("712 people")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Send the reminder|Yes, send/ })).toBeNull();
  });

  it("can still be sent after the stated deadline while applications are open (late applications)", async () => {
    vi.setSystemTime(new Date("2026-12-22T09:00:00-08:00"));
    renderCard();
    expect(await screen.findByRole("button", { name: /Send the reminder/ })).toBeInTheDocument();
    expect(screen.queryByText(/Applications have closed/)).toBeNull();
  });

  it("can't be sent once applications are switched off", async () => {
    fake.counts = { due: 712, reminded: 0, open: false };
    renderCard();
    expect(await screen.findByText(/Applications have closed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Send the reminder|Yes, send/ })).toBeNull();
  });
});
