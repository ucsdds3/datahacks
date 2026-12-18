import { supabase } from "@/lib/supabaseClient";
import { isPreview } from "./preview";

/**
 * The hardware desk (migration *_hardware_checkout.sql): Arduino Uno Q boards,
 * one per person, and sensor kits, one per team, lent by scanning the hacker's
 * check-in code. Everything goes through the hardware_* functions; organizers only.
 */

export type HardwareKind = "uno_q" | "sensor_kit";
export const HARDWARE_KINDS: readonly HardwareKind[] = ["uno_q", "sensor_kit"];
export const KIND_LABEL: Record<HardwareKind, string> = { uno_q: "Uno Q", sensor_kit: "Sensor kit" };

export type Counts = Record<HardwareKind, { total: number; out: number }>;
export type Held = { loan_id: string; item_number: string };
export type Person = {
  status: "ok" | "not_on_roster" | "checked_out" | "item_out" | "already_has" | "team_has";
  code?: string;
  item_number?: string;
  holder?: string;
  attendee?: { id: string; code: string; name: string; email: string | null; roles: string[]; checked_in: boolean };
  uno_q?: Held | null;
  team?: { members: { attendee_id: string; name: string; me: boolean }[]; sensor_kit: (Held & { holder: string }) | null };
  counts?: Counts;
};
export type Loan = {
  loan_id: string;
  kind: HardwareKind;
  item_number: string;
  code: string;
  name: string;
  email: string | null;
  phone: string | null;
  team: string[] | null;
  checked_out_at: string;
  returned_at: string | null;
};
export type Overview = { counts: Counts; loans: Loan[] };

/** What the desk says after a scan or a checkout. null when there's nothing to add. */
export function outcomeText(p: Person, kind: HardwareKind): { tone: "good" | "bad"; text: string } | null {
  switch (p.status) {
    case "not_on_roster": return { tone: "bad", text: `${p.code || "That code"} isn't on the check-in list.` };
    case "checked_out": return { tone: "good", text: `${KIND_LABEL[kind]} ${p.item_number} is out to ${p.attendee?.name}.` };
    case "item_out": return { tone: "bad", text: `${KIND_LABEL[kind]} ${p.item_number} is already out to ${p.holder}.` };
    case "already_has": return { tone: "bad", text: `${p.attendee?.name} already has Uno Q ${p.uno_q?.item_number}.` };
    case "team_has": return { tone: "bad", text: `This team already has sensor kit ${p.team?.sensor_kit?.item_number} (${p.team?.sensor_kit?.holder}).` };
    default: return null;
  }
}

/** Whether this person can take one of this kind right now. */
export const canTake = (p: Person, kind: HardwareKind) =>
  !!p.attendee && (kind === "uno_q" ? !p.uno_q : !p.team?.sensor_kit);

export const matchesLoan = (loan: Loan, query: string) => {
  const q = query.trim().toLowerCase();
  return !q || [loan.item_number, loan.name, loan.email ?? "", loan.code, ...(loan.team ?? [])].some(v => v.toLowerCase().includes(q));
};

