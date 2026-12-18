import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { isPreview } from "./preview";
import { isMissingFunction } from "./walkIns";

/**
 * Day of → Glasses: smart glasses that check people in (migration
 * *_glasses_checkin.sql, function glasses-checkin, app packages/glasses-checkin).
 * Adding a pair makes a key, shown once as a pairing code: the glasses read it
 * with their camera, or the key is pasted into the glasses app. The database
 * keeps only a hash of it.
 */

export type Glasses = {
  id: string;
  label: string;
  added_by_name: string | null;
  added_at: string;
  last_used_at: string | null;
  scans: number;
};

export type NewGlasses = { id: string; label: string; key: string };

export const MAX_LABEL = 40;

/** Why a name can't be used, or null. Blank is fine: the database numbers it. */
export function labelProblem(label: string): string | null {
  return label.trim().length > MAX_LABEL ? `Keep the name to ${MAX_LABEL} characters.` : null;
}

/** The glasses-checkin function on this site's Supabase project. */
export const glassesFunctionUrl = () => `${(import.meta.env.VITE_SUPABASE_URL ?? "").replace(/\/+$/, "")}/functions/v1/glasses-checkin`;

/** What the pairing QR code holds: where the glasses send photos, and their key. */
export const pairingText = (key: string, functionUrl = glassesFunctionUrl()) => `${functionUrl}#${key}`;

// --- Data ----------------------------------------------------------------------

const preview: Glasses[] = [];
const previewKey = () => "dhg_" + Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

/** null on a database without the glasses migration: the card hides. */
export async function fetchGlasses(eventId: string): Promise<Glasses[] | null> {
  if (isPreview()) return preview.map(g => ({ ...g }));
  const { data, error } = await supabase.rpc("glasses_list", { p_event_id: eventId });
  if (error) {
    if (isMissingFunction(error)) return null;
    throw error;
  }
  return data as Glasses[];
}

/** Reloads every 20 seconds, for the scan counts. */
export function useGlasses(eventId: string) {
  return useQuery({ queryKey: ["glasses", eventId], queryFn: () => fetchGlasses(eventId), refetchInterval: 20_000 });
}

export async function addGlasses(eventId: string, label: string): Promise<NewGlasses> {
  if (isPreview()) {
    const g: Glasses = {
      id: `preview-${preview.length + 1}`, label: label.trim() || `Glasses ${preview.length + 1}`, added_by_name: "You",
      added_at: new Date().toISOString(), last_used_at: null, scans: 0,
    };
    preview.unshift(g);
    return { id: g.id, label: g.label, key: previewKey() };
  }
  const { data, error } = await supabase.rpc("add_glasses", { p_event_id: eventId, p_label: label.trim() || null });
  if (error) throw error;
  return data as NewGlasses;
}

/** Their key stops working at once. */
export async function removeGlasses(eventId: string, id: string): Promise<boolean> {
  if (isPreview()) {
    const i = preview.findIndex(g => g.id === id);
    if (i >= 0) preview.splice(i, 1);
    return i >= 0;
  }
  const { data, error } = await supabase.rpc("remove_glasses", { p_event_id: eventId, p_id: id });
  if (error) throw error;
  return data as boolean;
}
