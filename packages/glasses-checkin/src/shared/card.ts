/**
 * The result card on the phone screen, laid out like the check-in desk's
 * (DS3-DataHacks-Check-in): a coloured band (Checked in / Already in / Not on
 * roster) over the person's name, code, role, waiver and age. No Mentra
 * imports, so `bun test` covers it.
 */

import type { Answer } from "./answer";

export type CardKind = "success" | "warning" | "error";
/** The desk's role colours; mentor and judge together is "both". */
export type Role = "hacker" | "mentor" | "judge" | "both" | "none";

export type Card = {
  kind: CardKind;
  icon: string;
  band: string;
  name: string;
  code: string | null;
  role: Role;
  /** "Hacker", "Mentor + Judge" */
  roleText: string | null;
  /** The rest of the line under the name: team, who checked them in, what to do. */
  detail: string | null;
  /** null: the answer didn't say. */
  waiver: "signed" | "missing" | null;
  /** Fresh check-ins only. */
  age: "ok" | "under" | "unknown" | null;
};

type FullAnswer = Answer & { team?: string | null };

const SINGULAR: Record<string, string> = { hacker: "Hacker", mentor: "Mentor", judge: "Judge" };

export function roleOf(roles: readonly string[] | null | undefined): Role {
  const list = roles ?? [];
  if (list.includes("mentor") && list.includes("judge")) return "both";
  return (["hacker", "judge", "mentor"] as const).find(r => list.includes(r)) ?? "none";
}

const roleText = (roles: readonly string[] | null | undefined) => {
  const named = (roles ?? []).filter(r => SINGULAR[r]).map(r => SINGULAR[r]);
  return named.length ? named.join(" + ") : "Attendee";
};

const waiverOf = (a: FullAnswer): Card["waiver"] =>
  a.waiver_signed_at === undefined ? null : a.waiver_signed_at ? "signed" : "missing";

const notice = (kind: CardKind, band: string, detail: string | null, icon = kind === "success" ? "✓" : "✕"): Card =>
  ({ kind, icon, band, name: band, code: null, role: "none", roleText: null, detail, waiver: null, age: null });

/** The card for an answer from the glasses-checkin function. */
export function cardFor(a: FullAnswer): Card {
  const person = {
    name: a.name?.trim() || a.code || "Someone",
    code: a.code ?? null,
    role: roleOf(a.roles),
    roleText: roleText(a.roles),
  };
  switch (a.status) {
    case "ok":
      return {
        kind: "success", icon: "✓", band: "Checked in", ...person,
        detail: a.team?.trim() || null,
        waiver: waiverOf(a),
        age: a.is_18_plus_on_event_day === true ? "ok" : a.is_18_plus_on_event_day === false ? "under" : "unknown",
      };
    case "dupe":
      return {
        kind: "warning", icon: "↺", band: "Already in", ...person,
        detail: a.checked_in_by_name ? `by ${a.checked_in_by_name}` : null,
        waiver: waiverOf(a), age: null,
      };
    case "unknown":
      return { ...notice("error", "Not on roster", null), name: "Unknown code", code: a.code ?? null };
    case "not_a_code":
      return notice("error", "Not a check-in code", null);
    case "no_code":
      return notice("error", "No QR code", "Try again closer.");
    case "bad_key":
      return notice("error", "Not connected", "Add the glasses again in the console.");
    case "not_organizer":
      return notice("error", "Not connected", "Whoever added these glasses isn't an organizer anymore.");
    default:
      return notice("error", "Couldn't check in", "Try again.");
  }
}

export const NO_CONNECTION_CARD = notice("error", "No connection", "Try again.");
export const NO_PHOTO_CARD = notice("error", "No photo", "The camera didn't take a photo.");
export const connectedCard = (label: string | null | undefined): Card =>
  ({ ...notice("success", "Connected", null), name: label || "Glasses" });
