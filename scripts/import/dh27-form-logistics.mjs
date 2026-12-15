// Fills DH27 hackers' event details (emergency contact, dietary restrictions,
// shirt size, overnight stay, team matching) from the "DataHacks 2027: Event
// Details" Google Form, which went to people who applied before the portal
// asked these itself.
//
//   node scripts/import/dh27-form-logistics.mjs responses.csv --snapshot before.json
//       dry run: counts only, nothing written to the database; before.json gets
//       the plan (each application's id and the columns that would change)
//   ... --include-name-matches     also use first+last name matches (see below)
//   ... --review                   also print the name matches and skipped rows
//                                  WITH names and emails, for a person to check
//   ... --apply                    write (needs --snapshot; won't overwrite the
//                                  snapshot of an earlier apply)
//   node scripts/import/dh27-form-logistics.mjs --rollback before.json [--apply]
//       undo an apply from its snapshot (dry run without --apply)
//   --env path/.env.local          where the keys are (default: the repo's .env.local)
//
// responses.csv is the responses sheet's own CSV export (File > Download, or
// /export?format=csv). Not the gviz view: it drops formatted phone numbers.
// It and the snapshot hold personal data: keep them out of the repo.
//
// Matching (dh27-form-logistics-plan.mjs): by email within the event named
// "DataHacks 2027", hackers only; a response whose email isn't there matches by
// first + last name only when exactly one application has that name, and only
// with --include-name-matches. The latest response per person wins.
//
// Writing: only blank columns are filled. A row that answered in the portal
// (logistics_source 'applicant') is left alone; a DH26-imported row keeps its
// values and its source and only gets its blanks filled; an untouched row gets
// logistics_source 'dh27_form' (needs migration *_logistics_source_dh27_form.sql
// in the database first: until then those writes are refused and listed as not
// changed, and nothing is half-written). Each write re-checks those conditions
// and must update exactly one row, then everything is read back and compared.
// Without --review it prints counts and application ids only.
// Reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env.local (never prints them).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { parseCsv } from "./dh26-logistics-plan.mjs";
import {
  HEADERS, LOGISTICS_COLUMNS, SOURCE, applyPatches, counter, matchResponses, planPatches, rollbackPatch, verifyApplied,
} from "./dh27-form-logistics-plan.mjs";

const EVENT_NAME = "DataHacks 2027";
const KIND = "dh27-form-logistics-snapshot";

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const withValue = new Set(["--snapshot", "--rollback", "--env"]);
const csvPath = args.find((a, i) => !a.startsWith("--") && !withValue.has(args[i - 1]));
const apply = args.includes("--apply");
const includeName = args.includes("--include-name-matches");
const review = args.includes("--review");
const snapshotPath = option("--snapshot");
const rollbackPath = option("--rollback");
if ((!csvPath && !rollbackPath) || (csvPath && rollbackPath) || (apply && csvPath && !snapshotPath)) {
  console.error("Usage: node scripts/import/dh27-form-logistics.mjs responses.csv --snapshot before.json [--include-name-matches] [--review] [--apply]\n"
    + "       node scripts/import/dh27-form-logistics.mjs --rollback before.json [--apply]");
  process.exit(1);
}

