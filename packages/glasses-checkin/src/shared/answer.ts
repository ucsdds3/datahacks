/**
 * What the glasses say, and which light they show, for each answer from the
 * glasses-checkin function. No Mentra imports, so the site's tests cover it
 * (src/organizer/glassesApp.test.ts).
 */

/** The function's answer: check_in_by_code's desk card, or one of the function's own statuses. */
export type Answer = {
  status?: string;
  name?: string | null;
  code?: string | null;
  roles?: string[] | null;
  checked_in_by_name?: string | null;
  waiver_signed_at?: string | null;
  is_18_plus_on_event_day?: boolean | null;
  label?: string | null;
  event_name?: string | null;
  error?: string;
};

export type Light = "green" | "orange" | "red";

/** One line in the app's list of scans. */
export type Result = { say: string; light: Light };

const who = (a: Answer) => a.name?.trim() || a.code || "Someone";

/** Roles other than hacker, e.g. ", mentor". */
const roles = (a: Answer) => {
  const extra = (a.roles ?? []).filter(r => r && r !== "hacker").map(r => r.replace(/_/g, " "));
  return extra.length ? `, ${extra.join(" and ")}` : "";
};

/** What to say about a photo's answer. A pairing code is handled before this. */
export function result(a: Answer): Result {
  switch (a.status) {
    case "ok": {
      const issues = [
        !a.waiver_signed_at && "No waiver.",
        a.is_18_plus_on_event_day === false && "Under 18.",
      ].filter(Boolean);
      return { say: [`Checked in: ${who(a)}${roles(a)}.`, ...issues].join(" "), light: issues.length ? "orange" : "green" };
    }
    case "dupe":
      return { say: `Already checked in: ${who(a)}${a.checked_in_by_name ? `, by ${a.checked_in_by_name}` : ""}.`, light: "orange" };
    case "unknown":
      return { say: "That code isn't on the list.", light: "red" };
    case "no_code":
      return { say: "No QR code. Try again closer.", light: "red" };
    case "not_a_code":
      return { say: "That QR code isn't a check-in code.", light: "red" };
    case "name_mismatch":
      return { say: "The printed name doesn't match that code.", light: "red" };
    case "bad_key":
      return { say: "These glasses aren't connected. Look at a pairing code from the console.", light: "red" };
    case "not_organizer":
      return { say: "Whoever added these glasses isn't an organizer anymore. Add them again in the console.", light: "red" };
    default:
      return { say: "Couldn't check them in. Try again.", light: "red" };
  }
}

export const NO_CONNECTION: Result = { say: "No connection. Try again.", light: "red" };
export const NO_PHOTO: Result = { say: "The camera didn't take a photo. Try again.", light: "red" };
export const connected = (label: string | null | undefined): Result =>
  ({ say: label ? `Connected: ${label}.` : "Connected.", light: "green" });
