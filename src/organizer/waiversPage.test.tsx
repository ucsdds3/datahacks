import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Row } from "./types";
import type { TeamWaiver } from "./teamWaivers";

// team_waivers answers from TEAM; every other call goes to `rpc`, which each test sets up.
const rpc = vi.hoisted(() => vi.fn());
const listCalls = vi.hoisted(() => ({ n: 0 }));
const org = (email: string, extra: Partial<TeamWaiver> = {}): TeamWaiver =>
  ({ email, name: null, role: "organizer", status: "active", signed_at: null, source: null, ...extra });
const TEAM: TeamWaiver[] = [
  org("ana@example.com"),
  org("ivy@example.com", { status: "invited" }),
  org("me@example.com"),
  org("sol@example.com", { signed_at: "2026-12-30T18:05:00Z", source: "docusign_inbox" }),
  org("vic@example.com", { role: "volunteer", name: "Vic Volunteer" }),
  org("wen@example.com", { role: "volunteer", name: null, signed_at: "2026-12-31T01:00:00Z", source: "manual" }),
];
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc: (fn: string, args: unknown) => {
      if (fn === "team_waivers") { listCalls.n += 1; return Promise.resolve({ data: TEAM, error: null }); }
      return rpc(fn, args);
    },
  },
}));

import WaiversPage from "./WaiversPage";

type Props = { rows: Row[]; onChanged: () => void };
const renderPage = ({ rows, onChanged }: Props) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WaiversPage eventId="event-1" rows={rows} onChanged={onChanged} myEmail="Me@example.com" />
    </QueryClientProvider>,
  );

const ID1 = "6f1c2a9e-3b7d-4e8a-9c0f-1a2b3c4d5e61";
const ID2 = "6f1c2a9e-3b7d-4e8a-9c0f-1a2b3c4d5e62";
const ID3 = "6f1c2a9e-3b7d-4e8a-9c0f-1a2b3c4d5e63";
const row = (id: string, first: string, email: string, extra: Partial<Row> = {}): Row => ({
  id, applicant_type: "hacker", status: "accepted", submitted_at: null, first_name: first, last_name: "Test", email,
  phone: null, school: null, level_of_study: null, organization: null, judging_track: null, heard_about: null, suggested_food: null, suggested_activity: null, decision: "accepted", decided_by: null, decided_at: null, decision_version: 1, decision_released_at: null,
  decision_emailed_at: null, code: null, checkedIn: false, passSentAt: null, waiverSignedAt: null, ...extra,
});
const ROWS = [
  row(ID1, "José", "jose@ucsd.edu", { code: "DH27-H001" }),
  row(ID2, "Siobhán", "siobhan@example.com"),
  row(ID3, "Already", "already@example.com", { waiverSignedAt: "2026-11-01T00:00:00Z" }),
];

const CSV = [
  "Envelope ID,Role 1::Role Name,Role 1::Name,Role 1::Email,Role 1::datahacks_id",
  `0f1e2d3c-aaaa-bbbb-cccc-1234567890ab,Participant,José Test,other@gmail.com,${ID1}`,
  "1f1e2d3c-aaaa-bbbb-cccc-1234567890ab,Participant,Already Test,already@example.com,",
  "2f1e2d3c-aaaa-bbbb-cccc-1234567890ab,Participant,Stranger,stranger@example.com,",
].join("\n");

function upload(text: string, name = "waiver.csv") {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([text], name, { type: "text/csv" });
  Object.defineProperty(file, "text", { value: async () => text });
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => { rpc.mockReset(); listCalls.n = 0; });
afterEach(() => vi.restoreAllMocks());

