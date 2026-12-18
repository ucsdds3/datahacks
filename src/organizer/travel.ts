import { TRAVEL_REIMBURSEMENT_TIERS } from "@/staff-portal/config";
import { isUcsd, textKey } from "./stats";
import { isDraft, isWithdrawn, placeOf, type Application, type Row, type Travel } from "./types";

/**
 * Travel reimbursement: the most each accepted hacker can be reimbursed. The
 * amounts come from the database (travel_reimbursements, set_travel_reimbursement
 * in *_travel_reimbursement.sql; loaded in data.ts) and arrive on each row as
 * `travel`. This file has what the console works out from them.
 */

/** What the drawer's dropdown offers besides a custom amount: none, then each tier. */
export const TRAVEL_CHOICES: readonly number[] = [0, ...TRAVEL_REIMBURSEMENT_TIERS.map(t => t.amount)];

export const dollars = (amount: number) => `$${amount}`;

/** The amount that counts for a row: the one an organizer saved; 0 with none saved, and for anyone who can't get one. */
export const travelAmount = (row: Pick<Row, "travel">) => row.travel?.effective ?? 0;

/** Whether the amounts were loaded for these rows (they aren't on a database from before them). */
export const hasTravel = (rows: readonly Pick<Row, "travel">[]) => rows.some(r => r.travel !== undefined);

export type TravelCounts = {
  /** Accepted hackers at each tier's amount, against its cap. */
  tiers: { amount: number; cap: number; count: number }[];
  /** Accepted hackers at any other amount above $0 (a custom one). */
  other: number;
};

/**
 * How many accepted hackers sit at each amount. Accepted means picked to
 * accept, released or not (the Accepted tab); drafts, withdrawn applications,
 * anyone picked for something else since, and anyone who answered that they
 * aren't coming don't count.
 */
export function travelCounts(rows: readonly Row[]): TravelCounts {
  const tiers = TRAVEL_REIMBURSEMENT_TIERS.map(t => ({ ...t, count: 0 }));
  let other = 0;
  for (const r of rows) {
    if (r.applicant_type !== "hacker" || isDraft(r) || isWithdrawn(r) || placeOf(r) !== "accepted" || r.attendance?.answer === "declined") continue;
    const amount = travelAmount(r);
    if (amount <= 0) continue;
    const tier = tiers.find(t => t.amount === amount);
    if (tier) tier.count++;
    else other++;
  }
  return { tiers, other };
}

// The rest is a copy of the database's rule, for the console's ?preview (which has no database).
// The database's is the one that counts: keep these the same as *_travel_reimbursement.sql.

const EAST_COAST = new RegExp("\\b(" + [
  "east coast", "eastern seaboard", "new england",
  "maine", "new hampshire", "vermont", "massachusetts", "rhode island", "connecticut", "new york", "new jersey", "pennsylvania",
  "delaware", "maryland", "virginia", "north carolina", "south carolina", "georgia", "florida",
  "district of columbia", "washington dc", "washington d c", "dc", "nyc",
  "boston", "cambridge", "amherst", "providence", "new haven", "hartford", "manhattan", "brooklyn", "queens", "bronx", "long island",
  "ithaca", "syracuse", "buffalo", "albany", "newark", "jersey city", "princeton", "new brunswick", "philadelphia", "pittsburgh",
  "state college", "baltimore", "college park", "richmond", "charlottesville", "blacksburg", "raleigh", "durham", "chapel hill",
  "charlotte", "charleston", "atlanta", "savannah", "miami", "orlando", "tampa", "jacksonville", "gainesville", "tallahassee",
].join("|") + ")\\b");
const EAST_COAST_CODES = /\b(ME|NH|VT|MA|RI|CT|NY|NJ|PA|DE|MD|VA|WV|NC|SC|GA|FL|DC)\b/;

/**
 * Whether free text ("Boston, MA", "east coast", "NYC") clearly names the US
 * East Coast: an Atlantic state spelled out (Maine to Florida, with Vermont,
 * Pennsylvania, West Virginia and DC), its two-letter code in capitals,
 * "East Coast" or "New England", or one of its big cities and college towns.
 */
