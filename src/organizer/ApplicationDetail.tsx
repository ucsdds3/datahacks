import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Maximize2, Minimize2, X } from "lucide-react";
import { safeHref, safeMailto } from "@/lib/applicantInput";
import { BATCH_LABEL, applicationBatch } from "@/staff-portal/config";
import { OVERNIGHT_STAY, TEAM_MATCHING, UCSD_AFFILIATION } from "@/staff-portal/formOptions";
import ApplicationTools from "./ApplicationTools";
import { stageDecision, stageProblems, useApplication, useEventId } from "./data";
import { errorText } from "./errors";
import { RsvpDeadline } from "./RsvpDeadlineControl";
import { TravelAmount } from "./TravelControls";
import { useStoredFlag } from "./storedFlag";
import { ATTENDANCE_LABEL, DECISION_LABEL, TAB_LABEL, TYPE_LABEL, attendanceOf, fullName, isDraft, isStaged, isWithdrawn, placeOf, showsRsvpDeadline, tabOf, type Decision, type Row } from "./types";

const formatDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");

/** The form's wording for a saved code (OVERNIGHT_STAY, TEAM_MATCHING, UCSD_AFFILIATION); unknown codes as saved. */
const labelOf = (options: Record<string, string>, code: string | null) =>
  code ? Object.keys(options).find(label => options[label] === code) ?? code : null;

/** Shown for an optional question they skipped, so it doesn't look like the drawer left it out. */
const BLANK = "(left blank)";

