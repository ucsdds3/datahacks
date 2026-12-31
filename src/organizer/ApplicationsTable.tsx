import { useMemo, useRef, useState } from "react";
import { Check, Download, Search, Ticket } from "lucide-react";
import { BATCH_LABEL, RSVP_DEADLINE_DAY, applicationBatch } from "@/staff-portal/config";
import ApplicationDetail, { type ReviewNav } from "./ApplicationDetail";
import { csvFilename, downloadCsv } from "./csv";
import { fetchMlhExport, stageDecision, stageProblems } from "./data";
import { LOGISTICS_CSV, fetchLogistics } from "./logistics";
import { mlhExportRows } from "./mlhExport";
import { isUcsd, type SchoolScope } from "./stats";
import { errorText } from "./errors";
import { useStoredFlag } from "./storedFlag";
import { TRAVEL_CHOICES, dollars, hasTravel, travelAmount } from "./travel";
import { StaffTrackCounter } from "./StaffTrackCounter";
import { TravelCounter } from "./TravelControls";
import ApplicationsWindowNote from "./ApplicationsWindow";
import {
  ATTENDANCE_LABEL, DECISION_LABEL, TAB_LABEL, TYPE_LABEL, acceptedNotReleased, attendanceOf, attendanceTally, canGetPass, fullName, isDraft, isStaged, isWithdrawn,
  mlhAgreed, passOnHold, placeOf, tabOf, type AttendanceState, type Decision, type Kind, type Row, type Tab,
} from "./types";

/** The table's tabs: the four decision tabs, plus drafts (started, never submitted) and withdrawn applications on their own. */
type View = Tab | "draft" | "withdrawn";
const TABS: Tab[] = ["applied", "accepted", "waitlisted", "rejected"];
const viewOf = (r: Row): View => (isDraft(r) ? "draft" : isWithdrawn(r) ? "withdrawn" : placeOf(r));
const VIEW_LABEL: Record<View, string> = { ...TAB_LABEL, draft: "Drafts", withdrawn: "Withdrawn" };
/** Neither can be decided, so neither is ever selectable (select all included). */
const canSelect = (r: Row) => !isDraft(r) && !isWithdrawn(r);
const SCHOOL_SCOPES: [SchoolScope, string][] = [["all", "All"], ["ucsd", "UCSD"], ["other", "Non-UCSD"]];

const DECISION_PAST: Record<Decision, string> = { accepted: "accepted", waitlisted: "waitlisted", rejected: "rejected" };

type Column = { header: string; value: (row: Row) => string };

const shortDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "");

const COMMON_START: Column[] = [
  { header: "Name", value: fullName },
  { header: "Email", value: r => r.email ?? "" },
  { header: "Phone", value: r => r.phone ?? "" },
];
const COMMON_END: Column[] = [
  { header: "Batch", value: r => (isDraft(r) ? "Draft" : BATCH_LABEL[applicationBatch(r.submitted_at)]) },
  { header: "Submitted", value: r => shortDate(r.submitted_at) },
  // Signed liability waiver (from the check-in roster, so accepted people only).
  { header: "Waiver", value: r => (r.waiverSignedAt ? "Signed" : "") },
  { header: "Checked in", value: r => (r.checkedIn ? "Yes" : "") },
];
const COLUMNS: Record<Kind, Column[]> = {
  hacker: [
    ...COMMON_START,
    { header: "School", value: r => r.school ?? "" },
    { header: "Level", value: r => r.level_of_study ?? "" },
    ...COMMON_END,
  ],
  staff: [
    ...COMMON_START,
    { header: "Type", value: r => TYPE_LABEL[r.applicant_type] },
    { header: "Organization", value: r => r.organization ?? "" },
    ...COMMON_END,
  ],
};

