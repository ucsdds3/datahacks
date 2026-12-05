import { MAX_LENGTH, cleanLine } from "@/lib/applicantInput";

/**
 * A sponsor's sign-up link for its judges: /apply/mentor-judge/?sponsor=Pax%20Historia
 * (the name is optional, ?sponsor alone works). Judges from a sponsor judge that
 * sponsor's challenge, not a track, so the staff form starts with "Sponsor challenge"
 * picked, "DataHacks Industry Sponsor" ticked and the company filled in. Nothing is
 * hidden or locked: they can change any of it.
 *
 * Signing in drops the query string, so the link is remembered on this device until
 * the application is sent (signing out clears it with the portal's other settings).
 */
const SPONSOR_JUDGE_KEY = "datahacks.sponsorJudge";

export const SPONSOR_CHALLENGE = "sponsor_challenge";
/** The staff form's "How did you hear about DataHacks?" answer for a sponsor's people (STAFF_HEARD_ABOUT). */
export const SPONSOR_HEARD_ABOUT = "DataHacks Industry Sponsor";

export type SponsorJudge = { name: string };

/** Keeps `?sponsor=` from the link, if the URL has one. */
export function rememberSponsorJudge(params: URLSearchParams) {
  if (!params.has("sponsor")) return;
  const name = cleanLine(params.get("sponsor") ?? "").slice(0, MAX_LENGTH.short);
  try { localStorage.setItem(SPONSOR_JUDGE_KEY, JSON.stringify({ name })); } catch { /* storage blocked: the form starts blank */ }
}

/** The sponsor link this device came in through, or null. */
export function sponsorJudge(): SponsorJudge | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SPONSOR_JUDGE_KEY) ?? "null");
    return saved && typeof saved.name === "string" ? { name: saved.name } : null;
  } catch {
    return null;
  }
}

export function forgetSponsorJudge() {
  try { localStorage.removeItem(SPONSOR_JUDGE_KEY); } catch { /* storage blocked */ }
}

/** The blank staff form, with a sponsor link's answers filled in. */
export function withSponsorJudge<T extends { judging_track: string; heard_about: string[]; organization: string }>(
  blank: T,
  link: SponsorJudge | null,
): T {
  if (!link) return blank;
  return { ...blank, judging_track: SPONSOR_CHALLENGE, heard_about: [SPONSOR_HEARD_ABOUT], organization: link.name || blank.organization };
}