/** `long` answers (essays) are set as reading text; a `wide` field takes the whole row of the two-column glance. */
function Field({ label, value, long = false, wide = false }: { label: string; value: React.ReactNode; long?: boolean; wide?: boolean }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className={long ? "og-field og-field-long" : wide ? "og-field og-field-wide" : "og-field"}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/** An applicant's link. Only http(s) becomes clickable; anything else (javascript:, data:) is shown as text. */
function Link({ href }: { href: string | null }) {
  if (!href) return null;
  const safe = safeHref(href);
  return safe ? <a href={safe} target="_blank" rel="noopener noreferrer">{href} <ExternalLink size={12} aria-hidden /></a> : <>{href}</>;
}

function Email({ email }: { email: string | null }) {
  if (!email) return null;
  const mailto = safeMailto(email);
  return mailto ? <a href={mailto}>{email}</a> : <>{email}</>;
}

/** The details a reviewer rarely needs (contact, event details, demographics), folded away under a heading (`open`: shown to start with). */
function Group({ title, open = false, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="og-group" open={open}>
      <summary>{title}</summary>
      <dl className="og-fields">{children}</dl>
    </details>
  );
}

/** What the table tells the drawer so a reviewer can go through the list without closing it. */
export type ReviewNav = {
  /** This row's place in the list shown (from 1), or null once it has left the list (it was just decided). */
  position: number | null;
  total: number;
  /** Open the one before or after; null at either end. */
  prev: (() => void) | null;
  next: (() => void) | null;
  /** After a decision, open the next application by itself. */
  autoAdvance: boolean;
  toggleAutoAdvance: () => void;
  /** A decision was staged for this row: `was` is what it had before. */
  onDecided: (row: Row, was: Decision | null, now: Decision | null) => void;
  /** The last decision made here, to take back. */
  undo: { text: string; run: () => void } | null;
};

const DECISION_KEYS: Record<string, Decision> = { a: "accepted", w: "waitlisted", r: "rejected" };
const DECISION_KEY: Record<Decision, string> = { accepted: "A", waitlisted: "W", rejected: "R" };

/**
 * Everything one person submitted, laid out for reviewing: who they are and
 * their links on one side, their written answers on the other, and the
 * decision buttons pinned to the bottom. The table only has the list columns,
 * so the whole application (essays and all) is loaded here when the drawer
 * opens. The decision and status come from the table's row, which refreshes
 * as soon as one is staged.
 *
 * Keys (not while typing in a field): A accept, W waitlist, R reject, C clear,
 * J or → next, K or ← previous, Z undo, Esc close.
 */
export default function ApplicationDetail({ row, onClose, onChanged, nav, summary }: {
  row: Row; onClose: () => void; onChanged: () => void; nav?: ReviewNav;
  /** Shown under the name while reviewing (the table's travel reimbursement counter), since the drawer covers the table. */
  summary?: React.ReactNode;
}) {
  const event = useEventId();
  const full = useApplication(event.data, row.id);
  const app = full.data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Opens wide unless it was shrunk last time.
  const [narrow, toggleNarrow] = useStoredFlag("og-drawer-narrow");
  const expanded = !narrow;
  // Which application the edit form is open for, so opening another row never edits it by mistake.
  const [editingId, setEditingId] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  // A new application starts at the top, with the last one's message gone.
  useEffect(() => {
    setError(null);
    [body.current, ...(body.current?.querySelectorAll(".og-review-side, .og-review-main") ?? [])].forEach(el => el?.scrollTo?.({ top: 0 }));
  }, [row.id]);

  const draft = isDraft(row);
  const withdrawn = isWithdrawn(row);
  const editing = editingId === row.id;
  const canDecide = !draft && !withdrawn;

  const stage = async (decision: Decision | null) => {
    if (busy || !canDecide || (decision === null && row.decision === null)) return;
    const was = row.decision;
    setBusy(true);
    setError(null);
    try {
      // With the version this page loaded: if someone else decided since, theirs stands and we say so.
      const outcome = await stageDecision([row], decision);
      const problem = stageProblems(outcome, () => fullName(row));
      setError(problem);
      if (!problem) nav?.onDecided(row, was, decision);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  // "Are you coming?" from the portal, with when they answered.
  const coming = attendanceOf(row);

  // The latest of everything the key handler uses, so it's attached once.
  const keys = useRef({ stage, nav, onClose, editing });
  keys.current = { stage, nav, onClose, editing };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("input:not([type='checkbox']), textarea, select, [contenteditable='true']")) return;
      // A dialog (release, send) is open on top: the keys are its own.
      if (document.querySelector(".og-overlay")) return;
      const { stage, nav, onClose, editing } = keys.current;
      if (e.key === "Escape") { onClose(); return; }
      if (editing) return;
      const key = e.key.toLowerCase();
      if (DECISION_KEYS[key]) { e.preventDefault(); void stage(DECISION_KEYS[key]); }
      else if (key === "c") { e.preventDefault(); void stage(null); }
      else if (key === "j" || e.key === "ArrowRight") { if (nav?.next) { e.preventDefault(); nav.next(); } }
      else if (key === "k" || e.key === "ArrowLeft") { if (nav?.prev) { e.preventDefault(); nav.prev(); } }
      else if (key === "z") { if (nav?.undo) { e.preventDefault(); nav.undo.run(); } }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // A draft hasn't answered anything yet, so nothing counts as skipped.
  const skipped = draft ? null : BLANK;
  const hacker = row.applicant_type === "hacker";
  const batch = draft ? "Draft" : BATCH_LABEL[applicationBatch(row.submitted_at)];

  return (
    <>
    {/* Frosted glass over the page behind while reviewing wide; a click on it closes the application. */}
    {expanded && <div className="og-drawer-backdrop" aria-hidden="true" onClick={onClose} />}
    <aside className={expanded ? "og-drawer og-drawer-expanded" : "og-drawer"} aria-label={`Application from ${fullName(row)}`}>
      <header className="og-drawer-header">
        <div>
          <h2>{fullName(row)}</h2>
          <p>
            {TYPE_LABEL[row.applicant_type]} · {draft ? "Draft (not submitted)" : withdrawn ? "Withdrawn" : TAB_LABEL[placeOf(row)]}
            {isStaged(row) && <span className={`og-badge ${row.decision}`}>Not released{tabOf(row.status) !== "applied" ? ` · they still see ${TAB_LABEL[tabOf(row.status)].toLowerCase()}` : ""}</span>}
          </p>
        </div>
        <div className="og-drawer-actions">
          {nav && (
            <div className="og-pager" role="group" aria-label="Move through the list">
              <button className="og-icon-button" onClick={() => nav.prev?.()} disabled={!nav.prev} aria-label="Previous application" title="Previous (K)"><ChevronLeft size={18} /></button>
              <span className="og-pager-count">{nav.position ? `${nav.position} of ${nav.total}` : `${nav.total} left`}</span>
              <button className="og-icon-button" onClick={() => nav.next?.()} disabled={!nav.next} aria-label="Next application" title="Next (J)"><ChevronRight size={18} /></button>
            </div>
          )}
          <button className="og-icon-button og-expand" onClick={toggleNarrow} aria-pressed={expanded}
            aria-label={expanded ? "Shrink the application" : "Expand the application"} title={expanded ? "Shrink" : "Expand"}>
            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
          <button className="og-icon-button" onClick={onClose} aria-label="Close" title="Close (Esc)"><X size={18} /></button>
        </div>
      </header>
      {summary && <div className="og-drawer-summary">{summary}</div>}

      <div className="og-review" ref={body}>
        <div className="og-review-side">
          <dl className="og-fields og-glance" hidden={editing}>
            {app && (hacker ? (
              <>
                <Field label="School" value={app.school} />
                <Field label="Level of study" value={app.level_of_study} />
                <Field label="Graduation year" value={app.graduation_year} />
                <Field label="Major" value={app.major} />
                <Field label="Minor" value={app.minor} />
                <Field label="Hackathons before" value={app.hackathon_experience} />
                <Field label="Been to DataHacks before" value={app.attended_before === null ? null : app.attended_before ? "Yes" : "No"} />
                <Field label="Lives in" value={[app.city_of_residence, app.country_of_residence].filter(Boolean).join(", ") || null} />
              </>
            ) : (
              <>
                <Field label="Organization" value={app.organization} />
                <Field label="Role" value={app.role_title} />
                <Field label="UCSD affiliation" value={labelOf(UCSD_AFFILIATION, app.ucsd_affiliation)} />
                <Field label="Judging track" value={app.judging_track?.replace(/_/g, " ")} />
              </>
            ))}
            <Field label="Batch" value={batch} />
            <Field label="Submitted" value={formatDate(row.submitted_at)} />
            <Field label="Coming?" value={coming && `${ATTENDANCE_LABEL[coming]}${row.attendance ? ` (${formatDate(row.attendance.at)})` : ""}`} />
            {/* Accepted hackers: everyone's RSVP deadline, or one an organizer gave them. */}
            {showsRsvpDeadline(row) && <Field label="RSVP deadline" wide value={<RsvpDeadline eventId={event.data} row={row} onChanged={onChanged} />} />}
          </dl>
          {app && (
            <dl className="og-fields og-links" hidden={editing}>
              <Field label="Resume" value={app.resume_url && <Link href={app.resume_url} />} />
              <Field label="LinkedIn" value={app.linkedin_url && <Link href={app.linkedin_url} />} />
              {hacker && <Field label="GitHub" value={app.github_url && <Link href={app.github_url} />} />}
              {hacker && <Field label="Devpost" value={app.devpost_url ? <Link href={app.devpost_url} /> : skipped} />}
            </dl>
          )}
          <div hidden={editing}>
            <Group title="Contact">
              <Field label="Email" value={row.email && <Email email={row.email} />} />
              <Field label="Phone" value={row.phone} />
            </Group>
            {app && hacker && (
              <>
                {/* Open for anyone with an amount or who can be reimbursed, so it's in view while reviewing.
                    Any hacker can be given an amount: for someone at UCSD or who didn't ask, it's an exception. */}
                <Group title="Travel reimbursement" open={!!row.travel}>
                  <Field label={app.wants_travel_stipend ? "They asked, traveling from" : "Travel reimbursement"} value={app.wants_travel_stipend
                    ? [app.travel_region, app.travel_method, app.travel_distance].filter(Boolean).join(" · ") + (app.travel_stipend_reason ? ` (${app.travel_stipend_reason})` : "")
                    : "No"} />
                  {row.travel !== undefined && <Field label="Most they can be reimbursed" value={<TravelAmount eventId={event.data} row={row} onChanged={onChanged} />} />}
                </Group>
                <Group title="Event details">
                  <Field label="Emergency contact" value={[app.emergency_contact_name, app.emergency_contact_relation, app.emergency_contact_phone].filter(Boolean).join(" · ")} />
                  <Field label="Dietary restrictions" value={app.emergency_contact_name || app.shirt_size ? app.dietary_restrictions ?? "None" : null} />
                  <Field label="T-shirt size" value={app.shirt_size} />
                  <Field label="Staying overnight" value={labelOf(OVERNIGHT_STAY, app.overnight_stay)} />
                  <Field label="Teammates" value={labelOf(TEAM_MATCHING, app.team_matching)} />
                  <Field label="Event details from" value={app.logistics_source === "dh26_import" ? "Their DataHacks 2026 application" : null} />
                  <Field label="Suggested food" value={app.suggested_food} />
                  <Field label="Suggested activity" value={app.suggested_activity} />
                </Group>
                <Group title="Demographics">
                  <Field label="Gender" value={app.gender} />
                  <Field label="Race/ethnicity" value={app.race_ethnicity} />
                  <Field label="Birthdate" value={app.birthdate} />
                </Group>
              </>
            )}
            {(!!app?.heard_about?.length || row.code) && (
              <Group title="More">
                <Field label="Heard about us" value={app?.heard_about?.join(", ")} />
                <Field label="Check-in code" value={row.code} />
                <Field label="Checked in" value={row.code ? (row.checkedIn ? "Yes" : "No") : null} />
              </Group>
            )}
          </div>
          <ApplicationTools key={row.id} row={row} app={app} eventId={event.data} editing={editing}
            onEditing={on => setEditingId(on ? row.id : null)} onChanged={onChanged} />
        </div>

        <div className="og-review-main" hidden={editing}>
          {app && (
            <dl className="og-fields og-answers">
              {hacker ? (
                <>
                  <Field label="Project they're proudest of" value={app.essay_proudest_project} long />
                  <Field label="Something unique they'd bring" value={app.essay_unique_thing} long />
                  <Field label="What they want from the event" value={app.essay_goal} long />
                  <Field label="Funniest joke" value={app.funniest_joke || skipped} long />
                  <Field label="A lifetime goal" value={app.lifetime_goal || skipped} long />
                </>
              ) : (
                <Field label="Mentor blurb" value={app.bio} long />
              )}
            </dl>
          )}
          {full.isPending && <p className="og-hint">Loading the application…</p>}
          {full.isError && <p className="sp-error">Couldn't load the rest of this application: {(full.error as Error).message}</p>}
        </div>
      </div>

      <footer className="og-decide-bar">
        <div className="og-decide">
          {(["accepted", "waitlisted", "rejected"] as const).map(d => (
            <button key={d} className={`sp-button og-decide-${d}${row.decision === d ? " selected" : ""}`} disabled={busy || !canDecide} onClick={() => stage(d)}
              aria-keyshortcuts={DECISION_KEY[d]}>
              {DECISION_LABEL[d]}<kbd aria-hidden="true">{DECISION_KEY[d]}</kbd>
            </button>
          ))}
          <button className="sp-button" disabled={busy || row.decision === null || withdrawn} onClick={() => stage(null)} aria-keyshortcuts="C">Clear<kbd aria-hidden="true">C</kbd></button>
          {nav && (
            <label className="og-auto">
              <input type="checkbox" checked={nav.autoAdvance} onChange={nav.toggleAutoAdvance} />
              Go to the next one after deciding
            </label>
          )}
        </div>
        {nav?.undo && (
          <p className="og-undo" role="status">
            {nav.undo.text} <button type="button" className="og-link-button" onClick={nav.undo.run}>Undo<kbd aria-hidden="true">Z</kbd></button>
          </p>
        )}
        {draft
          ? <p className="og-hint">They haven't submitted yet, so this can't be decided. It moves to Applied once they submit.</p>
          : withdrawn
          ? <p className="og-hint">Withdrawn, so this can't be decided. Restore it first.</p>
          : <p className="og-hint">The row moves to that tab now. The applicant isn't told, and nothing changes for them, until you release decisions.</p>}
        {row.decision && row.decided_at && (
          <p className="og-decided">
            {DECISION_LABEL[row.decision]}ed{row.decided_by ? ` by ${row.decided_by}` : ""}, {formatDate(row.decided_at)}
          </p>
        )}
        {error && <p className="sp-error" role="alert">{error}</p>}
      </footer>
    </aside>
    </>
  );
}
