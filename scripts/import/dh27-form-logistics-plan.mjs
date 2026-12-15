// The "DataHacks 2027: Event Details" Google Form import's steps, without the
// network or the command line, so they can be tested
// (dh27-form-logistics-plan.test.mjs). dh27-form-logistics.mjs wires them to
// the Supabase API. Same rules as the DH26 import (dh26-logistics-plan.mjs):
// a missed match beats a wrong one, and nothing already in the portal changes.

import {
  LOGISTICS_COLUMNS, dietaryRestrictions, oneLine, overnightStay, shirtSize,
} from "./dh26-logistics-normalize.mjs";

/** What logistics_source becomes on a row this import is the first to fill. */
export const SOURCE = "dh27_form";

/** The form's question titles, as the responses sheet exports them. */
export const HEADERS = {
  timestamp: "Timestamp",
  email: "Email",
  first: "First name",
  last: "Last name",
  ecName: "Emergency contact name",
  ecPhone: "Emergency contact phone number",
  ecRelation: "Emergency contact relationship",
  shirt: "T-shirt size",
  overnight: "Will you stay at the venue overnight?",
  team: "Would you like help finding teammates?",
  dietary: "Food allergies or dietary restrictions",
};

/** A counter: count[name] += n. */
export function counter() {
  const count = {};
  const bump = (k, n = 1) => { count[k] = (count[k] ?? 0) + n; };
  return { count, bump };
}

// ---- Normalizing answers ---------------------------------------------------

// The form used the portal's wording (TEAM_MATCHING in src/staff-portal/formOptions.ts).
const TEAM = {
  "yes, i'm looking for a team": "looking_for_team",
  "yes, my team is looking for more members": "team_needs_members",
  "no, my team is set": "have_full_team",
};

/** The form's three team-matching options -> the portal's codes. */
export function teamMatching(raw) {
  const text = oneLine(raw).toLowerCase().replace(/[‘’]/g, "'").replace(/\.$/, "");
  if (!text) return { value: null, unmapped: false };
  return text in TEAM ? { value: TEAM[text], unmapped: false } : { value: null, unmapped: true };
}

/**
 * A phone number as application_emergency_contact_phone_check takes it, only
 * when there is one way to read it:
 *   10 digits whose area code starts 2-9, or 11 digits starting with 1 -> "(858) 555-0100"
 *   typed with a "+" (or a leading 00) and 8-15 digits                  -> "+447700900123"
 * Anything else (letters, two numbers in one box, a number from abroad typed
 * without its country code) is unmapped and left blank, never guessed.
 */
export function phone(raw) {
  let text = oneLine(raw, 100);
  if (!text) return { value: null, unmapped: false };
  if (/^\d+\.0$/.test(text)) text = text.slice(0, -2);
  if (!/^[\d\s().+\-]+$/.test(text)) return { value: null, unmapped: true };
  text = text.replace(/^\(\s*(\+\d{1,3})\s*\)/, "$1 ");   // "(+91) 98765 55501"
  const plus = /^\+/.test(text) || /^00[1-9]/.test(text);
  if (/\+/.test(text.slice(1))) return { value: null, unmapped: true };
  let digits = text.replace(/\D/g, "");
  if (!text.startsWith("+") && plus) digits = digits.slice(2);
  const us = (!plus && digits.length === 10) ? digits : (digits.length === 11 && digits[0] === "1") ? digits.slice(1) : null;
  if (us) {
    return /^[2-9]/.test(us)
      ? { value: `(${us.slice(0, 3)}) ${us.slice(3, 6)}-${us.slice(6)}`, unmapped: false }
      : { value: null, unmapped: true };
  }
  if (plus && digits[0] !== "1" && digits.length >= 8 && digits.length <= 15) return { value: `+${digits}`, unmapped: false };
  return { value: null, unmapped: true };
}