const envPath = option("--env") ?? new URL("../../.env.local", import.meta.url);
const env = Object.fromEntries(
  readFileSync(envPath, "utf8")
    .split("\n")
    .map(line => line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/))
    .filter(Boolean)
    .map(([, k, v]) => [k, v.trim().replace(/^["']|["']$/g, "")]),
);
const URL_ = (env.SUPABASE_URL ?? "").replace(/\/$/, "");
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_.startsWith("https://") || !KEY) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env.local");

const call = async (path, { method = "GET", body, prefer } = {}) => {
  const res = await fetch(`${URL_}${path}`, {
    method,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", ...(prefer ? { Prefer: prefer } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  // Status only: an error body can echo the values sent.
  if (!res.ok) throw new Error(`${method} ${path.split("?")[0]}: HTTP ${res.status}`);
  return text ? JSON.parse(text) : null;
};

const SELECT = `id,applicant_type,logistics_source,${LOGISTICS_COLUMNS.join(",")}`;
const fetchByIds = async (ids) => {
  const rows = [];
  for (let i = 0; i < ids.length; i += 100) {
    rows.push(...await call(`/rest/v1/applications?id=in.(${ids.slice(i, i + 100).join(",")})&select=${SELECT}`));
  }
  return rows;
};
const saveSnapshot = (path, data) => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
const printCounts = (count) => { for (const [k, v] of Object.entries(count).sort()) console.log(`  ${k}: ${v}`); };

// ---- Rollback -----------------------------------------------------------------

if (rollbackPath) {
  const snap = JSON.parse(readFileSync(rollbackPath, "utf8"));
  if (snap.kind !== KIND || snap.mode !== "apply") throw new Error("That file isn't the snapshot of an applied import (mode must be \"apply\").");
  const applied = new Set(snap.applied ?? []);
  const entries = snap.applications.filter(a => applied.has(a.id));
  const { count, bump } = counter();
  bump("applications the import changed", entries.length);
  const now = new Map((await fetchByIds(entries.map(e => e.id))).map(r => [r.id, r]));
  const failed = [];
  for (const entry of entries) {
    const row = now.get(entry.id);
    if (!row) { bump("skipped: application not found"); continue; }
    const undo = rollbackPatch(entry, row, bump);
    if (!undo) { bump("nothing left to undo"); continue; }
    bump("applications to restore");
    bump("fields to blank again", Object.keys(undo.body).filter(c => c !== "logistics_source").length);
    if (!apply) continue;
    let updated;
    try { updated = await call(undo.path, { method: "PATCH", body: undo.body, prefer: "return=representation" }); } catch { updated = null; }
    if (Array.isArray(updated) && updated.length === 1) bump("applications restored");
    else { bump("failed: not restored"); failed.push(entry.id); }
  }
  console.log(apply ? "ROLLED BACK" : "ROLLBACK DRY RUN (nothing written; add --apply to write)");
  printCounts(count);
  if (failed.length) {
    console.log("Not restored (application ids):");
    for (const id of failed) console.log(`  ${id}`);
    process.exitCode = 1;
  }
  process.exit();
}

// ---- Import -------------------------------------------------------------------

const { count, bump } = counter();
const responses = parseCsv(readFileSync(csvPath, "utf8"));
const missing = Object.values(HEADERS).filter(h => !(h in (responses[0] ?? {})));
if (missing.length) throw new Error(`The CSV is missing columns: ${missing.join("; ")}`);
bump("rows in the CSV", responses.length);
bump("rows with an emergency phone", responses.filter(r => r[HEADERS.ecPhone].trim()).length);

// .env.local's EVENT_ID can point at another year's event: find this one by name.
const events = await call(`/rest/v1/events?name=eq.${encodeURIComponent(EVENT_NAME)}&select=id`);
if (events.length !== 1) throw new Error(`Expected one event named "${EVENT_NAME}", found ${events.length}.`);
const eventId = events[0].id;

const applications = [];
for (let from = 0; ; from += 1000) {
  const page = await call(`/rest/v1/applications?event_id=eq.${eventId}&select=${SELECT},email,first_name,last_name,status,created_at&order=id&limit=1000&offset=${from}`);
  applications.push(...page);
  if (page.length < 1000) break;
}
bump("applications in the event", applications.length);

const { matched, skipped } = matchResponses(responses, applications, { includeName }, bump);
const patches = planPatches(matched, bump);
const sourceById = new Map(applications.map(a => [a.id, a.logistics_source]));

if (apply) {
  if (existsSync(snapshotPath) && JSON.parse(readFileSync(snapshotPath, "utf8")).mode === "apply") {
    throw new Error("--snapshot names the snapshot of an earlier apply. Keep it (it's that run's rollback) and give a new path.");
  }
}

const snapshot = {
  kind: KIND, mode: apply ? "apply" : "dry-run", created_at: new Date().toISOString(), event_id: eventId,
  csv: basename(csvPath), include_name_matches: includeName,
  note: "before = each column's value when read; after = what the import writes. Only these columns change.",
  applications: patches,
};
if (snapshotPath) saveSnapshot(snapshotPath, snapshot);

let failed = [], unverified = [];
if (apply) {
  const result = await applyPatches(patches, id => sourceById.get(id) ?? null, call, bump);
  failed = result.failed;
  snapshot.applied = result.done;
  snapshot.failed = result.failed;
  saveSnapshot(snapshotPath, snapshot);
  const donePatches = patches.filter(p => result.done.includes(p.id));
  unverified = verifyApplied(donePatches, await fetchByIds(result.done));
  bump("read back and matched", donePatches.length - unverified.length);
  if (unverified.length) bump("failed: read back differently", unverified.length);
}

console.log(apply ? "APPLIED" : "DRY RUN (nothing written to the database; add --apply to write)");
console.log(`Name matches: ${includeName ? "used" : "not used (add --include-name-matches)"}`);
if (snapshotPath) console.log(`Snapshot: ${snapshotPath}`);
printCounts(count);

const byStatus = {};
for (const p of patches) { const s = applications.find(a => a.id === p.id)?.status ?? "?"; byStatus[s] = (byStatus[s] ?? 0) + 1; }
console.log(`Applications to change, by status: ${JSON.stringify(byStatus)}`);

if (review) {
  console.log("\nREVIEW (personal data below: don't paste this anywhere public)");
  console.log("Matched by name (response email as typed -> application email, name):");
  for (const m of matched.filter(m => m.how === "name")) {
    console.log(`  row ${m.rowNumber}: ${JSON.stringify(m.row[HEADERS.email])} -> ${m.app.email} | form: ${m.row[HEADERS.first]} ${m.row[HEADERS.last]} | portal: ${m.app.first_name} ${m.app.last_name} | ${m.app.status}, source ${m.app.logistics_source ?? "none"}`);
  }
  console.log("People who answered more than once (latest kept):");
  for (const m of matched.filter(m => m.superseded)) {
    console.log(`  kept row ${m.rowNumber} (${m.how}), ${m.superseded} earlier; emails used: ${m.emails.map(e => JSON.stringify(e)).join(", ")} -> ${m.app.email}`);
  }
  console.log("Skipped rows:");
  for (const s of skipped) {
    console.log(`  row ${s.rowNumber}: ${JSON.stringify(s.row[HEADERS.email])} | ${s.row[HEADERS.first]} ${s.row[HEADERS.last]} | ${s.reason}`);
  }
}

for (const [label, ids] of [["Not changed (application ids; re-run to retry, filled rows are skipped)", failed], ["Read back differently (application ids)", unverified]]) {
  if (!ids.length) continue;
  console.log(`${label}:`);
  for (const id of ids) console.log(`  ${id}`);
  process.exitCode = 1;
}
if (failed.length) console.log(`If every new row failed: the database may not allow logistics_source '${SOURCE}' yet (run the migration first).`);
