import { useEffect, useState } from "react";
import { TRAVEL_REIMBURSEMENT_MAX } from "@/staff-portal/config";
import { setTravelAmount } from "./data";
import { errorText } from "./errors";
import InfoTip from "./InfoTip";
import { TRAVEL_CHOICES, dollars, travelCounts } from "./travel";
import type { Row, Travel } from "./types";

const amountLabel = (amount: number) => (amount === 0 ? "None" : dollars(amount));

/**
 * Above the Hackers table: how many accepted hackers (released or not) are at
 * each reimbursement amount, against how many the budget covers, so organizers
 * can see how many more they can let in at each.
 */
export function TravelCounter({ rows }: { rows: readonly Row[] }) {
  const { tiers, other } = travelCounts(rows);
  return (
    <p className="og-travel-counter" role="group" aria-label="Travel reimbursement for accepted hackers">
      <span className="og-travel-counter-title">Travel reimbursement <em>accepted hackers</em></span>
      {tiers.map(t => (
        <span key={t.amount} className={`og-travel-tier${t.count >= t.cap ? " full" : ""}`}>
          {dollars(t.amount)}: <strong>{t.count} of {t.cap}</strong>
          {t.count > t.cap ? ` (${t.count - t.cap} over)` : t.count === t.cap ? " (full)" : ""}
        </span>
      ))}
      <span className="og-travel-tier">Other: <strong>{other}</strong></span>
    </p>
  );
}

/**
 * The review drawer's dropdown for the most a hacker can be reimbursed: none,
 * each tier, or a custom whole-dollar amount. It starts on the amount an
 * organizer saved, or None when nobody has: only a saved amount is ever
 * promised. The suggestion is marked in the list as a hint, and every pick,
 * the suggested one included, is saved as that amount right away. Offered
 * for every hacker: for one at UCSD or who didn't ask, it's an exception.
 */
const NO_AMOUNT: Travel = { suggested: 0, override: null, effective: 0 };

export function TravelAmount({ eventId, row, onChanged }: { eventId: string | undefined; row: Row; onChanged: () => void }) {
  const [saved, setSaved] = useState<Travel | null>(null);
  // The custom box's text while it's open (null: closed, unless the amount itself is a custom one).
  const [custom, setCustom] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Not loaded (undefined) or not a hacker: nothing. A hacker off the list (UCSD, or didn't ask) starts at None,
  // and an amount saved for them is an exception (*_travel_organizer_exception.sql).
  const loaded = row.travel === undefined || row.applicant_type !== "hacker" ? null : row.travel ?? NO_AMOUNT;

  // What we just saved shows until the table's reload brings it back on the row.
  useEffect(() => { setSaved(null); }, [row.id, loaded?.suggested, loaded?.override, loaded?.effective]);
  useEffect(() => { setCustom(null); setError(null); }, [row.id]);

  const travel = saved ?? loaded;
  if (!travel) return null;

  const standard = TRAVEL_CHOICES.includes(travel.effective);
  const customOpen = custom !== null || !standard;
  const customText = custom ?? (standard ? "" : String(travel.effective));

  const save = async (amount: number) => {
    if (!eventId || busy) return;
    setBusy(true);
    setError(null);
    try {
      setSaved(await setTravelAmount(eventId, row.id, amount));
      setCustom(null);
    } catch (e) {
      setError(`Couldn't save the amount: ${errorText(e)}`);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const saveCustom = () => {
    const text = customText.trim().replace(/^\$/, "");
    if (!/^\d{1,4}$/.test(text) || Number(text) > TRAVEL_REIMBURSEMENT_MAX) {
      setError(`Type a whole number of dollars from 0 to ${TRAVEL_REIMBURSEMENT_MAX}.`);
      return;
    }
    void save(Number(text));
  };

  const emailed = row.status === "accepted" && !!row.decision_emailed_at;

  return (
    <div className="og-travel">
      <select aria-label="Most they can be reimbursed for travel" disabled={busy || !eventId}
        value={customOpen ? "custom" : String(travel.effective)}
        onChange={e => {
          setError(null);
          if (e.target.value === "custom") setCustom(customText);
          else { setCustom(null); void save(Number(e.target.value)); }
        }}>
        {TRAVEL_CHOICES.map(amount => (
          <option key={amount} value={amount}>{amountLabel(amount)}{amount === travel.suggested ? " (suggested)" : ""}</option>
        ))}
        <option value="custom">Custom amount…</option>
      </select>
      {customOpen && (
        <form className="og-travel-custom" onSubmit={e => { e.preventDefault(); saveCustom(); }}>
          <span aria-hidden="true">$</span>
          <input inputMode="numeric" aria-label="Custom amount in dollars" value={customText} disabled={busy}
            onChange={e => setCustom(e.target.value)} placeholder="75" maxLength={5} />
          <button type="submit" className="sp-button" disabled={busy || customText.trim() === "" || (!standard && custom === null)}>Save</button>
        </form>
      )}
      <p className="og-hint" role="status">
        {busy ? "Saving…" : emailed && (
          <>
            Already emailed
            <InfoTip label="About changing this amount">Their acceptance email has already gone out, so a change here isn't sent to them.</InfoTip>
          </>
        )}
      </p>
      {error && <p className="sp-error" role="alert">{error}</p>}
    </div>
  );
}