// ---- preview (npm run dev, ?preview): a few people and loans kept in memory ----
type MockPerson = { id: string; code: string; name: string; email: string; team: string };
const MOCK_PEOPLE: MockPerson[] = [
  { id: "p1", code: "DH27-H001", name: "Ava Chen", email: "ava@example.com", team: "t1" },
  { id: "p2", code: "DH27-H002", name: "Ivy Park", email: "ivy@example.com", team: "t1" },
  { id: "p3", code: "DH27-H003", name: "Jon Reyes", email: "jon@example.com", team: "t3" },
];
let mockLoans: (Loan & { attendee: string; teamId: string | null })[] = [
  { loan_id: "l1", kind: "uno_q", item_number: "U-014", code: "DH27-H002", name: "Ivy Park", email: "ivy@example.com", phone: "(555) 010-0002",
    team: null, checked_out_at: "2027-01-16T10:05:00-08:00", returned_at: null, attendee: "p2", teamId: null },
];
const mockCounts = (): Counts => ({
  uno_q: { total: 125, out: mockLoans.filter(l => l.kind === "uno_q" && !l.returned_at).length },
  sensor_kit: { total: 50, out: mockLoans.filter(l => l.kind === "sensor_kit" && !l.returned_at).length },
});
function mockPerson(code: string): Person {
  const who = MOCK_PEOPLE.find(p => p.code === code.trim().toUpperCase());
  if (!who) return { status: "not_on_roster", code: code.trim().toUpperCase(), counts: mockCounts() };
  const open = mockLoans.filter(l => !l.returned_at);
  const board = open.find(l => l.kind === "uno_q" && l.attendee === who.id);
  const kit = open.find(l => l.kind === "sensor_kit" && l.teamId === who.team);
  return {
    status: "ok",
    attendee: { id: who.id, code: who.code, name: who.name, email: who.email, roles: ["hacker"], checked_in: true },
    uno_q: board ? { loan_id: board.loan_id, item_number: board.item_number } : null,
    team: {
      members: MOCK_PEOPLE.filter(p => p.team === who.team).map(p => ({ attendee_id: p.id, name: p.name, me: p.id === who.id })),
      sensor_kit: kit ? { loan_id: kit.loan_id, item_number: kit.item_number, holder: kit.name } : null,
    },
    counts: mockCounts(),
  };
}
function mockCheckOut(code: string, kind: HardwareKind, item: string): Person {
  const person = mockPerson(code);
  if (!person.attendee) return person;
  const number = item.trim().toUpperCase();
  const taken = mockLoans.find(l => !l.returned_at && l.kind === kind && l.item_number === number);
  if (taken) return { ...person, status: "item_out", item_number: number, holder: taken.name };
  if (kind === "uno_q" && person.uno_q) return { ...person, status: "already_has" };
  if (kind === "sensor_kit" && person.team?.sensor_kit) return { ...person, status: "team_has" };
  const who = MOCK_PEOPLE.find(p => p.id === person.attendee!.id)!;
  mockLoans = [{
    loan_id: `l${mockLoans.length + 1}`, kind, item_number: number, code: who.code, name: who.name, email: who.email, phone: null,
    team: kind === "sensor_kit" ? MOCK_PEOPLE.filter(p => p.team === who.team).map(p => p.name) : null,
    checked_out_at: new Date().toISOString(), returned_at: null, attendee: who.id, teamId: kind === "sensor_kit" ? who.team : null,
  }, ...mockLoans];
  return { ...mockPerson(code), status: "checked_out", item_number: number };
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data as T;
}

export const lookUp = (eventId: string, code: string) =>
  isPreview() ? Promise.resolve(mockPerson(code)) : rpc<Person>("hardware_person", { p_event_id: eventId, p_code: code });

export const checkOut = (eventId: string, code: string, kind: HardwareKind, item: string) =>
  isPreview() ? Promise.resolve(mockCheckOut(code, kind, item))
    : rpc<Person>("hardware_check_out", { p_event_id: eventId, p_code: code, p_kind: kind, p_item_number: item });

export async function giveBack(eventId: string, loanId: string): Promise<void> {
  if (isPreview()) {
    mockLoans = mockLoans.map(l => (l.loan_id === loanId && !l.returned_at ? { ...l, returned_at: new Date().toISOString() } : l));
    return;
  }
  await rpc("hardware_return", { p_event_id: eventId, p_loan_id: loanId });
}

export const fetchOverview = (eventId: string) =>
  isPreview() ? Promise.resolve<Overview>({ counts: mockCounts(), loans: mockLoans.map(({ attendee: _a, teamId: _t, ...loan }) => loan) })
    : rpc<Overview>("hardware_overview", { p_event_id: eventId });
