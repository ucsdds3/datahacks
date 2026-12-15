import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { walkInLink } from "@/pages/walkInData";
import { isPreview } from "./preview";

/**
 * Day of → Walk-ins: the secret link someone who never applied uses at the
 * door (migration *_walk_in_link.sql). The database keeps only a hash of the
 * link's secret, so the link itself is remembered in this browser, per event,
 * from the moment it's made; another browser can only make a new link, which
 * replaces it.
 */

export type WalkIn = {
  id: string;
  attendee_id: string;
  code: string;
  name: string;
  email: string;
  school: string;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  dietary_restrictions: string | null;
  created_at: string;
  checked_in_at: string | null;
  waiver_signed_at: string | null;
};

/** walk_in_overview(event). */
export type WalkInOverview = {
  enabled: boolean;
  has_link: boolean;
  max_walk_ins: number;
  rotated_at: string | null;
  walk_ins: WalkIn[];
};

export const MAX_WALK_INS = 1000;

/** Why a cap can't be saved, or null. */
export function capProblem(value: string): string | null {
  const n = Number(value);
  return value.trim() === "" || !Number.isInteger(n) || n < 0 || n > MAX_WALK_INS ? `Enter a whole number from 0 to ${MAX_WALK_INS}.` : null;
}

/**
 * The database has no walk-in functions yet (before the migration): PostgREST's
 * PGRST202 "Could not find the function", Postgres 42883, or a bare 404.
 */
export function isMissingFunction(error: unknown): boolean {
  const e = error as { code?: string; status?: number; message?: string } | null;
  if (!e) return false;
  return e.code === "PGRST202" || e.code === "42883" || e.status === 404 || /could not find the function/i.test(e.message ?? "");
}

// --- The link's secret, kept in this browser ---------------------------------

const storageKey = (eventId: string) => `datahacks.walkInLink.${eventId}`;

export function loadToken(eventId: string): string | null {
  try {
    const value = localStorage.getItem(storageKey(eventId));
    return value && /^[0-9a-f]{64}$/.test(value) ? value : null;
  } catch { return null; }
}

export function saveToken(eventId: string, token: string | null) {
  try {
    if (token) localStorage.setItem(storageKey(eventId), token);
    else localStorage.removeItem(storageKey(eventId));
  } catch { /* storage blocked: the link shows until the page is closed */ }
}

/** The link to share, on this site. */
export const linkFor = (token: string) => walkInLink(window.location.origin, token);

// --- Data ----------------------------------------------------------------------

const preview: WalkInOverview = { enabled: false, has_link: false, max_walk_ins: 50, rotated_at: null, walk_ins: [] };
const previewToken = () => Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

/** null on a database without the walk-in migration: the card hides. */
export async function fetchWalkIns(eventId: string): Promise<WalkInOverview | null> {
  if (isPreview()) return { ...preview };
  const { data, error } = await supabase.rpc("walk_in_overview", { p_event_id: eventId });
  if (error) {
    if (isMissingFunction(error)) return null;
    throw error;
  }
  return data as WalkInOverview;
}

/** Reloads every 20 seconds: walk-ins register while the page is open. */
export function useWalkIns(eventId: string) {
  return useQuery({ queryKey: ["walk-ins", eventId], queryFn: () => fetchWalkIns(eventId), refetchInterval: 20_000 });
}

type LinkAnswer = { enabled: boolean; max_walk_ins: number; has_link: boolean; token?: string };

/** Switches the link on or off and/or sets the cap. Switching on the first time answers the new link's secret. */
export async function setWalkInLink(eventId: string, change: { enabled?: boolean; max?: number }): Promise<LinkAnswer> {
  if (isPreview()) {
    const token = change.enabled && !preview.has_link ? previewToken() : undefined;
    Object.assign(preview, {
      enabled: change.enabled ?? preview.enabled, max_walk_ins: change.max ?? preview.max_walk_ins,
      has_link: preview.has_link || !!token,
    });
    return { enabled: preview.enabled, max_walk_ins: preview.max_walk_ins, has_link: preview.has_link, token };
  }
  const { data, error } = await supabase.rpc("set_walk_in_link", {
    p_event_id: eventId, p_enabled: change.enabled ?? null, p_max_walk_ins: change.max ?? null,
  });
  if (error) throw error;
  return data as LinkAnswer;
}

/** A new secret: the old link stops working at once. */
export async function newWalkInLink(eventId: string): Promise<string> {
  if (isPreview()) {
    preview.has_link = true;
    return previewToken();
  }
  const { data, error } = await supabase.rpc("new_walk_in_link", { p_event_id: eventId });
  if (error) throw error;
  return (data as { token: string }).token;
}

/** Takes a walk-in off the roster. Refused once they're checked in. */
export async function removeWalkIn(eventId: string, walkInId: string): Promise<"removed" | "checked_in" | "not_found"> {
  const { data, error } = await supabase.rpc("remove_walk_in", { p_event_id: eventId, p_walk_in_id: walkInId });
  if (error) throw error;
  return (data as { status: "removed" | "checked_in" | "not_found" }).status;
}
