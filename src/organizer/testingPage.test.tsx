import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The console's Testing page: one row per class of email, a Send button each,
// and the signed-in organizer's own address as where they go.

const fake = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    functions: { invoke: (...args: unknown[]) => fake.invoke(...args) },
    rpc: async () => ({ data: { used: 10, limit: 1800, remaining: 1790, frees_at: null }, error: null }),
  },
}));

import { clearBlastDrafts, saveBlastDraft } from "./blastDraft";
import TestingPage from "./TestingPage";
import { TEST_CLASSES } from "./testEmails";

const EVENT = "11111111-2222-3333-4444-555555555555";
const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestingPage eventId={EVENT} myEmail="me@example.com" />
    </QueryClientProvider>,
  );
const row = (label: string) => screen.getByRole("rowheader", { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) }).closest("tr")!;

beforeEach(() => {
  fake.invoke.mockReset();
  fake.invoke.mockResolvedValue({ data: { test: true, sent: 1 }, error: null });
  window.localStorage.clear();
  clearBlastDrafts();
});

describe("TestingPage", () => {
  it("lists every class and sends one test copy to the organizer's own address without typing anything", async () => {
    renderPage();
    expect(screen.getByLabelText("Send to")).toHaveValue("me@example.com");
    expect(screen.getAllByRole("rowheader")).toHaveLength(TEST_CLASSES.length);

    fireEvent.click(within(row("Rejected hacker")).getByRole("button", { name: "Send test: Rejected hacker" }));
    await within(row("Rejected hacker")).findByText("Sent to me@example.com");
    expect(fake.invoke).toHaveBeenCalledTimes(1);
    expect(fake.invoke.mock.calls[0][0]).toBe("send-email");
    expect(fake.invoke.mock.calls[0][1].body).toMatchObject({ eventId: EVENT, test: { to: "me@example.com", sample: "rejected-hacker" }, subject: "Your DataHacks 2027 application" });
  });

  it("shows a refusal on the row it belongs to", async () => {
    fake.invoke.mockResolvedValueOnce({
      data: null,
      error: { name: "FunctionsHttpError", message: "x", context: new Response(JSON.stringify({ code: "not_organizer", error: "A test copy only goes to an organizer of this event who has signed in. Nothing was sent." }), { status: 403 }) },
    });
    renderPage();
    fireEvent.change(screen.getByLabelText("Send to"), { target: { value: "stranger@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send test: Waitlisted hacker" }));
    expect(await within(row("Waitlisted hacker")).findByText(/only goes to an organizer/)).toBeInTheDocument();
    expect(within(row("Rejected hacker")).queryByText(/only goes/)).toBeNull();
  });

  it("\"Send all\" sends each class once, in order, skipping a blast nobody has written", async () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /Send all/ }));
    await waitFor(() => expect(fake.invoke).toHaveBeenCalledTimes(TEST_CLASSES.length - 1));
    const sent = fake.invoke.mock.calls.map(([fn, options]) => (fn === "send-apply-reminder" ? "reminder" : options.body.test.sample));
    expect(sent).toEqual(TEST_CLASSES.map(t => t.id).filter(id => id !== "blast"));
    await waitFor(() => expect(screen.getAllByText("Sent to me@example.com")).toHaveLength(TEST_CLASSES.length - 1));
    expect(within(row("Blast")).getByRole("button", { name: /^Send test/ })).toBeDisabled();
  });

  it("\"Send all\" stops at the first refusal", async () => {
    fake.invoke.mockReset();
    fake.invoke
      .mockResolvedValueOnce({ data: { test: true, sent: 1 }, error: null })
      .mockResolvedValueOnce({ data: null, error: { name: "FunctionsHttpError", message: "x", context: new Response(JSON.stringify({ code: "daily_limit", error: "Gmail's daily limit is reached, so the test wasn't sent." }), { status: 429 }) } });
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /Send all/ }));
    await screen.findByText("Gmail's daily limit is reached, so the test wasn't sent.");
    await waitFor(() => expect(screen.getByRole("button", { name: /Send all/ })).toBeEnabled());
    expect(fake.invoke).toHaveBeenCalledTimes(2);
  });

  it("sends the Email page's draft as the blast, and previews the designed email in a frame that can run nothing", async () => {
    saveBlastDraft(EVENT, { subject: "Parking on Saturday", body: "Hi {{first_name}},\n\nPark in the structure." });
    renderPage();
    fireEvent.click(within(row("Blast")).getByRole("button", { name: /^Preview/ }));
    const frame = screen.getByTitle(/^Preview: Blast/);
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toContain("Park in the structure.");
    expect(frame.getAttribute("srcdoc")).toContain("Hi Alex,");
    expect(screen.getByText("[Test] Parking on Saturday")).toBeInTheDocument();
    fireEvent.click(within(row("Blast")).getByRole("button", { name: /^Send test/ }));
    await within(row("Blast")).findByText("Sent to me@example.com");
    expect(fake.invoke.mock.calls[0][1].body).toMatchObject({ test: { sample: "blast" }, subject: "Parking on Saturday" });
  });

  it("is labels and buttons: explanations sit behind (i) buttons, reachable by keyboard", () => {
    renderPage();
    expect(document.querySelector(".og-hint:not(.og-quota)")).toBeNull();
    expect(screen.getByRole("button", { name: "About test copies" })).toHaveAccessibleDescription(/No applicant is emailed or changed/);
    expect(screen.getByRole("button", { name: "Who can receive test copies" })).toHaveAccessibleDescription(/Only an organizer of this event/);
    expect(screen.getByRole("button", { name: "No email written yet" })).toHaveAccessibleDescription(/Email page/);
  });
});
