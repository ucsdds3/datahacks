import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import QrSvg from "@/components/QrSvg";
import InfoTip from "./InfoTip";
import { eventTime } from "./dayOf";
import { errorText } from "./errors";
import { addGlasses, labelProblem, pairingText, removeGlasses, useGlasses, type NewGlasses } from "./glasses";

/**
 * Day of → Glasses: add a pair of smart glasses (its pairing code shows once),
 * see how much each pair has scanned, and remove one. Hidden on a database
 * without the glasses migration.
 */
export default function GlassesCard({ eventId }: { eventId: string }) {
  const query = useGlasses(eventId);
  const client = useQueryClient();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [added, setAdded] = useState<NewGlasses | null>(null);

  if (query.isPending || query.data === null) return null;
  if (query.isError) {
    return (
      <section className="sp-card og-dayof-card" aria-labelledby="og-glasses">
        <h2 id="og-glasses">Glasses</h2>
        <p className="sp-error">Couldn't load the glasses: {errorText(query.error)}</p>
      </section>
    );
  }
  const glasses = query.data;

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
      await client.invalidateQueries({ queryKey: ["glasses", eventId] });
    }
  };

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const problem = labelProblem(label);
    if (problem) return setNote({ ok: false, text: problem });
    run(async () => {
      setAdded(await addGlasses(eventId, label));
      setLabel("");
    });
  };

  const copy = () => run(async () => {
    await navigator.clipboard.writeText(pairingText(added!.key));
    return "Copied.";
  });

  const remove = (id: string, name: string) => {
    if (!window.confirm(`Remove ${name}?\n\nThey stop checking people in right away.`)) return;
    run(async () => {
      if (added?.id === id) setAdded(null);
      await removeGlasses(eventId, id);
      return `Removed ${name}.`;
    });
  };

  return (
    <section className="sp-card og-dayof-card og-walkins" aria-labelledby="og-glasses">
      <div className="sp-card-header">
        <h2 id="og-glasses">Glasses <span className="og-count">{glasses.length}</span></h2>
      </div>

      <form className="og-dayof-form" onSubmit={add} noValidate>
        <label>Name<input value={label} maxLength={60} placeholder={`Glasses ${glasses.length + 1}`} onChange={e => setLabel(e.target.value)} /></label>
        <div className="og-dayof-form-actions">
          <button className="sp-button" type="submit" disabled={busy}>Add glasses</button>
        </div>
      </form>

      {added && (
        <div className="og-glasses-pair" aria-label={`Pairing code for ${added.label}`}>
          <p>
            <strong>{added.label}</strong>{" "}
            <InfoTip label="How to pair">
              Look at this code with the glasses and press the button, or copy it and paste it into the glasses app. It's shown only once.
            </InfoTip>
          </p>
          <div className="og-walkins-qr"><QrSvg value={pairingText(added.key)} size={260} label={`Pairing code for ${added.label}`} /></div>
          <div className="og-ci-row-actions">
            <button className="sp-button" disabled={busy} onClick={copy}><Copy size={15} aria-hidden /> Copy</button>
            <button className="sp-button" onClick={() => setAdded(null)}>Done</button>
          </div>
        </div>
      )}

      {note && <p className={note.ok ? "og-success" : "sp-error"} role="status">{note.text}</p>}

      {glasses.length > 0 && (
        <ul className="og-pass-rows og-dayof-people" aria-label="Glasses">
          {glasses.map(g => (
            <li key={g.id}>
              <div className="og-pass-row sent">
                <span className="og-pass-who"><strong>{g.label}</strong></span>
                <span className="og-pass-email">{g.scans === 1 ? "1 scan" : `${g.scans} scans`}</span>
                <span className="og-pass-date">
                  {[g.added_by_name && `added by ${g.added_by_name}`, g.last_used_at ? `last scan ${eventTime(g.last_used_at)}` : "not used yet"]
                    .filter(Boolean).join(" · ")}
                </span>
                <span className="og-pass-resend-cell og-walkins-state">
                  <button className="sp-button og-danger" disabled={busy} onClick={() => remove(g.id, g.label)} aria-label={`Remove ${g.label}`}>Remove</button>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