/**
 * One response's answers as portal columns. Returns { values, unmapped }:
 * values has only the columns with something to store, unmapped lists the
 * columns that had an answer we couldn't use (left blank and counted).
 */
export function logisticsFromResponse(row) {
  const values = {};
  const unmapped = [];
  const name = oneLine(row[HEADERS.ecName], 200);
  if (name) {
    values.emergency_contact_name = name;
    const relation = oneLine(row[HEADERS.ecRelation], 100);
    if (relation) values.emergency_contact_relation = relation;
    const p = phone(row[HEADERS.ecPhone]);
    if (p.value) values.emergency_contact_phone = p.value;
    if (p.unmapped) unmapped.push("emergency_contact_phone");
  }
  for (const [column, header, fn] of [
    ["dietary_restrictions", HEADERS.dietary, dietaryRestrictions],
    ["shirt_size", HEADERS.shirt, shirtSize],
    ["overnight_stay", HEADERS.overnight, overnightStay],
    ["team_matching", HEADERS.team, teamMatching],
  ]) {
    const r = fn(row[header]);
    if (r.value) values[column] = r.value;
    if (r.unmapped) unmapped.push(column);
  }
  return { values, unmapped };
}

// ---- Matching responses to applications --------------------------------------

export const emailKey = (raw) => oneLine(raw).toLowerCase();

/** "José  O'Neil-Smith" -> "jose oneil smith": case, accents, punctuation and spacing don't count. */
export const nameKey = (first, last) =>
  `${oneLine(first)} ${oneLine(last)}`.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/['’`.]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** "11/18/2026 14:03:22" (the sheet's Timestamp) -> a sortable number; NaN if it isn't one. */
export function timestampValue(raw) {
  const m = oneLine(raw).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return NaN;
  const [, mo, d, y, h = "0", mi = "0", s = "0"] = m;
  return Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
}

/**
 * Matches each response to one hacker application of the event.
 *
 * responses: the CSV rows (objects keyed by HEADERS), in sheet order.
 * applications: every application of the event, any type:
 *   { id, applicant_type, email, first_name, last_name, ... }.
 *
 * By email (case-insensitive) first. A response whose email matches no
 * application falls back to first + last name, and only when exactly one
 * application of the event (of any type) has that name and it is a hacker's.
 * When several responses land on one application, the latest (by Timestamp,
 * then sheet order) is kept.
 *
 * Returns { matched: [{ app, row, rowNumber, how, superseded }], skipped: [{ rowNumber, row, reason }] }.
 * rowNumber is the sheet's row (header = 1). superseded counts the earlier
 * responses the kept one replaced; emails lists every address they used.
 */
export function matchResponses(responses, applications, { includeName = false } = {}, bump = () => {}) {
  const byEmail = new Map();
  const byName = new Map();
  for (const app of applications) {
    const e = emailKey(app.email);
    if (e) byEmail.set(e, [...(byEmail.get(e) ?? []), app]);
    const n = nameKey(app.first_name, app.last_name);
    if (n) byName.set(n, [...(byName.get(n) ?? []), app]);
  }

  const skipped = [];
  const hits = new Map();
  responses.forEach((row, i) => {
    const rowNumber = i + 2;
    const skip = (reason) => { bump(`skipped: ${reason}`); skipped.push({ rowNumber, row, reason }); };
    const sameEmail = byEmail.get(emailKey(row[HEADERS.email])) ?? [];
    let app, how;
    if (sameEmail.length) {
      const hackers = sameEmail.filter(a => a.applicant_type === "hacker");
      if (!hackers.length) return skip("email belongs to a mentor or judge application, not a hacker's");
      if (hackers.length > 1) return skip("email matches more than one hacker application");
      [app] = hackers; how = "email";
    } else {
      const key = nameKey(row[HEADERS.first], row[HEADERS.last]);
      const sameName = key ? byName.get(key) ?? [] : [];
      if (!sameName.length) return skip("no application with this email or name");
      if (sameName.length > 1) return skip("email not found and more than one application has this name");
      if (sameName[0].applicant_type !== "hacker") return skip("email not found and the one application with this name isn't a hacker's");
      if (!includeName) return skip("email not found; one application has this name (add --include-name-matches)");
      [app] = sameName; how = "name";
    }
    const t = timestampValue(row[HEADERS.timestamp]);
    hits.set(app.id, [...(hits.get(app.id) ?? []), { app, row, rowNumber, how, t }]);
  });

  const matched = [];
  for (const group of hits.values()) {
    // Latest wins. A timestamp we can't read sorts by sheet order, which is submission order.
    const sorted = [...group].sort((a, b) => (Number.isNaN(a.t) || Number.isNaN(b.t) || a.t === b.t) ? a.rowNumber - b.rowNumber : a.t - b.t);
    const kept = sorted.at(-1);
    const emails = [...new Set(group.map(g => emailKey(g.row[HEADERS.email])))];
    if (group.length > 1) bump("earlier responses replaced by the same person's latest", group.length - 1);
    bump(`people matched by ${kept.how}`);
    matched.push({ app: kept.app, row: kept.row, rowNumber: kept.rowNumber, how: kept.how, superseded: group.length - 1, emails });
  }
  return { matched, skipped };
}

