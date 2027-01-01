import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { isPreview } from "./preview";

/**
 * The team's liability waivers: organizers and volunteers. Everyone signs the same
 * PowerForm as hackers, mentors and judges. Organizers sign from the banner on
 * every console page; volunteers (no console access) get their own link from an
 * organizer. DocuSign's completion email records it (record_waiver_from_inbox
 * matches both), or an organizer marks a teammate after seeing that email.
 * Migration *_team_waivers.sql.
 */

export type TeamRole = "organizer" | "volunteer";

/** One organizer, open organizer invite or volunteer, and their waiver. */
export type TeamWaiver = {
  email: string;
  name: string | null;
  role: TeamRole;
  status: "active" | "invited";
  signed_at: string | null;
  source: string | null;
};

export const PREVIEW_TEAM_WAIVERS: TeamWaiver[] = [
  { email: "lead@example.com", name: null, role: "organizer", status: "active", signed_at: "2026-12-30T18:05:00Z", source: "docusign_inbox" },
  { email: "logistics@example.com", name: null, role: "organizer", status: "active", signed_at: null, source: null },
  { email: "preview@ds3.club", name: null, role: "organizer", status: "active", signed_at: null, source: null },
  { email: "sponsors@example.com", name: null, role: "organizer", status: "invited", signed_at: null, source: null },
  { email: "helper@example.com", name: "Alex Helper", role: "volunteer", status: "active", signed_at: null, source: null },
  { email: "runner@example.com", name: "Sam Runner", role: "volunteer", status: "active", signed_at: "2026-12-31T01:10:00Z", source: "manual" },
];

export const teamWaiversKey = (eventId: string) => ["team-waivers", eventId];
export const myWaiverKey = (eventId: string, userId: string) => ["my-waiver", eventId, userId];

/** The event's organizers, open invites and volunteers with their waivers (organizers only). */
export function useTeamWaivers(eventId: string) {
  return useQuery({
    queryKey: teamWaiversKey(eventId),
    queryFn: async () => {
      if (isPreview()) return PREVIEW_TEAM_WAIVERS;
      const { data, error } = await supabase.rpc("team_waivers", { p_event_id: eventId });
      if (error) throw error;
      return (data ?? []) as TeamWaiver[];
    },
  });
}

/**
 * When the signed-in organizer's own waiver was signed, or null. Read through the
 * "waivers self read" policy. Dev `?preview&waiver=signed` shows it signed.
 */
export function useMyWaiver(eventId: string, userId: string) {
  return useQuery({
    queryKey: myWaiverKey(eventId, userId),
    queryFn: async (): Promise<string | null> => {
      if (isPreview()) return new URLSearchParams(window.location.search).get("waiver") === "signed" ? "2026-12-31T20:00:00Z" : null;
      const { data, error } = await supabase
        .from("waivers")
        .select("signed_at")
        .eq("event_id", eventId)
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      return (data?.signed_at as string | undefined) ?? null;
    },
  });
}

export type TeamMarkResult =
  | { status: "marked" | "already_on_file"; signed_at: string; source?: string }
  | { status: "invited" | "not_on_team" | "self" };

/** Marks a teammate's waiver signed after seeing their DocuSign completion email (source 'manual'). */
export async function markTeamWaiverSeen(eventId: string, email: string, note: string | null): Promise<TeamMarkResult> {
  if (isPreview()) return { status: "marked", signed_at: new Date().toISOString() };
  const { data, error } = await supabase.rpc("mark_team_waiver_seen", { p_event_id: eventId, p_email: email, p_note: note });
  if (error) throw error;
  return data as TeamMarkResult;
}

export const TEAM_MARK_FAILED: Record<"invited" | "not_on_team" | "self", string> = {
  invited: "They haven't signed in yet, so there's no account to attach a waiver to.",
  not_on_team: "That email isn't an organizer or volunteer for this event.",
  self: "You can't mark your own waiver. Sign it, or ask another organizer.",
};

/** Adds a volunteer: waiver only, no console. "organizer" means they already organize this event. */
export async function addVolunteer(eventId: string, email: string, name: string | null): Promise<"added" | "updated" | "organizer"> {
  if (isPreview()) throw new Error("Preview only: nobody is added.");
  const { data, error } = await supabase.rpc("add_volunteer", { p_event_id: eventId, p_email: email, p_name: name });
  if (error) throw error;
  return data as "added" | "updated" | "organizer";
}

/** Takes a volunteer off the list, with their waiver record. */
export async function removeVolunteer(eventId: string, email: string): Promise<"removed" | "not_found"> {
  if (isPreview()) throw new Error("Preview only: nobody is removed.");
  const { data, error } = await supabase.rpc("remove_volunteer", { p_event_id: eventId, p_email: email });
  if (error) throw error;
  return data as "removed" | "not_found";
}

/** The name Google gave the account, for the waiver's name field. Empty if there's none. */
export function googleName(metadata: Record<string, unknown> | undefined): string {
  const name = metadata?.full_name ?? metadata?.name;
  return typeof name === "string" ? name.trim() : "";
}
