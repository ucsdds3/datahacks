import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
vi.mock("@/portal/event", () => ({ currentEventId: async () => "event-1" }));

import ApplicationsTable from "./ApplicationsTable";
import { StaffTrackCounter, staffTrackCounts } from "./StaffTrackCounter";
import type { Row } from "./types";

let n = 0;
const row = (extra: Partial<Row> = {}): Row =>
  ({
    id: `s${++n}`, applicant_type: "judge", status: "submitted", decision: null, decision_version: 0, decided_by: null, decided_at: null,
    submitted_at: "2026-11-10T12:00:00-08:00", first_name: "Sam", last_name: "Example", email: `sam${n}@example.com`, phone: null,
    school: null, level_of_study: null, organization: "Example Co", heard_about: null, suggested_food: null, suggested_activity: null,
    decision_released_at: null, decision_emailed_at: null, code: null, checkedIn: false, passSentAt: null, waiverSignedAt: null, judging_track: null,
    ...extra,
  }) as Row;
const staged = (extra: Partial<Row>) => row({ decision: "accepted", ...extra });
const released = (extra: Partial<Row>) => row({ status: "accepted", decision: "accepted", decision_released_at: "2026-12-01T00:00:00Z", ...extra });

const rows = [
  staged({ applicant_type: "judge", judging_track: "finance" }),
  released({ applicant_type: "judge", judging_track: "finance" }),
  staged({ applicant_type: "judge", judging_track: "entertainment" }),
  released({ applicant_type: "hybrid", judging_track: "social_good" }),     // a mentor and a judge
  staged({ applicant_type: "mentor" }),
  released({ applicant_type: "mentor" }),
  staged({ applicant_type: "judge", judging_track: null }),                 // no track on file
  row({ applicant_type: "judge", judging_track: "finance" }),               // undecided
  row({ applicant_type: "judge", judging_track: "finance", decision: "waitlisted" }),
  row({ applicant_type: "judge", judging_track: "finance", decision: "rejected" }),
  row({ applicant_type: "judge", judging_track: "finance", status: "accepted", decision: "waitlisted" }), // being un-accepted
  row({ applicant_type: "judge", judging_track: "finance", status: "withdrawn", decision: "accepted" }),
  row({ applicant_type: "judge", judging_track: "finance", status: "draft" }),
  staged({ applicant_type: "hacker" }),
];

describe("accepted mentors and judges, per track", () => {
  it("counts accepted staff (staged or released); a mentor & judge counts on both sides", () => {
    const c = staffTrackCounts(rows);
    expect(c.mentors).toBe(3);
    expect(c.judges).toBe(5);
    expect(Object.fromEntries(c.tracks.map(t => [t.key, t.count]))).toEqual({
      social_good: 1, biotech_life_sciences: 0, defense_cybersecurity: 0, finance: 2, entertainment: 1, sponsor_challenge: 0,
    });
    expect(c.noTrack).toBe(1);
    expect(c.tracks.reduce((a, t) => a + t.count, 0) + c.noTrack).toBe(c.judges);
  });

  it("shows every track, and No track only when someone has none", () => {
    const { unmount } = render(<StaffTrackCounter rows={rows} />);
    const text = screen.getByRole("group", { name: "Accepted mentors and judges" }).textContent!;
    for (const part of ["Mentors: 3", "Judges: 5", "Social Good: 1", "Biotech & Life Sciences: 0", "Defense & Cybersecurity: 0", "Finance: 2", "Entertainment: 1", "Sponsor challenge: 0", "No track: 1"])
      expect(text).toContain(part);
    unmount();
    render(<StaffTrackCounter rows={rows.filter(r => r.applicant_type !== "judge" || r.judging_track)} />);
    expect(screen.getByRole("group", { name: "Accepted mentors and judges" }).textContent).not.toContain("No track");
  });

  it("is above the Mentors & Judges table and not the Hackers one", () => {
    const { unmount } = render(<ApplicationsTable kind="staff" rows={rows.filter(r => r.applicant_type !== "hacker")} onChanged={() => {}} />);
    expect(screen.getByRole("group", { name: "Accepted mentors and judges" })).toBeInTheDocument();
    unmount();
    render(<ApplicationsTable kind="hacker" rows={rows.filter(r => r.applicant_type === "hacker")} onChanged={() => {}} />);
    expect(screen.queryByRole("group", { name: "Accepted mentors and judges" })).toBeNull();
  });
});
