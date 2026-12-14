import { supabase } from "@/lib/supabaseClient";

/**
 * The event the portal is taking applications for, by its code in the
 * `events` table. Applications, roles and check-in codes are all per event, so
 * for a new year: add the event in Table Editor -> events, then change this.
 * Applications stay closed until that row's `applications_open` is turned on.
 */
export const EVENT_CODE = "DH27";

let cached: Promise<string> | null = null;

/** The current event's id. Throws if the event is missing, so a form can say so. */
export function currentEventId(): Promise<string> {
  cached ??= (async () => {
    const { data, error } = await supabase.from("events").select("id").eq("code", EVENT_CODE).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error(`No event with code ${EVENT_CODE}. Add it in Supabase: Table Editor -> events.`);
    return data.id as string;
  })().catch(error => {
    cached = null;
    throw error;
  });
  return cached;
}

/**
 * Whether the current event takes applications (events.applications_open), the
 * date to announce while it doesn't (events.applications_open_at, optional),
 * and the stated deadline for hacker applications (events.applications_close_at,
 * optional: with none, nothing closes by itself). The switch covers every kind
 * of application; the deadline only hackers'.
 * Not cached: an organizer can flip the switch while someone has the page open.
 * The database enforces both; this only decides what the apply pages show.
 */
export type ApplicationWindow = { open: boolean; opensAt: string | null; closesAt: string | null };

export async function fetchApplicationWindow(): Promise<ApplicationWindow> {
  // Every column, so this still reads on a database from before applications_close_at.
  const { data, error } = await supabase
    .from("events")
    .select("*")
    .eq("code", EVENT_CODE)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`No event with code ${EVENT_CODE}. Add it in Supabase: Table Editor -> events.`);
  return { open: data.applications_open === true, opensAt: data.applications_open_at ?? null, closesAt: data.applications_close_at ?? null };
}

/**
 * How long after the stated deadline the server still takes a hacker
 * application: a copy of applications_close_grace() in migration
 * *_applications_close_at.sql, for what the apply page and the console show.
 * The database is the one that decides; a test fails when the two drift.
 */
export const APPLICATIONS_CLOSE_GRACE_MS = 2 * 60 * 1000;

/**
 * Whether hacker applications have closed by themselves: from the stated
 * deadline plus the grace, as hacker_applications_closed() in the database.
 */
export function hackerApplicationsClosed(closesAt: string | null | undefined, now = new Date()): boolean {
  const when = closesAt ? new Date(closesAt) : null;
  return !!when && !Number.isNaN(when.getTime()) && now.getTime() >= when.getTime() + APPLICATIONS_CLOSE_GRACE_MS;
}

const PACIFIC = "America/Los_Angeles";

/** "December 21 at 11:59 PM Pacific": a deadline as the homepage and the database's refusal word it. */
export function deadlineText(closesAt: string | Date): string {
  const when = new Date(closesAt);
  return (`${when.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: PACIFIC })} at ` +
    `${when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: PACIFIC })} Pacific`).replace(/\s+/g, " ");
}

/** "Applications open on November 3, 2026" while that's still ahead (Pacific time), otherwise a plain "not open". */
export function closedTitle(opensAt: string | null, now = new Date()): string {
  const when = opensAt ? new Date(opensAt) : null;
  if (!when || Number.isNaN(when.getTime()) || when <= now) return "Applications aren't open right now";
  const date = when.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });
  return `Applications open on ${date}`;
}
