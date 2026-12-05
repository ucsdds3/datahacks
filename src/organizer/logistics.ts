import { supabase } from "@/lib/supabaseClient";
import { OVERNIGHT_STAY, TEAM_MATCHING } from "@/staff-portal/formOptions";
import { fetchAllPages } from "./data";
import { isPreview, previewLogistics } from "./preview";
import type { Application } from "./types";

/**
 * Hackers' event details (*_hacker_logistics.sql) for the hackers CSV: shirt
 * sizes, food, emergency contacts, overnight stays and team matching. Loaded
 * when an organizer exports, not with the table, so the list load stays small
 * and emergency contacts aren't fetched for every page view.
 */
export const LOGISTICS_FIELDS = [
  "id", "shirt_size", "dietary_restrictions", "emergency_contact_name", "emergency_contact_phone",
  "emergency_contact_relation", "overnight_stay", "team_matching",
] as const satisfies readonly (keyof Application)[];

export type Logistics = Pick<Application, (typeof LOGISTICS_FIELDS)[number]>;

type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

/** Every hacker's event details at the event, by application id. */
export async function fetchLogistics(eventId: string): Promise<Map<string, Logistics>> {
  const rows = isPreview() ? previewLogistics() : await fetchAllPages<Logistics>((from, to) =>
    supabase.from("applications").select(LOGISTICS_FIELDS.join(", "))
      .eq("event_id", eventId).eq("applicant_type", "hacker")
      .order("created_at", { ascending: true }).order("id", { ascending: true }).range(from, to) as unknown as Page<Logistics>);
  return new Map(rows.map(r => [r.id, r]));
}

/** The form's wording for a saved code (OVERNIGHT_STAY, TEAM_MATCHING); unknown codes as saved. */
export const codeLabel = (options: Record<string, string>, code: string | null | undefined) =>
  code ? Object.keys(options).find(label => options[label] === code) ?? code : null;

/** The CSV's event-details columns, blank for anyone who hasn't answered them (or isn't a hacker). */
export const LOGISTICS_CSV: { header: string; value: (l: Logistics | undefined) => string }[] = [
  { header: "T-shirt size", value: l => l?.shirt_size ?? "" },
  { header: "Dietary restrictions", value: l => l?.dietary_restrictions ?? "" },
  { header: "Emergency contact", value: l => l?.emergency_contact_name ?? "" },
  { header: "Emergency contact phone", value: l => l?.emergency_contact_phone ?? "" },
  { header: "Emergency contact relationship", value: l => l?.emergency_contact_relation ?? "" },
  { header: "Staying overnight", value: l => codeLabel(OVERNIGHT_STAY, l?.overnight_stay) ?? "" },
  { header: "Teammates", value: l => codeLabel(TEAM_MATCHING, l?.team_matching) ?? "" },
];
