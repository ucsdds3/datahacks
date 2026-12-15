import { supabase } from "@/lib/supabaseClient";
import type { Quota } from "./data";
import { functionErrorMessage } from "./errors";
import { isPreview, previewReminderCounts, previewSendReminderBatch } from "./preview";

// The "finish your application" reminder, from the console's side: for people
// who made an account and never submitted an application. They have no
// application, so the console never sees who they are: the database gives it
// counts (apply_reminder_counts) and the send-apply-reminder function picks
// the recipients and the wording itself.

export const APPLY_REMINDER_FUNCTION = "send-apply-reminder";

export type ReminderCounts = {
  /** Accounts with no application that haven't had the reminder. */
  due: number;
  /** Accounts already sent it. */
  reminded: number;
  /** Whether the event's applications are open (nobody is due while they're closed). */
  open: boolean;
};

/** Null when it can't be counted (for instance before the database change is deployed), so the console shows nothing. */
export async function countApplyReminders(eventId: string): Promise<ReminderCounts | null> {
  if (isPreview()) return previewReminderCounts();
  try {
    const { data, error } = await supabase.rpc("apply_reminder_counts", { p_event_id: eventId });
    const counts = data as Partial<ReminderCounts> | null;
    if (error || typeof counts?.due !== "number" || typeof counts.reminded !== "number") return null;
    return { due: counts.due, reminded: counts.reminded, open: counts.open !== false };
  } catch {
    return null;
  }
}

export type ReminderSendResult = {
  sent: number;
  /** Account ids (never addresses) and why. */
  failed: { id: string; error: string }[];
  stopped: "daily_limit" | null;
  /** Still due after this, as the server counted (null if it couldn't). */
  stillDue: number | null;
  quota: Quota | null;
};

type Reply = {
  sent?: number;
  failed?: { id: string; error: string }[];
  stopped?: "time" | "daily_limit" | "failing" | null;
  stillDue?: number | null;
  quota?: Quota | null;
};

export class ReminderSendError extends Error {
  constructor(message: string, readonly partial: ReminderSendResult) {
    super(message);
    this.name = "ReminderSendError";
  }
}

/** Requests at most; each sends up to 40, so this covers thousands. */
const MAX_ROUNDS = 60;

/**
 * Sends the reminder to everyone still due in the event, 40 per request, until
 * none are left, the daily limit stops it, or a request sends nothing (the
 * rest failed, or another organizer is sending them right now). The server
 * picks who and what and never emails anyone twice, so pressing it again
 * later only reaches the people who haven't had it.
 */
export async function sendApplyReminders(eventId: string, onProgress?: (sent: number, stillDue: number | null) => void): Promise<ReminderSendResult> {
  const total: ReminderSendResult = { sent: 0, failed: [], stopped: null, stillDue: null, quota: null };
  const seen = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let reply: Reply;
    if (isPreview()) {
      reply = await previewSendReminderBatch();
    } else {
      const { data, error } = await supabase.functions.invoke(APPLY_REMINDER_FUNCTION, { body: { eventId } });
      if (error) {
        const info = await functionErrorMessage(error, "email");
        const message = info.code === "not_deployed"
          ? `The ${APPLY_REMINDER_FUNCTION} function isn't deployed yet, so nothing was sent.`
          : info.message;
        throw new ReminderSendError(message, total);
      }
      reply = (data ?? {}) as Reply;
    }
    total.sent += reply.sent ?? 0;
    for (const f of reply.failed ?? []) {
      if (!seen.has(f.id)) { seen.add(f.id); total.failed.push(f); }
    }
    total.stillDue = typeof reply.stillDue === "number" ? reply.stillDue : null;
    total.quota = reply.quota ?? total.quota;
    onProgress?.(total.sent, total.stillDue);
    if (reply.stopped === "daily_limit") { total.stopped = "daily_limit"; break; }
    // "failing": several in a row failed (Gmail refusing the account), so asking again now would only add attempts.
    if (reply.stopped === "failing" || !reply.sent || !total.stillDue) break;
  }
  return total;
}

/**
 * One test copy of the reminder, marked "[Test]". The server only sends it if
 * the address belongs to an organizer of the event; anything else is refused.
 */
export async function sendTestReminder(eventId: string, to: string): Promise<void> {
  if (isPreview()) {
    await new Promise(resolve => setTimeout(resolve, 250));
    return;
  }
  const { error } = await supabase.functions.invoke(APPLY_REMINDER_FUNCTION, { body: { eventId, testTo: to.trim() } });
  if (!error) return;
  const info = await functionErrorMessage(error, "email");
  throw new Error(info.code === "not_deployed" ? `The ${APPLY_REMINDER_FUNCTION} function isn't deployed yet, so nothing was sent.` : info.message);
}