/** Extra columns only in the CSV, so an export has what a spreadsheet needs. */
const CSV_EXTRA: Column[] = [
  { header: "Status", value: r => (isDraft(r) ? "draft (not submitted)" : r.status ?? "") },
  { header: "Staged decision", value: r => (isStaged(r) ? r.decision! : "") },
  { header: "Check-in code", value: r => r.code ?? "" },
];
/**
 * Per-table CSV extras: hackers' "Help us plan" answers (blank for people who applied before it was asked),
 * and the mentor/judge form's "How did you hear about DataHacks?".
 */
const CSV_KIND: Record<Kind, Column[]> = {
  hacker: [
    { header: "Suggested food", value: r => r.suggested_food ?? "" },
    { header: "Suggested activity", value: r => r.suggested_activity ?? "" },
  ],
  staff: [{ header: "Heard about us", value: r => r.heard_about?.join(", ") ?? "" }],
};

/**
 * While MLH is on (docs/mlh.md), hackers get an "MLH consent" column and
 * filter, the agreements in the CSV, and an MLH export.
 */
const MLH_COLUMN: Column = { header: "MLH consent", value: r => (mlhAgreed(r) ? "Agreed" : "Not yet") };
const MLH_CSV: Column[] = [
  { header: "MLH Code of Conduct (agreed at)", value: r => r.mlh?.codeOfConductAt ?? "" },
  { header: "MLH data sharing (agreed at)", value: r => r.mlh?.dataSharingAt ?? "" },
  { header: "MLH emails opt-in", value: r => (r.mlh?.emailsOptIn ? "Yes" : "No") },
];
type MlhFilter = "all" | "agreed" | "not-yet";

/**
 * Answers to "Are you coming?" from the portal (AttendanceCard), on both
 * tables: a column, a filter and counts on the Accepted tab, and the answer
 * with its time in the CSV. Only shown once the answers have loaded.
 */
const ATTENDANCE_COLUMN: Column = { header: "Coming?", value: r => { const a = attendanceOf(r); return a ? ATTENDANCE_LABEL[a] : ""; } };
const ATTENDANCE_CSV: Column[] = [{ header: "Coming? (answered at)", value: r => r.attendance?.at ?? "" }];
type AttendanceFilter = "all" | AttendanceState;
const ATTENDANCE_FILTERS: AttendanceFilter[] = ["all", "confirmed", "declined", "none"];

const TRAVEL_CSV: Column[] = [{ header: "Travel reimbursement (max $)", value: r => String(travelAmount(r)) }];
/** The travel filter: an amount in dollars as text ("0" is none), or "other" for a custom amount. */
type TravelFilter = "all" | "other" | `${number}`;
const TRAVEL_FILTERS: TravelFilter[] = [...TRAVEL_CHOICES.filter(a => a > 0).map(a => `${a}` as const), "other", "0"];
const travelBucket = (r: Row): TravelFilter => {
  const amount = travelAmount(r);
  return TRAVEL_CHOICES.includes(amount) ? `${amount}` : "other";
};

/**
 * Released or not (isStaged, as in the tab's "N not released" count and the
 * row's badge). Only the decision tabs can hold a staged decision.
 */
type ReleasedFilter = "all" | "released" | "not-released";
const RELEASE_TABS: readonly View[] = ["accepted", "waitlisted", "rejected"];

const TABLE_SLUG: Record<Kind, string> = { hacker: "hackers", staff: "mentors-judges" };

