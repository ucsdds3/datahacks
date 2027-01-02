// Live scanning timing and the result card. Run: bun test (in this folder). Everyone here is made up.
import { expect, test } from "bun:test";
import { cardFor, connectedCard, roleOf } from "./card";
import { RecentCodes, SAME_CODE_MS, SCREEN_QUIET_MS, glassesShouldRead } from "./live";

test("a code counts once while it stays in view, and again after it has been gone a while", () => {
  const seen = new RecentCodes();
  expect(seen.fresh("DH27-H001", 0)).toBe(true);
  // Held in front of the camera: seen every frame, never counts again.
  for (let t = 125; t <= 30_000; t += 125) expect(seen.fresh("DH27-H001", t)).toBe(false);
  // Another pass in between counts right away.
  expect(seen.fresh("DH27-H002", 30_000)).toBe(true);
  // Out of view for longer than the window: counts again.
  expect(seen.fresh("DH27-H001", 30_000 + SAME_CODE_MS + 1)).toBe(true);
});

test("a check-in that came another way keeps the same code from counting", () => {
  const seen = new RecentCodes();
  seen.touch("DH27-M003", 1_000);
  expect(seen.fresh("DH27-M003", 2_000)).toBe(false);
});

test("the list of codes doesn't grow without end", () => {
  const seen = new RecentCodes(1_000);
  for (let i = 0; i < 1_000; i++) seen.fresh(`DH27-H${i}`, i * 10);
  expect((seen as unknown as { seen: Map<string, number> }).seen.size).toBeLessThan(300);
});

test("the glasses read frames only while streaming, paired, and the screen is quiet", () => {
  const base = { now: 100_000, streaming: true, paired: true, lastBeat: 0, busy: false, pausedUntil: 0 };
  expect(glassesShouldRead(base)).toBe(true);
  expect(glassesShouldRead({ ...base, lastBeat: base.now - 1_000 })).toBe(false);
  expect(glassesShouldRead({ ...base, lastBeat: base.now - SCREEN_QUIET_MS - 1 })).toBe(true);
  expect(glassesShouldRead({ ...base, streaming: false })).toBe(false);
  expect(glassesShouldRead({ ...base, paired: false })).toBe(false);
  expect(glassesShouldRead({ ...base, busy: true })).toBe(false);
  expect(glassesShouldRead({ ...base, pausedUntil: base.now + 1 })).toBe(false);
});

const ana = { code: "DH27-H012", name: "Ana Test", roles: ["hacker"], team: "Team Kelp", waiver_signed_at: "2027-01-10T18:00:00Z", is_18_plus_on_event_day: true };

test("the card for a check-in names the person, role, team, waiver and age", () => {
  expect(cardFor({ status: "ok", ...ana })).toEqual({
    kind: "success", icon: "✓", band: "Checked in", name: "Ana Test", code: "DH27-H012",
    role: "hacker", roleText: "Hacker", detail: "Team Kelp", waiver: "signed", age: "ok",
  });
  const noWaiver = cardFor({ status: "ok", ...ana, waiver_signed_at: null, is_18_plus_on_event_day: false });
  expect(noWaiver).toMatchObject({ kind: "success", waiver: "missing", age: "under" });
  expect(cardFor({ status: "ok", ...ana, is_18_plus_on_event_day: null }).age).toBe("unknown");
});

test("already in, not on the roster, and the rest", () => {
  expect(cardFor({ status: "dupe", ...ana, checked_in_by_name: "Evan Test" })).toMatchObject({ kind: "warning", band: "Already in", detail: "by Evan Test", age: null });
  expect(cardFor({ status: "unknown", code: "DH27-X999" })).toMatchObject({ kind: "error", band: "Not on roster", name: "Unknown code", code: "DH27-X999", role: "none" });
  expect(cardFor({ status: "no_code" })).toMatchObject({ kind: "error", band: "No QR code" });
  expect(cardFor({ status: "bad_key" })).toMatchObject({ kind: "error", band: "Not connected" });
  expect(cardFor({ status: "something new" })).toMatchObject({ kind: "error", band: "Couldn't check in" });
  expect(connectedCard("Desk 1")).toMatchObject({ kind: "success", band: "Connected", name: "Desk 1" });
});

test("role colours follow the desk: mentor and judge together is both", () => {
  expect(roleOf(["mentor", "judge"])).toBe("both");
  expect(roleOf(["judge"])).toBe("judge");
  expect(roleOf(["hacker", "walk_in"])).toBe("hacker");
  expect(roleOf([])).toBe("none");
  expect(cardFor({ status: "ok", ...ana, roles: ["mentor", "judge"] }).roleText).toBe("Mentor + Judge");
});
