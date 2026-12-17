import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReleasedRow, SendResult } from "./data";
import type { Row } from "./types";

// The release, the emails and the reload after a failure, without a database.
const fake = vi.hoisted(() => ({
  releaseCalls: [] as { id: string; decision_version: number }[][],
  release: null as null | ((targets: { id: string; decision_version: number }[]) => Promise<{ released: ReleasedRow[]; notReleased: string[] }>),
  // What a reload of the list returns.
  fresh: [] as Row[],
  emailCalls: [] as { ids: string[]; subject: string; body: string; kind: string; expectStatus?: string }[],
  // Per call: how many go out before it fails with a network error (null = all).
  emailFailAfter: [] as (number | null)[],
  // People whose email another request has claimed and not finished (the function answers "in_progress").
  emailBusy: [] as string[],
}));
vi.mock("@/portal/event", () => ({ EVENT_CODE: "DH27" }));
vi.mock("./data", () => {
  class SendError extends Error {
    constructor(message: string, readonly partial: SendResult, readonly code: string | null = null) { super(message); }
  }
  return {
    SendError,
    useEmailQuota: () => ({ data: { used: 1790, limit: 1800, remaining: 10, frees_at: null } }),
    useRefreshQuota: () => () => {},
    releaseDecisions: async (_e: string, targets: { id: string; decision_version: number }[]) => {
      fake.releaseCalls.push(targets);
      return fake.release!(targets);
    },
    fetchApplicationRows: async () => fake.fresh,
    sendWalletPasses: async () => ({ sent: 0, failed: [] }),
    sendEmails: async (_e: string, ids: string[], subject: string, body: string, kind: string, _p: unknown, options: { expectStatus?: string } = {}) => {
      fake.emailCalls.push({ ids, subject, body, kind, expectStatus: options.expectStatus });
      const failAfter = fake.emailFailAfter.shift() ?? null;
      const result: SendResult = { sent: 0, skipped: [], failed: [], notSent: [], stopped: null, quota: null };
      for (const [i, id] of ids.entries()) {
        if (failAfter !== null && i >= failAfter) {
          result.notSent = ids.slice(i);
          throw new SendError("Couldn't reach the email service (a network problem, or it timed out). Anyone already sent to is recorded, so sending again only reaches the rest.", result, "network");
        }
        if (fake.emailBusy.includes(id)) { result.skipped.push({ id, reason: "in_progress" }); continue; }
        result.sent++;
        const row = fake.fresh.find(r => r.id === id);
        if (row) row.decision_emailed_at = "2026-12-10T00:00:00Z";
      }
      return result;
    },
  };
});

import ReleaseDialog from "./ReleaseDialog";

const row = (id: string, status: string, decision: string | null, extra: Partial<Row> = {}) =>
  ({
    id, status, decision, decision_version: 2, decided_by: null, decided_at: null, code: null, passSentAt: null,
    first_name: id, last_name: null, email: `${id}@example.com`, applicant_type: "hacker", checkedIn: false,
    decision_released_at: null, decision_emailed_at: null, ...extra,
  }) as unknown as Row;
const released = (r: Row): ReleasedRow => ({ application_id: r.id, email: r.email, first_name: r.first_name, applicant_type: r.applicant_type, status: r.decision! });
// The same people after a release that went through: status = decision, not emailed yet.
const afterRelease = (rows: Row[]) => rows.map(r => (r.decision && r.status !== "draft"
  ? { ...r, status: r.decision, decision_released_at: "2026-12-10T00:00:00Z", decision_emailed_at: null } : { ...r })) as Row[];

const before = [
  row("ana", "submitted", "rejected"),
  row("ben", "submitted", "rejected"),
  row("cy", "submitted", "rejected"),
  row("dee", "submitted", "waitlisted"),
  // A draft with a decision left over: never shown, released or emailed.
  row("draft", "draft", "accepted"),
];

