import { useState } from "react";
import ApplicationEditForm from "./ApplicationEditForm";
import { errorText } from "./errors";
import { fullName, isWithdrawn, type Application, type Row } from "./types";
import { WITHDRAW_REASON_MAX, restoreApplication, useApplicationChanges, useRefreshAfterChange, withdrawApplication } from "./withdraw";

const formatDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : "");

/** What a restore goes back to, as the drawer says it. */
const BACK_TO: Record<string, string> = {
  draft: "a draft",
  submitted: "submitted, with no decision released",
  accepted: "accepted",
  waitlisted: "waitlisted",
  rejected: "rejected",
};

/**
 * The application drawer's organizer tools: edit the details, withdraw the
 * application without emailing anyone (with a confirm step and an optional
 * reason), or restore a withdrawn one. Keyed by the row in ApplicationDetail,
 * so opening another application starts fresh.
 */
export default function ApplicationTools({ row, app, eventId, editing, onEditing, onChanged }: {
  row: Row;
  /** The whole application, once loaded (editing needs it). */
  app: Application | undefined;
  eventId: string | undefined;
  editing: boolean;
  onEditing: (editing: boolean) => void;
  onChanged: () => void;
}) {
  const changes = useApplicationChanges(eventId);
  const refresh = useRefreshAfterChange();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const info = changes.data?.get(row.id);
  const withdrawn = isWithdrawn(row);

  const run = async (action: () => Promise<void>, message: string) => {
    if (!eventId) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await action();
      setConfirming(false);
      setReason("");
      setDone(message);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      onChanged();
      void refresh();
    }
  };

  const restoreHint = info?.withdrawnFrom === "accepted" && !row.code
    ? "Restoring puts it back as accepted, with a new check-in code, so send them a new pass. Nobody is emailed."
    : `Restoring puts it back ${info?.withdrawnFrom ? `as ${BACK_TO[info.withdrawnFrom] ?? info.withdrawnFrom}` : "where it was"}. Nobody is emailed.`;

  return (
    <div className="og-tools">
      {withdrawn && (
        <div className="og-withdrawn" role="note">
          <p>
            <strong>Withdrawn</strong>
            {info?.withdrawnBy && ` by ${info.withdrawnBy}`}
            {info?.withdrawnAt && `, ${formatDate(info.withdrawnAt)}`}. They weren't emailed, and they see "Withdrawn" on their portal.
          </p>
          {info?.withdrawReason && <p>Reason: {info.withdrawReason}</p>}
          <p className="og-hint">{restoreHint}</p>
        </div>
      )}

      {!editing && !confirming && (
        <div className="og-tool-buttons">
          {app && eventId && <button className="sp-button" disabled={busy} onClick={() => { setDone(null); onEditing(true); }}>Edit details</button>}
          {withdrawn
            ? <button className="sp-button" disabled={busy || !eventId} onClick={() => run(() => restoreApplication(eventId!, row.id), "Restored. Nobody was emailed.")}>{busy ? "Restoring…" : "Restore"}</button>
            : <button className="sp-button" disabled={busy || !eventId} onClick={() => { setDone(null); setConfirming(true); }}>Withdraw…</button>}
        </div>
      )}

      {confirming && (
        <div className="og-withdraw-confirm" role="group" aria-label="Withdraw this application">
          <p>
            Withdraw {fullName(row)}'s application? They won't be emailed. It leaves the decision tabs and won't be released,
            emailed or sent a pass.{row.status === "accepted" && (row.checkedIn
              ? " They lose their accepted access. They've already checked in, so they stay on the check-in list."
              : " They lose their accepted access and their check-in code.")}
          </p>
          <label>Reason <span className="og-optional">(optional, organizers only)</span>
            <input value={reason} maxLength={WITHDRAW_REASON_MAX} onChange={e => setReason(e.target.value)} placeholder="e.g. Asked to withdraw by email" />
          </label>
          <div className="og-tool-buttons">
            <button className="sp-button" disabled={busy} onClick={() => { setConfirming(false); setReason(""); }}>Cancel</button>
            <button className="sp-button og-danger" disabled={busy} onClick={() => run(() => withdrawApplication(eventId!, row.id, reason), "Withdrawn. Nobody was emailed.")}>
              {busy ? "Withdrawing…" : "Withdraw application"}
            </button>
          </div>
        </div>
      )}

      {editing && app && eventId && (
        <ApplicationEditForm
          key={app.id}
          app={app}
          eventId={eventId}
          onDone={saved => {
            onEditing(false);
            if (saved) {
              setDone("Saved. They weren't emailed.");
              onChanged();
              void refresh();
            }
          }}
        />
      )}

      {info?.editedAt && !editing && (
        <p className="og-decided">Details last edited{info.editedBy ? ` by ${info.editedBy}` : ""}, {formatDate(info.editedAt)}</p>
      )}
      {done && <p className="og-success" role="status">{done}</p>}
      {error && <p className="sp-error" role="alert">{error}</p>}
    </div>
  );
}
