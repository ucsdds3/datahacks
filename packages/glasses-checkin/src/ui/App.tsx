import { useEffect, useState } from "react";
import { MiniappHeader, useSafeArea } from "@mentra/miniapp/ui";
import type { Connection, PhotoSize, State } from "../shared/channels";

const status = (c: Connection): { text: string; detail?: string; good: boolean } => {
  switch (c.status) {
    case "ready": return { text: `Connected: ${c.label}`, detail: c.event_name, good: true };
    case "checking": return { text: "Checking…", good: false };
    case "none": return { text: "Not connected", good: false };
    case "bad_key": return { text: "This key doesn't work", detail: "Add the glasses again in the console.", good: false };
    case "not_organizer": return { text: "This key doesn't work", detail: "Whoever added these glasses isn't an organizer anymore.", good: false };
    case "offline": return { text: "No connection", good: false };
  }
};

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function App() {
  const { insets } = useSafeArea();
  const [state, setState] = useState<State | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [code, setCode] = useState("");

  useEffect(() => {
    const offState = mentra.on("state", setState);
    const offNote = mentra.on("note", n => {
      setNote(n);
      if (n.ok) setCode("");
    });
    mentra.send("check", {});
    return () => {
      offState();
      offNote();
    };
  }, []);

  const s = state && status(state.connection);
  const connect = (e: React.FormEvent) => {
    e.preventDefault();
    setNote(null);
    mentra.send("connect", { text: code });
  };
  const setSize = (size: PhotoSize) => mentra.send("set-size", { size });

  return (
    <div className="app" style={{ paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
      <MiniappHeader title="DataHacks check-in" />
      <main className="content">
        {s && (
          <section className={`status ${s.good ? "good" : ""}`} aria-live="polite">
            <strong>{s.text}</strong>
            {s.detail && <span>{s.detail}</span>}
            {state.busy && <span>Scanning…</span>}
          </section>
        )}

        <p className="hint">Press the button to scan. Hold it to hear the last one again.</p>

        <form className="pair" onSubmit={connect}>
          <label htmlFor="code">Pairing code</label>
          <textarea id="code" rows={3} value={code} onChange={e => setCode(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          <div className="row">
            <button type="submit" disabled={!code.trim()}>Connect</button>
            {state && state.connection.status !== "none" && (
              <button type="button" className="secondary" onClick={() => mentra.send("disconnect", {})}>Disconnect</button>
            )}
          </div>
        </form>
        {note && <p className={note.ok ? "ok" : "error"} role="status">{note.text}</p>}

        {state && (
          <div className="size" role="group" aria-label="Photo size">
            <span>Photo size</span>
            {(["medium", "high"] as const).map(size => (
              <button key={size} type="button" className={state.size === size ? "" : "secondary"} aria-pressed={state.size === size} onClick={() => setSize(size)}>
                {size === "medium" ? "Medium" : "High"}
              </button>
            ))}
          </div>
        )}

        {state && state.scans.length > 0 && (
          <ul className="scans" aria-label="Scans">
            {state.scans.map(scan => (
              <li key={scan.at}>
                <span className={`dot ${scan.light}`} aria-hidden />
                <span className="when">{time(scan.at)}</span>
                <span>{scan.say}</span>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
