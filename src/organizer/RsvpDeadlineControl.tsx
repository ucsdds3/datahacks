import { useEffect, useState } from "react";
import { EVENT_TIME_ZONE, endOfPacificDay, formatPacificDay, pacificDateInput } from "@/lib/pacificTime";
import { TIMELINE } from "@/staff-portal/config";
import { setRsvpDeadline } from "./data";
import { errorText } from "./errors";
import InfoTip from "./InfoTip";
import { showsRsvpDeadline, type Row } from "./types";

const timeOf = (at: Date) => at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: EVENT_TIME_ZONE });

/**
 * The review drawer's RSVP deadline for one accepted hacker: everyone's
 * (TIMELINE.rsvpDeadline) unless an organizer gave them their own
 * (applications.rsvp_deadline, set_rsvp_deadline in *_rsvp_deadline_override.sql).
 * A day picked here is saved as 11:59:59 PM Pacific that day; "Reset to default"
 * puts them back on everyone's. Until their deadline they can switch "can't make
 * it" back to coming on the portal, which states their date. Nobody is emailed.
 */
export function RsvpDeadline({ eventId, row, onChanged }: { eventId: string | undefined; row: Row; onChanged: () => void }) {
  // What we just saved shows until the table's reload brings it back on the row (undefined: nothing saved here).
  const [saved, setSaved] = useState<string | null | undefined>(undefined);
  // The date box while it's being changed (null: it shows the deadline's day).
  const [day, setDay] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setSaved(undefined); }, [row.id, row.rsvpDeadline]);
  useEffect(() => { setDay(null); setError(null); }, [row.id]);

  if (!showsRsvpDeadline(row)) return null;

  const own = saved !== undefined ? saved : row.rsvpDeadline ?? null;
  const deadline = own ? new Date(own) : TIMELINE.rsvpDeadline;
  const deadlineDay = pacificDateInput(deadline);
  const shownDay = day ?? deadlineDay;

  const save = async (value: string | null) => {
    if (!eventId || busy) return;
    setBusy(true);
    setError(null);
    try {
      setSaved(await setRsvpDeadline(eventId, row.id, value));
      setDay(null);
    } catch (e) {
      setError(`Couldn't save the deadline: ${errorText(e)}`);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const saveDay = () => {
    const end = endOfPacificDay(shownDay);
    if (!end) {
      setError("Pick a day.");
      return;
    }
    void save(end.toISOString());
  };

  return (
    <div className="og-rsvp">
      <p className="og-rsvp-current">
        <span className="og-rsvp-when">{formatPacificDay(deadline)}, {timeOf(deadline)} Pacific <span className="og-optional">({own ? "custom" : "default"})</span></span>
        <InfoTip label="About the RSVP deadline">
          Until then they can change their "Are you coming?" answer on the portal, and the portal asks them to answer by this
          date. Everyone else keeps {formatPacificDay(TIMELINE.rsvpDeadline)}. Nobody is emailed.
        </InfoTip>
      </p>
      <form className="og-rsvp-form" onSubmit={e => { e.preventDefault(); saveDay(); }}>
        <input type="date" aria-label="Custom RSVP deadline (11:59 PM Pacific that day)" value={shownDay} disabled={busy || !eventId}
          onChange={e => { setError(null); setDay(e.target.value); }} />
        <button type="submit" className="sp-button" disabled={busy || !eventId || shownDay === deadlineDay}>Save</button>
        {own && (
          <button type="button" className="og-link-button" disabled={busy || !eventId} onClick={() => void save(null)}>Reset to default</button>
        )}
      </form>
      <p className="og-hint" role="status">{busy ? "Saving…" : ""}</p>
      {error && <p className="sp-error" role="alert">{error}</p>}
    </div>
  );
}
