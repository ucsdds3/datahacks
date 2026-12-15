import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, QrCode } from "lucide-react";
import QrSvg from "@/components/QrSvg";
import InfoTip from "./InfoTip";
import { eventTime } from "./dayOf";
import { errorText } from "./errors";
import { markWaiverSeen } from "./waivers";
import {
  MAX_WALK_INS, capProblem, linkFor, loadToken, newWalkInLink, removeWalkIn, saveToken, setWalkInLink, useWalkIns,
  type WalkIn,
} from "./walkIns";

/**
 * Day of → Walk-ins: switch the walk-in link on and off, copy it or show it as
 * a QR code, replace it, set how many walk-ins it may add, and see who used it
 * (with their check-in and waiver). Hidden on a database without the walk-in
 * migration.
 */
export default function WalkInsCard({ eventId, onChanged }: { eventId: string; onChanged: () => void }) {
  const query = useWalkIns(eventId);
  const client = useQueryClient();
  const [token, setToken] = useState<string | null>(() => loadToken(eventId));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [cap, setCap] = useState<string | null>(null);

  if (query.isPending || query.data === null) return null;
  if (query.isError) {
    return (
      <section className="sp-card og-dayof-card" aria-labelledby="og-walkins">
        <h2 id="og-walkins">Walk-ins</h2>
        <p className="sp-error">Couldn't load walk-ins: {errorText(query.error)}</p>
      </section>
    );
  }
  const o = query.data;
  // A secret kept from a link that was since replaced elsewhere would be a dead link: only show it while a link exists.
  const link = o.has_link && token ? linkFor(token) : null;
  const capValue = cap ?? String(o.max_walk_ins);

  const keep = (next: string) => {
    saveToken(eventId, next);
    setToken(next);
  };

  /** Runs one change, reloads, and words what happened. */
  const run = async (work: () => Promise<string | void>) => {
    setBusy(true);
    setNote(null);
    try {
      const done = await work();
      if (done) setNote({ ok: true, text: done });
    } catch (e) {
      setNote({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
      await client.invalidateQueries({ queryKey: ["walk-ins", eventId] });
      onChanged();
    }
  };

  const toggle = (enabled: boolean) => run(async () => {
    const answer = await setWalkInLink(eventId, { enabled });
    if (answer.token) keep(answer.token);
    return enabled ? "Walk-in link is on." : "Walk-in link is off.";
  });

  const replace = () => {
    if (o.has_link && !window.confirm("Make a new link?\n\nThe current link and its QR code stop working right away.")) return;
    run(async () => {
      keep(await newWalkInLink(eventId));
      return "New link made.";
    });
  };

  const saveCap = (e: React.FormEvent) => {
    e.preventDefault();
    const problem = capProblem(capValue);
    if (problem) return setNote({ ok: false, text: problem });
    run(async () => {
      await setWalkInLink(eventId, { max: Number(capValue) });
      setCap(null);
      return "Saved.";
    });
  };

  const copy = () => run(async () => {
    await navigator.clipboard.writeText(link!);
    return "Link copied.";
  });

  const markWaiver = (w: WalkIn) => run(async () => {
    const result = await markWaiverSeen(eventId, w.attendee_id, null);
    return result.status === "marked" || result.status === "already_on_file" ? `Waiver marked for ${w.name}.` : `Couldn't mark ${w.name}'s waiver.`;
  });

  const remove = (w: WalkIn) => {
    if (!window.confirm(`Remove ${w.name} (${w.code})?\n\nTheir code stops working.`)) return;
    run(async () => {
      const status = await removeWalkIn(eventId, w.id);
      if (status === "checked_in") throw new Error(`${w.name} is checked in, so they stay on the roster.`);
      return `Removed ${w.name}.`;
    });
  };

  return (
    <section className="sp-card og-dayof-card og-walkins" aria-labelledby="og-walkins">
      <div className="sp-card-header">
        <h2 id="og-walkins">Walk-ins <span className="og-count">{o.walk_ins.length} of {o.max_walk_ins}</span></h2>
        <label className="og-walkins-switch">
          <input type="checkbox" role="switch" checked={o.enabled} disabled={busy} onChange={e => toggle(e.target.checked)} />
          <span>Walk-in link</span>
        </label>
      </div>

      <div className="og-ci-row-actions og-walkins-link">
        {link && (
          <>
            <input className="og-walkins-url" readOnly value={link} aria-label="Walk-in link" onFocus={e => e.target.select()} />
            <button className="sp-button" disabled={busy} onClick={copy}><Copy size={15} aria-hidden /> Copy link</button>
            <button className="sp-button" aria-expanded={showQr} onClick={() => setShowQr(s => !s)}><QrCode size={15} aria-hidden /> {showQr ? "Hide QR" : "Show QR"}</button>
          </>
        )}
        <button className="sp-button" disabled={busy} onClick={replace}>New link</button>
        {o.has_link && !link && (
          <InfoTip label="About the link">The link is kept only in the browser that made it. A new link replaces it: the old link and its QR code stop working.</InfoTip>
        )}
      </div>
      {link && showQr && <div className="og-walkins-qr"><QrSvg value={link} size={260} label="Walk-in link QR code" /></div>}

      <form className="og-dayof-form og-walkins-cap" onSubmit={saveCap} noValidate>
        <label>Most walk-ins<input type="number" min={0} max={MAX_WALK_INS} inputMode="numeric" value={capValue} onChange={e => setCap(e.target.value)} /></label>
        <div className="og-dayof-form-actions">
          <button className="sp-button" type="submit" disabled={busy || capValue === String(o.max_walk_ins)}>Save</button>
        </div>
      </form>

      {note && <p className={note.ok ? "og-success" : "sp-error"} role="status">{note.text}</p>}

      {o.walk_ins.length > 0 && (
        <ul className="og-pass-rows og-dayof-people" aria-label="Walk-ins">
          {o.walk_ins.map(w => (
            <li key={w.id}>
              <div className="og-pass-row sent">
                <span className="og-pass-who"><strong>{w.name}</strong></span>
                <span className="og-pass-email">{w.email}</span>
                <span className="og-pass-date">
                  {[w.code, w.school, `registered ${eventTime(w.created_at)}`, w.dietary_restrictions && `diet: ${w.dietary_restrictions}`,
                    `emergency: ${w.emergency_contact_name} ${w.emergency_contact_phone}`].filter(Boolean).join(" · ")}
                </span>
                <span className="og-pass-resend-cell og-walkins-state">
                  <span className={`og-badge ${w.checked_in_at ? "accepted" : "waitlisted"}`}>{w.checked_in_at ? "Checked in" : "Not checked in"}</span>
                  {w.waiver_signed_at
                    ? <span className="og-badge accepted"><Check size={12} aria-hidden /> Waiver</span>
                    : <button className="sp-button" disabled={busy} onClick={() => markWaiver(w)} aria-label={`Mark waiver signed for ${w.name}`}>Mark waiver</button>}
                  {!w.checked_in_at && <button className="sp-button og-danger" disabled={busy} onClick={() => remove(w)} aria-label={`Remove ${w.name}`}>Remove</button>}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