export default function ApplicationsTable({ kind, rows, onChanged, onSendPasses, mlhOn = false, eventId }: {
  kind: Kind;
  rows: Row[];
  onChanged: () => void;
  /** Opens the Passes page with these application ids selected. */
  onSendPasses?: (ids: string[]) => void;
  /** MLH is on (useMlhOn): the hackers table shows MLH consent and offers the MLH export, for this event. */
  mlhOn?: boolean;
  eventId?: string;
}) {
  const [tab, setTab] = useState<View>("applied");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mlh = mlhOn && kind === "hacker";
  const [mlhFilter, setMlhFilter] = useState<MlhFilter>("all");
  const attendanceOn = rows.some(r => r.attendance !== undefined);
  const [attendanceFilter, setAttendanceFilter] = useState<AttendanceFilter>("all");
  // The filter is on the Accepted tab only: nobody else can answer.
  const attendanceFiltered = attendanceOn && tab === "accepted" && attendanceFilter !== "all";
  // Hackers only: everyone, or those whose travel reimbursement is at one amount ("other": a custom one). Any tab.
  const travelOn = kind === "hacker" && hasTravel(rows);
  const [travelFilter, setTravelFilter] = useState<TravelFilter>("all");
  const travelFiltered = travelOn && travelFilter !== "all";
  // Both tables, on the decision tabs.
  const releasedOn = RELEASE_TABS.includes(tab);
  const [releasedFilter, setReleasedFilter] = useState<ReleasedFilter>("all");
  const releasedFiltered = releasedOn && releasedFilter !== "all";
  // Hackers only: show everyone, UCSD students, or students from other schools. The tab counts follow it.
  const schoolOn = kind === "hacker";
  const [school, setSchool] = useState<SchoolScope>("all");
  const scoped = useMemo(
    () => (!schoolOn || school === "all" ? rows : rows.filter(r => isUcsd(r.school) === (school === "ucsd"))),
    [rows, school, schoolOn],
  );

  const columns = useMemo(() => {
    const cols = [...COLUMNS[kind]];
    if (attendanceOn) cols.splice(cols.findIndex(c => c.header === "Waiver"), 0, ATTENDANCE_COLUMN);
    if (mlh) cols.splice(cols.findIndex(c => c.header === "Batch"), 0, MLH_COLUMN);
    return cols;
  }, [kind, mlh, attendanceOn]);
  const [counts, unreleased] = useMemo(() => {
    const c: Record<View, number> = { applied: 0, accepted: 0, waitlisted: 0, rejected: 0, draft: 0, withdrawn: 0 };
    const u: Record<View, number> = { applied: 0, accepted: 0, waitlisted: 0, rejected: 0, draft: 0, withdrawn: 0 };
    scoped.forEach(r => {
      c[viewOf(r)]++;
      if (isStaged(r)) u[viewOf(r)]++;
    });
    return [c, u];
  }, [scoped]);
  const views: View[] = [
    ...TABS,
    ...(counts.draft > 0 || tab === "draft" ? ["draft" as const] : []),
    ...(counts.withdrawn > 0 || tab === "withdrawn" ? ["withdrawn" as const] : []),
  ];
  // Follows the school toggle, like the tab counts.
  const coming = useMemo(() => attendanceTally(scoped), [scoped]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scoped.filter(r => viewOf(r) === tab
      && (!mlh || mlhFilter === "all" || (mlhFilter === "agreed") === mlhAgreed(r))
      && (!attendanceFiltered || attendanceOf(r) === attendanceFilter)
      && (!travelFiltered || travelBucket(r) === travelFilter)
      && (!releasedFiltered || isStaged(r) === (releasedFilter === "not-released"))
      && (!q || [fullName(r), r.email, r.phone, r.school, r.organization].some(v => v?.toLowerCase().includes(q))));
  }, [scoped, tab, query, mlh, mlhFilter, attendanceFiltered, attendanceFilter, travelFiltered, travelFilter, releasedFiltered, releasedFilter]);
  // How many in this tab are at each amount, for the filter's labels.
  const travelTally = useMemo(() => {
    const tally = new Map<TravelFilter, number>();
    if (travelOn) for (const r of scoped) if (viewOf(r) === tab) tally.set(travelBucket(r), (tally.get(travelBucket(r)) ?? 0) + 1);
    return tally;
  }, [travelOn, scoped, tab]);
  const selectable = useMemo(() => visible.filter(canSelect), [visible]);

  const allSelected = selectable.length > 0 && selectable.every(r => selected.has(r.id));
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(selectable.map(r => r.id)));
  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const switchTab = (t: View) => { setTab(t); setSelected(new Set()); };

  const stageSelected = async (decision: Decision | null) => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await stageDecision(selectable.filter(r => selected.has(r.id)), decision);
      const names = new Map(rows.map(r => [r.id, fullName(r)]));
      setError(stageProblems(outcome, id => names.get(id) ?? "Someone"));
      setSelected(new Set());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  /** The list as shown. Hackers' also has their event details (shirt, food, emergency contact, overnight, team), loaded for the export. */
  const exportCsv = async () => {
    const cols = [...columns, ...CSV_EXTRA, ...CSV_KIND[kind], ...(mlh ? MLH_CSV : []), ...(attendanceOn ? ATTENDANCE_CSV : []), ...(travelOn ? TRAVEL_CSV : [])];
    let rows = visible.map(r => cols.map(c => c.value(r)));
    let headers = cols.map(c => c.header);
    if (kind === "hacker" && eventId) {
      setBusy(true);
      setError(null);
      try {
        const details = await fetchLogistics(eventId);
        headers = [...headers, ...LOGISTICS_CSV.map(c => c.header)];
        rows = visible.map((r, i) => [...rows[i], ...LOGISTICS_CSV.map(c => c.value(details.get(r.id)))]);
      } catch (e) {
        setError(`Couldn't load the event details for the CSV, so nothing was downloaded: ${errorText(e)}`);
        return;
      } finally {
        setBusy(false);
      }
    }
    downloadCsv(csvFilename(TABLE_SLUG[kind], tab), [headers, ...rows]);
  };

  /** MLH's registration (and check-in) data for the people in this list who agreed to share it. */
  const exportMlh = async () => {
    if (!eventId) return;
    setBusy(true);
    setError(null);
    try {
      const csv = mlhExportRows(await fetchMlhExport(eventId), visible);
      if (csv.length === 1) setError("Nobody in this list has agreed to share their data with MLH, so there's nothing to export.");
      else downloadCsv(csvFilename("mlh-hackers", tab), csv);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const open = rows.find(r => r.id === openId);

  // Reviewing: the drawer moves through the list shown. Once a row is decided it leaves this tab, so "next" is
  // whoever took its place.
  const [stay, toggleStay] = useStoredFlag("og-review-stay");
  const [undo, setUndo] = useState<{ id: string; name: string; was: Decision | null; now: Decision | null } | null>(null);
  const at = openId ? visible.findIndex(r => r.id === openId) : -1;
  const lastAt = useRef(0);
  if (at >= 0) lastAt.current = at;
  const prevRow = at >= 0 ? visible[at - 1] : visible[lastAt.current - 1];
  const nextRow = at >= 0 ? visible[at + 1] : visible[lastAt.current];
  const undoLast = async () => {
    if (!undo || busy) return;
    const target = rows.find(r => r.id === undo.id);
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      // Without a version: this takes back our own decision, made a moment ago, before the list has reloaded.
      const outcome = await stageDecision([{ id: target.id }], undo.was);
      setError(stageProblems(outcome, () => undo.name));
      setUndo(null);
      setOpenId(target.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const nav: ReviewNav = {
    position: at >= 0 ? at + 1 : null,
    total: visible.length,
    prev: prevRow ? () => setOpenId(prevRow.id) : null,
    next: nextRow ? () => setOpenId(nextRow.id) : null,
    autoAdvance: !stay,
    toggleAutoAdvance: toggleStay,
    onDecided: (row, was, now) => {
      setUndo(was === now ? null : { id: row.id, name: fullName(row), was, now });
      // Only when the decision takes the row out of this tab; otherwise there's nothing to move on from.
      const leaves = (now ?? tabOf(row.status)) !== tab;
      const following = visible[at + 1] ?? visible[at - 1];
      if (!stay && leaves && following) setOpenId(following.id);
    },
    undo: undo && {
      text: `${undo.name}: ${undo.now ? DECISION_PAST[undo.now] : "decision cleared"}.`,
      run: () => void undoLast(),
    },
  };
  const selectedRows = selectable.filter(r => selected.has(r.id));
  const selectedCount = selectedRows.length;
  // Also shown for people not released yet (the Passes page releases first) or about to be un-accepted (it says why not).
  const canSendPasses = !!onSendPasses && selectedRows.some(r => canGetPass(r) || passOnHold(r) || acceptedNotReleased(r));

  return (
    <section className="sp-card og-table-card">
      {/* Every accepted hacker, whatever the tab, search or school filter below shows. */}
      {kind === "hacker" && <ApplicationsWindowNote />}
      {kind === "hacker" && hasTravel(rows) && <TravelCounter rows={rows} />}
      {kind === "staff" && <StaffTrackCounter rows={rows} />}
      <div className="sp-card-header">
        <div className="sp-tabs" role="tablist">
          {views.map(t => (
            <button key={t} role="tab" aria-selected={t === tab} className={t === tab ? "active" : ""} onClick={() => switchTab(t)}>
              {VIEW_LABEL[t]} <span className="og-count">{counts[t]}</span>
              {unreleased[t] > 0 && <span className="og-count-unreleased"> ({unreleased[t]} not released)</span>}
            </button>
          ))}
        </div>
        <div className="og-toolbar">
          <label className="og-search">
            <Search size={15} aria-hidden />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search name, email, school…" aria-label="Search" />
          </label>
          {schoolOn && (
            <div className="og-school-filter" role="group" aria-label="Which hackers to show">
              {SCHOOL_SCOPES.map(([value, label]) => (
                <button key={value} type="button" className={`sp-button${school === value ? " primary" : ""}`} aria-pressed={school === value}
                  onClick={() => { setSchool(value); setSelected(new Set()); }}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {releasedOn && (
            <label className="og-mlh-filter">
              <span>Released</span>
              <select value={releasedFilter} onChange={e => { setReleasedFilter(e.target.value as ReleasedFilter); setSelected(new Set()); }}>
                <option value="all">All</option>
                <option value="released">Released</option>
                <option value="not-released">Not released</option>
              </select>
            </label>
          )}
          {attendanceOn && tab === "accepted" && (
            <label className="og-attendance-filter">
              <span>Coming?</span>
              <select value={attendanceFilter} onChange={e => setAttendanceFilter(e.target.value as AttendanceFilter)}>
                {ATTENDANCE_FILTERS.map(f => <option key={f} value={f}>{f === "all" ? "All" : ATTENDANCE_LABEL[f]}</option>)}
              </select>
            </label>
          )}
          {travelOn && (
            <label className="og-mlh-filter">
              <span>Travel</span>
              <select aria-label="Travel reimbursement" value={travelFilter} onChange={e => { setTravelFilter(e.target.value as TravelFilter); setSelected(new Set()); }}>
                <option value="all">All</option>
                {TRAVEL_FILTERS.map(f => (
                  <option key={f} value={f}>{f === "0" ? "None" : f === "other" ? "Other amount" : dollars(Number(f))} ({travelTally.get(f) ?? 0})</option>
                ))}
              </select>
            </label>
          )}
          {mlh && (
            <label className="og-mlh-filter">
              <span>MLH consent</span>
              <select value={mlhFilter} onChange={e => setMlhFilter(e.target.value as MlhFilter)}>
                <option value="all">All</option>
                <option value="agreed">Agreed</option>
                <option value="not-yet">Not yet</option>
              </select>
            </label>
          )}
          <button className="sp-button" onClick={exportCsv} disabled={busy || visible.length === 0}>
            <Download size={15} aria-hidden /> CSV
          </button>
          {mlh && (
            <button className="sp-button" onClick={exportMlh} disabled={busy || visible.length === 0 || !eventId}>
              <Download size={15} aria-hidden /> MLH export
            </button>
          )}
        </div>
      </div>

      {selectedCount > 0 && (
        <div className="og-bulk">
          <span>{selectedCount} selected</span>
          {(["accepted", "waitlisted", "rejected"] as const).map(d => (
            <button key={d} className={`sp-button og-decide-${d}`} disabled={busy} onClick={() => stageSelected(d)}>{DECISION_LABEL[d]}</button>
          ))}
          <button className="sp-button" disabled={busy} onClick={() => stageSelected(null)}>Clear decision</button>
          {canSendPasses && (
            <button className="sp-button" disabled={busy} onClick={() => onSendPasses!(selectedRows.map(r => r.id))}>
              <Ticket size={15} aria-hidden /> Send pass
            </button>
          )}
        </div>
      )}
      {error && <p className="sp-error" role="alert">{error}</p>}
      {attendanceOn && tab === "accepted" && (
        <p className="og-hint og-attendance-counts">
          Coming? Of {coming.accepted} released as accepted: <strong>{coming.confirmed}</strong> confirmed,{" "}
          <strong>{coming.declined}</strong> declined, <strong>{coming.none}</strong> no answer yet.{kind === "hacker" && <> Deadline: {RSVP_DEADLINE_DAY}.</>}
        </p>
      )}
      {tab === "draft" && visible.length > 0 && (
        <p className="og-hint">Started but never submitted. Drafts can't be decided, released or emailed; they move to Applied once submitted.</p>
      )}
      {tab === "withdrawn" && visible.length > 0 && (
        <p className="og-hint">Withdrawn by an organizer. They aren't decided, released, emailed or sent a pass, and they don't count as applied or accepted. Open one to restore it.</p>
      )}

      {visible.length === 0 ? (
        <p className="og-empty">{query || (mlh && mlhFilter !== "all") || attendanceFiltered || travelFiltered || releasedFiltered || school !== "all" ? "Nobody matches that search." : tab === "draft" ? "No drafts." : `No ${VIEW_LABEL[tab].toLowerCase()} applications yet.`}</p>
      ) : (
        <div className="sp-table-wrap">
          <table className="sp-table og-table">
            <thead>
              <tr>
                <th>{selectable.length > 0 && <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all" />}</th>
                <th>{columns[0].header}</th>
                {/* Right after the name, so it's visible without scrolling sideways. */}
                <th className="og-release-col">Release</th>
                {columns.slice(1).map(c => <th key={c.header}>{c.header}</th>)}
              </tr>
            </thead>
            <tbody>
              {visible.map(r => (
                <tr key={r.id} className={r.id === openId ? "open" : undefined} onClick={() => setOpenId(r.id)}>
                  <td onClick={e => e.stopPropagation()}>
                    {canSelect(r) && <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${fullName(r)}`} />}
                  </td>
                  <td>{columns[0].value(r)}</td>
                  <td className="og-release-col">
                    {isDraft(r) && <span className="og-badge draft">Draft</span>}
                    {isWithdrawn(r) && <span className="og-badge withdrawn">Withdrawn</span>}
                    {isStaged(r) && <span className={`og-badge ${r.decision}`}>Not released</span>}
                    {isStaged(r) && tabOf(r.status) !== "applied" && <span className="og-was">was {TAB_LABEL[tabOf(r.status)].toLowerCase()}</span>}
                  </td>
                  {columns.slice(1).map(c => (
                    <td key={c.header}>
                      {c.header === "Checked in" ? (r.checkedIn ? <Check size={15} className="og-check" aria-label="Checked in" /> : "")
                        : c.header === "Waiver" ? (r.waiverSignedAt ? <Check size={15} className="og-check" aria-label="Waiver signed" /> : "")
                        : c.value(r)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <ApplicationDetail row={open} onClose={() => setOpenId(null)} onChanged={onChanged} nav={nav}
          summary={kind === "staff" ? <StaffTrackCounter rows={rows} /> : kind === "hacker" && hasTravel(rows) ? <TravelCounter rows={rows} /> : undefined} />
      )}
    </section>
  );
}