export const isEastCoast = (text: string | null | undefined) =>
  !!text && (EAST_COAST.test(textKey(text)) || EAST_COAST_CODES.test(text));

const CALIFORNIA = new RegExp("\\b(" + [
  "california", "bay area", "norcal", "san francisco", "san jose", "berkeley", "oakland", "sacramento", "palo alto", "stanford",
  "santa clara", "santa cruz", "davis", "sunnyvale", "mountain view", "cupertino", "fremont",
].join("|") + ")\\b");

/**
 * Whether free text names California: spelled out, "CA" in capitals, or the
 * Bay Area and Northern California's big cities. Someone over 500 miles away
 * who is still in California is suggested the Bay Area amount.
 */
export const isCalifornia = (text: string | null | undefined) =>
  !!text && (CALIFORNIA.test(textKey(text)) || /\bCA\b/.test(text));

const OTHER_STATES = new RegExp("\\b(alabama|alaska|arizona|arkansas|colorado|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new mexico|north dakota|ohio|oklahoma|oregon|south dakota|tennessee|texas|utah|washington|wisconsin|wyoming)\\b");
const OTHER_STATE_CODES = /\b(AL|AK|AZ|AR|CO|HI|ID|IL|IN|IA|KS|KY|LA|MI|MN|MS|MO|MT|NE|NV|NM|ND|OH|OK|OR|SD|TN|TX|UT|WA|WI|WY)\b/;

/** Whether free text names a US state other than California and the East Coast ones. */
export const namesOtherState = (text: string | null | undefined) =>
  !!text && (OTHER_STATES.test(textKey(text)) || OTHER_STATE_CODES.test(text));

/**
 * The text the suggestion reads: where they say they're traveling from, and
 * the city they live in only when that answer names no place we recognise.
 */
const travelPlace = (app: Pick<Application, "travel_region" | "city_of_residence">) =>
  isCalifornia(app.travel_region) || isEastCoast(app.travel_region) || namesOtherState(app.travel_region)
    ? app.travel_region ?? ""
    : [app.travel_region, app.city_of_residence].filter(Boolean).join(" ");

type TravelAnswers = Pick<Application, "applicant_type" | "school" | "wants_travel_stipend" | "travel_distance" | "travel_region" | "city_of_residence">;

/** Only hackers from outside UC San Diego who asked for travel reimbursement can get one. */
export const canBeReimbursed = (app: Pick<TravelAnswers, "applicant_type" | "school" | "wants_travel_stipend">) =>
  app.applicant_type === "hacker" && app.wants_travel_stipend === true && !isUcsd(app.school);

/** The suggested amount from how far they're traveling (TRAVEL_DISTANCES in formOptions.ts). */
export function suggestTravel(app: TravelAnswers): number {
  if (!canBeReimbursed(app)) return 0;
  switch (textKey(app.travel_distance ?? "")) {
    case "from outside the us": return 150;
    case "over 500 miles": {
      const from = travelPlace(app);
      return isCalifornia(from) ? 50 : isEastCoast(from) ? 150 : 100;
    }
    case "200 500 miles": {
      // People misjudge the distance, but they do say where they're coming from.
      const from = travelPlace(app);
      return !isCalifornia(from) && isEastCoast(from) ? 150 : 50;
    }
    default: return 0;
  }
}

/**
 * A sample application's amounts, as the database would return them (null: off the list). Someone
 * who can't otherwise be reimbursed is on it only with an organizer's exception above $0.
 */
export function travelFor(app: TravelAnswers, override: number | null | undefined): Travel | null {
  if (!canBeReimbursed(app)) {
    return app.applicant_type === "hacker" && override ? { suggested: 0, override, effective: override } : null;
  }
  const suggested = suggestTravel(app);
  return { suggested, override: override ?? null, effective: override ?? 0 };
}