// ---- Planning the writes -------------------------------------------------------

const TEXT_COLUMNS = new Set(["emergency_contact_name", "emergency_contact_relation", "dietary_restrictions"]);
const same = (col, a, b) => TEXT_COLUMNS.has(col) ? oneLine(a, 1000).toLowerCase() === oneLine(b, 1000).toLowerCase() : a === b;
const CONTACT = ["emergency_contact_name", "emergency_contact_phone", "emergency_contact_relation"];

/**
 * What to write for each match, given the application as it is now.
 *
 *   logistics_source 'applicant'   they answered in the portal: nothing is written
 *                                  (a blank there can mean "none").
 *   logistics_source 'dh27_form'   an earlier run filled it: nothing is written.
 *   logistics_source 'dh26_import' blank columns are filled; the source stays.
 *   logistics_source null          blank columns are filled; the source becomes 'dh27_form'.
 *
 * A column that already has a value is never written. Where the form disagrees
 * with it, that's counted as a conflict. The emergency contact is one person:
 * if the portal already names someone else, the form's phone and relationship
 * aren't attached to them.
 *
 * Returns [{ id, how, before, after }]: before and after hold exactly the
 * columns that change.
 */
export function planPatches(matched, bump = () => {}) {
  const patches = [];
  for (const { app: now, row, how } of matched) {
    const { values, unmapped } = logisticsFromResponse(row);
    for (const col of unmapped) bump(`unmapped ${col} (left blank)`);

    let conflicted = false;
    for (const [col, v] of Object.entries(values)) {
      if (now[col] != null && !same(col, now[col], v)) { bump(`conflict ${col} (portal value kept)`); conflicted = true; }
    }
    if (conflicted) bump("applications with at least one conflict");

    if (now.applicant_type !== "hacker") { bump("no change: not a hacker application"); continue; }
    if (now.logistics_source === "applicant") {
      if (values.dietary_restrictions && now.dietary_restrictions == null) bump("note: answered in the portal with no dietary restrictions, form names one");
      bump("no change: answered in the portal");
      continue;
    }
    if (now.logistics_source === SOURCE) { bump("no change: already imported from this form"); continue; }
    if (now.logistics_source != null && now.logistics_source !== "dh26_import") { bump("no change: unknown logistics_source"); continue; }

    const fill = Object.fromEntries(Object.entries(values).filter(([col]) => now[col] == null));
    if (now.emergency_contact_name != null && !same("emergency_contact_name", now.emergency_contact_name, values.emergency_contact_name ?? "")) {
      for (const col of CONTACT) {
        if (col in fill) { delete fill[col]; bump(`left blank: ${col} (portal names a different emergency contact)`); }
      }
    }
    if (!Object.keys(fill).length) { bump("no change: nothing blank to fill"); continue; }

    const after = now.logistics_source == null ? { ...fill, logistics_source: SOURCE } : fill;
    const before = Object.fromEntries(Object.keys(after).map(col => [col, now[col] ?? null]));
    for (const col of Object.keys(fill)) bump(`fill ${col}`);
    bump(now.logistics_source == null ? "applications to fill (blank until now)" : "applications to top up (had DH26 answers)");
    patches.push({ id: now.id, how, before, after });
  }
  bump("applications to change", patches.length);
  bump("fields to fill", patches.reduce((n, p) => n + Object.keys(p.after).filter(c => c !== "logistics_source").length, 0));
  return patches;
}