describe("Waivers page", () => {
  it("previews an import, and records only the matched rows after confirming", async () => {
    const onChanged = vi.fn();
    rpc.mockResolvedValue({ data: { recorded: 1, already_on_file: 0, skipped: 0, skipped_rows: [] }, error: null });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage({ rows: ROWS, onChanged });
    expect(screen.getByText("On file").nextElementSibling).toHaveTextContent("1 of 3 accepted");

    upload(CSV);
    expect(await screen.findByText(/PowerForm data export/)).toBeInTheDocument();
    const tabs = screen.getByRole("tablist", { name: "Import rows" });
    expect(within(tabs).getByRole("tab", { name: /To record 1/ })).toHaveAttribute("aria-selected", "true");
    expect(within(tabs).getByRole("tab", { name: /Already on file 1/ })).toBeInTheDocument();
    expect(within(tabs).getByRole("tab", { name: /Not matched 1/ })).toBeInTheDocument();
    expect(screen.getByText("by datahacks_id")).toBeInTheDocument();

    fireEvent.click(within(tabs).getByRole("tab", { name: /Not matched/ }));
    expect(screen.getByText("No application with this email")).toBeInTheDocument();

    // Cancelling the confirm sends nothing.
    confirm.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Record 1 waiver" }));
    expect(rpc).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Record 1 waiver" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("record_waivers_import", {
      p_event_id: "event-1",
      p_rows: [{ application_id: ID1, envelope_id: "0f1e2d3c-aaaa-bbbb-cccc-1234567890ab", signed_at: null }],
    }));
    expect(await screen.findByText(/Recorded 1\./)).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("says why a file can't be read", async () => {
    renderPage({ rows: ROWS, onChanged: () => {} });
    upload("foo,bar\n1,2");
    expect(await screen.findByRole("alert")).toHaveTextContent(/doesn't look like a DocuSign export/);
  });

  it("marks someone signed after a confirm with a note, and not when cancelled", async () => {
    const onChanged = vi.fn();
    rpc.mockResolvedValue({ data: { status: "marked", signed_at: "2026-11-05T10:00:00Z" }, error: null });
    const prompt = vi.spyOn(window, "prompt").mockReturnValueOnce(null).mockReturnValueOnce("Showed DocuSign completion email");
    renderPage({ rows: ROWS, onChanged });
    expect(screen.getByRole("heading", { name: /No waiver yet 2/ })).toBeInTheDocument();

    const joseRow = screen.getByText("José Test").closest("tr")!;
    fireEvent.click(within(joseRow).getByRole("button", { name: "Mark signed" }));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();

    fireEvent.click(within(joseRow).getByRole("button", { name: "Mark signed" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("mark_waiver_seen", { p_event_id: "event-1", p_person_id: ID1, p_note: "Showed DocuSign completion email" }));
    expect(await screen.findByText("Marked José Test signed.")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("explains a mark the database refused", async () => {
    rpc.mockResolvedValue({ data: { status: "no_account" }, error: null });
    vi.spyOn(window, "prompt").mockReturnValue("");
    renderPage({ rows: ROWS, onChanged: () => {} });
    fireEvent.click(within(screen.getByText("Siobhán Test").closest("tr")!).getByRole("button", { name: "Mark signed" }));
    expect(await screen.findByText(/don't have a portal account/)).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("mark_waiver_seen", { p_event_id: "event-1", p_person_id: ID2, p_note: null });
  });
});

describe("Waivers page: team", () => {
  it("lists organizers and volunteers with their waivers, and only the actions each can take", async () => {
    renderPage({ rows: ROWS, onChanged: () => {} });
    expect(await screen.findByRole("heading", { name: /Team 2 of 5 signed/ })).toBeInTheDocument();
    const rowOf = (email: string) => screen.getByText(email).closest("tr")!;
    expect(within(rowOf("sol@example.com")).getByText(/Signed/)).toBeInTheDocument();
    expect(within(rowOf("sol@example.com")).queryByRole("button")).toBeNull();
    expect(within(rowOf("ivy@example.com")).getByText("Invited · hasn't signed in")).toBeInTheDocument();
    expect(within(rowOf("ivy@example.com")).queryByRole("button")).toBeNull();
    // The signed-in organizer signs from the banner, not here.
    expect(within(rowOf("me@example.com")).getByText(/you/)).toBeInTheDocument();
    expect(within(rowOf("me@example.com")).queryByRole("button")).toBeNull();
    // Organizers can't be removed from here (that's the Organizers tab).
    expect(within(rowOf("ana@example.com")).getByText("Not on file")).toBeInTheDocument();
    expect(within(rowOf("ana@example.com")).getAllByRole("button").map(b => b.textContent)).toEqual(["Mark signed"]);
    // A volunteer who hasn't signed: their link, mark signed, remove.
    const vic = rowOf("vic@example.com");
    expect(within(vic).getByText("Vic Volunteer")).toBeInTheDocument();
    expect(within(vic).getByText("Volunteer")).toBeInTheDocument();
    expect(within(vic).getByRole("button", { name: /Copy link/ })).toBeInTheDocument();
    expect(within(vic).getByRole("button", { name: "Mark signed" })).toBeInTheDocument();
    expect(within(vic).getByRole("button", { name: "Remove vic@example.com" })).toBeInTheDocument();
    // A volunteer who signed: only remove.
    expect(within(rowOf("wen@example.com")).getAllByRole("button").map(b => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Remove wen@example.com"]);
  });

  it("marks a teammate signed after a confirm with a note, then reloads the list", async () => {
    rpc.mockResolvedValue({ data: { status: "marked", signed_at: "2026-12-31T10:00:00Z", source: "manual" }, error: null });
    const prompt = vi.spyOn(window, "prompt").mockReturnValueOnce(null).mockReturnValueOnce("Showed DocuSign completion email");
    renderPage({ rows: ROWS, onChanged: () => {} });
    const ana = (await screen.findByText("ana@example.com")).closest("tr")!;

    fireEvent.click(within(ana).getByRole("button", { name: "Mark signed" }));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();

    const before = listCalls.n;
    fireEvent.click(within(ana).getByRole("button", { name: "Mark signed" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("mark_team_waiver_seen", { p_event_id: "event-1", p_email: "ana@example.com", p_note: "Showed DocuSign completion email" }));
    expect(await screen.findByText("Marked ana@example.com signed.")).toBeInTheDocument();
    await waitFor(() => expect(listCalls.n).toBeGreaterThan(before));
  });

  it("explains a mark the database refused", async () => {
    rpc.mockResolvedValue({ data: { status: "not_on_team" }, error: null });
    vi.spyOn(window, "prompt").mockReturnValue("");
    renderPage({ rows: ROWS, onChanged: () => {} });
    fireEvent.click(within((await screen.findByText("ana@example.com")).closest("tr")!).getByRole("button", { name: "Mark signed" }));
    expect(await screen.findByText("That email isn't an organizer or volunteer for this event.")).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("mark_team_waiver_seen", { p_event_id: "event-1", p_email: "ana@example.com", p_note: null });
  });

  it("adds a volunteer by email and name, then reloads the list", async () => {
    rpc.mockResolvedValue({ data: "added", error: null });
    renderPage({ rows: ROWS, onChanged: () => {} });
    await screen.findByText("vic@example.com");
    const before = listCalls.n;
    fireEvent.change(screen.getByPlaceholderText("name@ucsd.edu"), { target: { value: " New@Example.com " } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Nia New " } });
    fireEvent.click(screen.getByRole("button", { name: /Add volunteer/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("add_volunteer", { p_event_id: "event-1", p_email: "new@example.com", p_name: "Nia New" }));
    expect(await screen.findByText("Added new@example.com.")).toBeInTheDocument();
    await waitFor(() => expect(listCalls.n).toBeGreaterThan(before));
    expect(screen.getByPlaceholderText("name@ucsd.edu")).toHaveValue("");
  });

  it("won't add an organizer as a volunteer", async () => {
    rpc.mockResolvedValue({ data: "organizer", error: null });
    renderPage({ rows: ROWS, onChanged: () => {} });
    await screen.findByText("vic@example.com");
    fireEvent.change(screen.getByPlaceholderText("name@ucsd.edu"), { target: { value: "ana@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /Add volunteer/ }));
    expect(await screen.findByText("ana@example.com is an organizer. They sign from the console.")).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("add_volunteer", { p_event_id: "event-1", p_email: "ana@example.com", p_name: null });
  });

  it("copies a volunteer's own waiver link, prefilled with their name and email", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderPage({ rows: ROWS, onChanged: () => {} });
    fireEvent.click(within((await screen.findByText("vic@example.com")).closest("tr")!).getByRole("button", { name: /Copy link/ }));
    expect(await screen.findByText("Copied vic@example.com's waiver link.")).toBeInTheDocument();
    const link = new URL(writeText.mock.calls[0][0]);
    expect(link.hostname).toBe("www.docusign.net");
    expect(link.searchParams.get("Participant_Email")).toBe("vic@example.com");
    expect(link.searchParams.get("Participant_UserName")).toBe("Vic Volunteer");
    expect(link.searchParams.get("datahacks_id")).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("removes a volunteer only after a confirm", async () => {
    rpc.mockResolvedValue({ data: "removed", error: null });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderPage({ rows: ROWS, onChanged: () => {} });
    const vic = (await screen.findByText("vic@example.com")).closest("tr")!;
    fireEvent.click(within(vic).getByRole("button", { name: "Remove vic@example.com" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.click(within(vic).getByRole("button", { name: "Remove vic@example.com" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("remove_volunteer", { p_event_id: "event-1", p_email: "vic@example.com" }));
    expect(await screen.findByText("Removed vic@example.com.")).toBeInTheDocument();
  });
});
