import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { isPreview, previewChanges, previewRestore, previewWithdraw } from "./preview";
import type { Status } from "./types";

/**
 * Withdrawing and restoring an application (migration *_withdraw_and_edit.sql).
 * Withdrawn is a status: the row leaves every decision tab, release, email and
 * pass, and nobody is emailed. Restoring puts back the status it had.
 */

/** Longest reason the console takes; the database allows 500. */
export const WITHDRAW_REASON_MAX = 200;

/** Who withdrew or last edited an application, and why: organizers only, from withdrawals_and_edits. */
export type ApplicationChanges = {
  withdrawnAt: string | null;
  withdrawnBy: string | null;
  withdrawReason: string | null;
  /** The status a restore goes back to. */
  withdrawnFrom: Status | null;
  editedAt: string | null;
  editedBy: string | null;
};

type ChangesRow = {
  id: string; withdrawn_at: string | null; withdrawn_by: string | null; withdraw_reason: string | null;
  withdrawn_from_status: Status | null; edited_at: string | null; edited_by: string | null;
};

/**
 * Every application at the event that was withdrawn or edited, by id. Extra
 * detail for the drawer, so a database from before withdrawals (or any
 * failure) gives an empty map instead of an error.
 */
export async function fetchChanges(eventId: string): Promise<Map<string, ApplicationChanges>> {
  const rows = isPreview() ? previewChanges() : await (async () => {
    const { data, error } = await supabase.rpc("withdrawals_and_edits", { p_event_id: eventId });
    return error ? [] : ((data ?? []) as ChangesRow[]);
  })();
  return new Map(rows.map(r => [r.id, {
    withdrawnAt: r.withdrawn_at, withdrawnBy: r.withdrawn_by, withdrawReason: r.withdraw_reason,
    withdrawnFrom: r.withdrawn_from_status, editedAt: r.edited_at, editedBy: r.edited_by,
  }]));
}

export function useApplicationChanges(eventId: string | undefined) {
  return useQuery({
    queryKey: ["application-changes", eventId],
    enabled: !!eventId,
    queryFn: () => fetchChanges(eventId!),
  });
}

/** After a withdraw, restore or edit: the drawer's details, the changes and the stats reload. */
export function useRefreshAfterChange() {
  const client = useQueryClient();
  return () => Promise.all([
    client.invalidateQueries({ queryKey: ["application-changes"] }),
    client.invalidateQueries({ queryKey: ["organizer-application"] }),
    client.invalidateQueries({ queryKey: ["organizer-stats"] }),
  ]);
}

/** Withdraws one application at the event. Nobody is emailed. */
export async function withdrawApplication(eventId: string, id: string, reason: string): Promise<void> {
  if (isPreview()) return previewWithdraw(id, reason);
  const { error } = await supabase.rpc("withdraw_application", { p_event_id: eventId, p_application_id: id, p_reason: reason.trim() || null });
  if (error) throw error;
}

/** Puts a withdrawn application back to the status it had. */
export async function restoreApplication(eventId: string, id: string): Promise<void> {
  if (isPreview()) return previewRestore(id);
  const { error } = await supabase.rpc("restore_application", { p_event_id: eventId, p_application_id: id });
  if (error) throw error;
}