const open = (rows = before, mode: "release" | "retry" = "release") =>
  render(<ReleaseDialog mode={mode} eventId="event-1" rows={rows} onClose={() => {}} onChanged={() => {}} />);
const confirm = (label: RegExp | string) => {
  fireEvent.change(screen.getByRole("textbox", { name: /Type DH27 to confirm/ }), { target: { value: "DH27" } });
  fireEvent.click(screen.getByRole("button", { name: label }));
};

beforeEach(() => {
  window.localStorage.clear();
  fake.releaseCalls = [];
  fake.emailCalls = [];
  fake.emailFailAfter = [];
  fake.emailBusy = [];
  fake.fresh = afterRelease(before);
  fake.release = async targets => ({ released: targets.map(t => released(before.find(r => r.id === t.id)!)), notReleased: [] });
});

describe("ReleaseDialog", () => {
  it("releases only the batch picked; the other batch stays staged and is never emailed", async () => {
    const mixed = [
      row("p1", "submitted", "accepted", { submitted_at: "2026-11-10T20:00:00Z" }),
      row("p2", "submitted", "rejected", { submitted_at: "2026-11-30T20:00:00Z" }),
      row("r1", "submitted", "accepted", { submitted_at: "2026-12-05T20:00:00Z" }),
      row("r2", "submitted", "waitlisted", { submitted_at: "2026-12-12T20:00:00Z" }),
    ];
    fake.release = async targets => ({ released: targets.map(t => released(mixed.find(r => r.id === t.id)!)), notReleased: [] });
    fake.fresh = mixed.map(r => (r.id.startsWith("p") ? { ...r, status: r.decision, decision_released_at: "2026-12-15T00:00:00Z" } : r)) as Row[];
    open(mixed);
    expect(screen.getByRole("button", { name: "Release 4 decisions" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Priority batch" }));
    expect(screen.getAllByRole("listitem").map(li => li.textContent)).toEqual(["1 rejected hackers", "1 accepted hackers"]);
    confirm("Release 2 decisions");
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument());
    expect(fake.releaseCalls).toEqual([[{ id: "p1", decision_version: 2 }, { id: "p2", decision_version: 2 }]]);
    expect(fake.emailCalls.flatMap(c => c.ids).sort()).toEqual(["p1", "p2"]);
  });

  it("releases only mentors & judges when picked; staged hackers stay staged and are never emailed", async () => {
    const mixed = [
      row("h1", "submitted", "accepted"),
      row("h2", "submitted", "waitlisted"),
      row("m1", "submitted", "accepted", { applicant_type: "mentor" }),
      row("j1", "submitted", "accepted", { applicant_type: "judge" }),
      row("x1", "submitted", "accepted", { applicant_type: "hybrid" }),
      row("j2", "submitted", "rejected", { applicant_type: "judge" }),
    ];
    fake.release = async targets => ({ released: targets.map(t => released(mixed.find(r => r.id === t.id)!)), notReleased: [] });
    fake.fresh = mixed.map(r => (r.applicant_type !== "hacker" ? { ...r, status: r.decision, decision_released_at: "2026-12-16T00:00:00Z" } : r)) as Row[];
    open(mixed);
    expect(screen.getByRole("button", { name: "Release 6 decisions" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mentors & judges" }));
    expect(screen.getAllByRole("listitem").map(li => li.textContent)).toEqual(["1 rejected mentors & judges", "3 accepted mentors & judges"]);
    confirm("Release 4 decisions");
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument());
    expect(fake.releaseCalls).toHaveLength(1);
    expect(fake.releaseCalls.flat().map(t => t.id).sort()).toEqual(["j1", "j2", "m1", "x1"]);
    expect(fake.emailCalls.flatMap(c => c.ids).sort()).toEqual(["j1", "j2", "m1", "x1"]);
    expect(fake.emailCalls.map(c => c.subject)).toEqual(["Your DataHacks 2027 {{type}} application", "Welcome to the DataHacks 2027 team"]);
  });

  it("shows no hackers / mentors & judges picker when only one kind is staged", () => {
    open();
    expect(screen.queryByRole("group", { name: "People to release" })).toBeNull();
  });

  it("shows no batch picker when everyone staged is in one batch", () => {
    open();
    expect(screen.queryByRole("group", { name: "Batch to release" })).toBeNull();
  });

  it("shows and releases exactly the staged decisions listed, by id and version, never drafts", async () => {
    open();
    expect(screen.getAllByRole("listitem").map(li => li.textContent)).toEqual(["3 rejected hackers", "1 waitlisted hackers"]);
    confirm("Release 4 decisions");
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument());
    expect(fake.releaseCalls).toEqual([[
      { id: "ana", decision_version: 2 }, { id: "ben", decision_version: 2 }, { id: "cy", decision_version: 2 }, { id: "dee", decision_version: 2 },
    ]]);
    expect(fake.emailCalls.map(c => [c.ids, c.expectStatus])).toEqual([[["ana", "ben", "cy"], "rejected"], [["dee"], "waitlisted"]]);
    expect(screen.getByText(/decisions released/).textContent).toBe("4 decisions released.");
  });

  it("says when some shown decisions weren't released because someone changed them", async () => {
    fake.release = async targets => ({
      released: targets.filter(t => t.id !== "dee").map(t => released(before.find(r => r.id === t.id)!)), notReleased: ["dee"],
    });
    open();
    confirm("Release 4 decisions");
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument());
    expect(screen.getByText(/1 decision you saw wasn't released: someone changed it/)).toBeInTheDocument();
  });

  it("shows the database's own words when releasing fails, never [object Object]", async () => {
    // Supabase hands back a plain object, not an Error.
    fake.release = async () => { throw { message: "Not authorized", code: "P0001", details: null }; };
    fake.fresh = before;
    open();
    confirm("Release 4 decisions");
    const error = await screen.findByRole("alert");
    expect(error.textContent).toBe("Not authorized (P0001). Nothing was released, so it's safe to try again.");
    expect(document.body.textContent).not.toContain("[object Object]");
    // Still on the review screen, so they can try again.
    expect(screen.getByRole("button", { name: "Release 4 decisions" })).toBeInTheDocument();
  });

  it("after a dropped connection, checks what was released, then says N released, M emails still to send, with a retry that works", async () => {
    // The release commits, but the reply is lost.
    fake.release = async () => { throw new TypeError("Failed to fetch"); };
    // The first email batch gets one out, then the network fails.
    fake.emailFailAfter = [1];
    open();
    confirm("Release 4 decisions");
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("4 released, 3 emails still to send.")).toBeInTheDocument();
    expect(alert).toHaveTextContent("Couldn't reach the email service");
    expect(screen.getByText(/The connection dropped during the release \(Failed to fetch\), but the release went through/)).toBeInTheDocument();
    expect(fake.emailCalls[0].ids).toEqual(["ana", "ben", "cy"]);

    fireEvent.click(screen.getByRole("button", { name: "Send the 3 emails still to send" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    // Only the people still waiting, grouped by their real decision.
    expect(fake.emailCalls.slice(1).map(c => c.ids)).toEqual([["ben", "cy"], ["dee"]]);
    expect(screen.getByText(/emails? sent/).textContent).toBe("3 emails sent.");
  });

  it("says nothing changed, and to reload, when it can't even check after a dropped connection", async () => {
    fake.release = async () => { throw new TypeError("Failed to fetch"); };
    fake.fresh = before; // the reload shows nothing released
    open();
    confirm("Release 4 decisions");
    expect((await screen.findByRole("alert")).textContent).toBe("Failed to fetch. Nothing was released, so it's safe to try again.");
  });

  it("keeps edited emails for the event, and a later retry sends the same words", async () => {
    const { unmount } = open();
    fireEvent.click(screen.getByText(/Rejected hackers:/));
    const subject = screen.getAllByRole("textbox", { name: "Subject" })[0];
    fireEvent.change(subject, { target: { value: "About your DataHacks application (edited)" } });
    fake.emailFailAfter = [0];
    confirm("Release 4 decisions");
    await screen.findByRole("alert");
    unmount();

    // Later, from "Send unsent decision emails" (a new dialog).
    open(fake.fresh, "retry");
    expect(screen.getByText(/Using your edited emails for DH27/)).toBeInTheDocument();
    confirm("Send 4 emails");
    await waitFor(() => expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument());
    const retry = fake.emailCalls.find(c => c.ids.includes("ana") && c.subject.includes("edited") && fake.emailCalls.indexOf(c) > 0);
    expect(retry?.subject).toBe("About your DataHacks application (edited)");

    // Reset goes back to the defaults.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
  });

  it("doesn't call someone 'already emailed' when another request only claimed their email (found by the release stress test)", async () => {
    // A request cut off mid-send keeps its claim for 10 minutes; a retry in that time is told "in_progress".
    fake.emailBusy = ["dee"];
    open();
    confirm("Release 4 decisions");
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("4 released, 1 email still to send.")).toBeInTheDocument();
    expect(alert).toHaveTextContent("1 email is marked as being sent by another request");
    expect(alert).toHaveTextContent("If it's still listed in 10 minutes, send again.");
    expect(document.body.textContent).not.toContain("already had this email");
    expect(screen.getByText(/emails? sent/).textContent).toBe("3 emails sent.");

    // Once the claim has lapsed, the retry reaches them.
    fake.emailBusy = [];
    fireEvent.click(screen.getByRole("button", { name: "Send the 1 email still to send" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(fake.emailCalls.at(-1)!.ids).toEqual(["dee"]);
  });

  it("won't release while an email has a typo'd placeholder or is empty (found by the release stress test)", () => {
    open();
    const release = () => screen.getByRole("button", { name: "Release 4 decisions" });
    const type = () => fireEvent.change(screen.getByRole("textbox", { name: /Type DH27 to confirm/ }), { target: { value: "DH27" } });
    type();
    expect(release()).toBeEnabled();

    fireEvent.click(screen.getByText(/Rejected hackers:/));
    const subject = screen.getAllByRole("textbox", { name: "Subject" })[0];
    const body = screen.getAllByRole("textbox", { name: "Body" })[0];
    // The function only fills the placeholders it knows, so this would reach everyone as written.
    fireEvent.change(body, { target: { value: "Hi {{firstname}},\n\nSorry." } });
    expect(screen.getByText("The email to rejected hackers has {{firstname}}, which isn't a placeholder and would be sent exactly as written. Fix it to release.")).toBeInTheDocument();
    expect(release()).toBeDisabled();
    fireEvent.click(release());
    expect(fake.releaseCalls).toEqual([]);

    // The function refuses an empty message, which used to show only after the decisions were released.
    fireEvent.change(body, { target: { value: "   " } });
    expect(screen.getByText("The email to rejected hackers has no message. Fix it to release.")).toBeInTheDocument();
    expect(release()).toBeDisabled();
    fireEvent.change(body, { target: { value: "Hi {{ first_name }}, sorry." } });
    fireEvent.change(subject, { target: { value: "" } });
    expect(screen.getByText("The email to rejected hackers has no subject. Fix it to release.")).toBeInTheDocument();
    fireEvent.change(subject, { target: { value: "Your application" } });
    expect(screen.queryByText(/Fix it to release/)).not.toBeInTheDocument();
    expect(release()).toBeEnabled();
  });

  it("warns before sending more than today's Gmail limit allows", () => {
    const many = Array.from({ length: 12 }, (_, i) => row(`p${i}`, "submitted", "accepted"));
    open(many);
    expect(screen.getByText(/Only 10 more emails can go out today/)).toBeInTheDocument();
    expect(screen.getByText(/Gmail sending:/)).toHaveTextContent("10 of 1,800 left");
  });
});