// ---- Writing --------------------------------------------------------------------

const eq = (col, v) => v == null ? `&${col}=is.null` : `&${col}=eq.${encodeURIComponent(v)}`;

/**
 * The PATCH for one planned change. The filter repeats what the plan saw: every
 * column being written still holds its "before" value (null), and
 * logistics_source is still what it was. A row that changed since it was read
 * matches nothing and isn't touched. select=id keeps the reply to the id.
 */
export function patchPath({ id, before }, sourceNow) {
  const filters = Object.entries(before).map(([col, v]) => eq(col, v));
  if (!("logistics_source" in before)) filters.push(eq("logistics_source", sourceNow));
  return `/rest/v1/applications?id=eq.${id}${filters.join("")}&select=id`;
}

/**
 * Writes each change through call(path, { method, body, prefer }), which returns
 * the parsed reply or throws. A write counts only when exactly one row comes
 * back. Returns { done: [ids], failed: [ids] }; the rest still run after a failure.
 */
export async function applyPatches(patches, sourceOf, call, bump = () => {}) {
  const done = [], failed = [];
  for (const patch of patches) {
    let updated;
    try {
      updated = await call(patchPath(patch, sourceOf(patch.id)), { method: "PATCH", body: patch.after, prefer: "return=representation" });
    } catch {
      updated = null;
    }
    if (Array.isArray(updated) && updated.length === 1) { bump("applications changed"); done.push(patch.id); }
    else { bump("failed: not changed"); failed.push(patch.id); }
  }
  return { done, failed };
}

/** After a write: which ids don't hold their "after" values (rows = what the database has now). */
export function verifyApplied(patches, rows) {
  const byId = new Map(rows.map(r => [r.id, r]));
  return patches.filter(p => {
    const now = byId.get(p.id);
    return !now || Object.entries(p.after).some(([col, v]) => now[col] !== v);
  }).map(p => p.id);
}

/**
 * Undoing one applied change, given the row as it is now: the columns that
 * still hold exactly what the import wrote go back to their "before" value.
 * A column someone changed since (the applicant, an organizer) is left alone
 * and counted. logistics_source goes back only when every other column does.
 * Returns null when nothing is left to undo, else { path, body }; the path
 * re-checks each value being undone.
 */
export function rollbackPatch({ id, before, after }, now, bump = () => {}) {
  const cols = Object.keys(after).filter(c => c !== "logistics_source");
  const undo = cols.filter(c => now[c] === after[c]);
  for (const c of cols) if (now[c] !== after[c]) bump(`kept: ${c} changed since the import`);
  const sourceToo = "logistics_source" in after && undo.length === cols.length && now.logistics_source === after.logistics_source;
  if ("logistics_source" in after && !sourceToo) bump("kept: logistics_source (row changed since the import)");
  const all = [...undo, ...(sourceToo ? ["logistics_source"] : [])];
  if (!all.length) return null;
  return {
    path: `/rest/v1/applications?id=eq.${id}${all.map(c => eq(c, after[c])).join("")}&select=id`,
    body: Object.fromEntries(all.map(c => [c, before[c] ?? null])),
  };
}

export { LOGISTICS_COLUMNS };
