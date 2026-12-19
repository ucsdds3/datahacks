import { useEffect, useRef, useState, type RefObject } from "react";
import { MiniappHeader, useSafeArea } from "@mentra/miniapp/ui";
import { deskCode, pairingCode } from "../../../../supabase/functions/glasses-checkin/scan";
import type { Card, CardKind } from "../shared/card";
import type { Connection, Live, PhotoSize, Scan, State } from "../shared/channels";
import { HEARTBEAT_MS, RecentCodes } from "../shared/live";
import { feedback, isMuted, setMuted, unlockAudio } from "./feedback";
import { jsqrReader, makeReader, type QrReader } from "./reader";
import { playWhep, type WhepSession } from "./whep";

/** About 8 frames a second. */
const READ_GAP_MS = 125;
const RECENT_ROWS = 6;

type Player = "idle" | "connecting" | "playing" | "failed";
type Shown = { scan: Scan; local?: boolean };

const connectionLine = (c: Connection): { text: string; detail?: string; good: boolean } => {
  switch (c.status) {
    case "ready": return { text: c.label || "Connected", detail: c.event_name, good: true };
    case "checking": return { text: "Checking…", good: false };
    case "none": return { text: "Not connected", good: false };
    case "bad_key": return { text: "This key doesn't work", detail: "Add the glasses again in the console.", good: false };
    case "not_organizer": return { text: "This key doesn't work", detail: "Whoever added these glasses isn't an organizer anymore.", good: false };
    case "offline": return { text: "No connection", good: false };
  }
};

const usable = (c: Connection | undefined) => c?.status === "ready" || c?.status === "offline" || c?.status === "checking";

const shortTime = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]\.?M\.?$/i, "");

const shortCode = (code: string) => code.replace(/^[^-]+-(?=.)/, "");

function initials(name: string) {
  const words = name.replace(/[^\p{L}\p{N}\s'-]/gu, " ").split(/\s+/).filter(w => w && !/^(dr|prof|mr|mrs|ms|mx)$/i.test(w));
  if (!words.length) return "?";
  const first = [...words[0]][0] ?? "";
  const last = words.length > 1 ? [...words[words.length - 1]][0] ?? "" : "";
  return (first + last).toUpperCase();
}

const kindOf = (scan: Scan): CardKind =>
  scan.card?.kind ?? (scan.light === "green" ? "success" : scan.light === "orange" ? "warning" : "error");

const localNotice = (band: string, detail: string): Scan => ({
  at: Date.now(), say: band, light: "red",
  card: { kind: "error", icon: "✕", band, name: band, code: null, role: "none", roleText: null, detail, waiver: null, age: null },
});

/** Plays the stream's WHEP address into the video, and reconnects when it drops. */
function useLivePlayer(url: string | null, video: RefObject<HTMLVideoElement | null>): [Player, (p: Player) => void] {
  const [player, setPlayer] = useState<Player>("idle");
  useEffect(() => {
    if (!url) {
      setPlayer("idle");
      return;
    }
    const element = video.current;
    let stopped = false;
    let session: WhepSession | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let dropped: ReturnType<typeof setTimeout> | null = null;

    const again = () => {
      if (stopped || retry) return;
      session?.close();
      session = null;
      setPlayer("failed");
      retry = setTimeout(() => {
        retry = null;
        void connect();
      }, 2_500);
    };

    const connect = async () => {
      if (stopped) return;
      setPlayer(p => (p === "playing" ? p : "connecting"));
      const media = new MediaStream();
      try {
        const s = await playWhep(url, {
          onTrack: (track, streams) => {
            const v = video.current;
            if (!v) return;
            const source = streams[0] ?? media;
            if (!streams[0]) media.addTrack(track);
            if (v.srcObject !== source) v.srcObject = source;
            void v.play().catch(() => {});
          },
          onState: state => {
            if (dropped) {
              clearTimeout(dropped);
              dropped = null;
            }
            if (state === "failed") again();
            // "disconnected" often comes back by itself.
            if (state === "disconnected") dropped = setTimeout(again, 4_000);
          },
        });
        if (stopped) s.close();
        else session = s;
      } catch {
        again();
      }
    };

    void connect();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      if (dropped) clearTimeout(dropped);
      session?.close();
      if (element) element.srcObject = null;
    };
  }, [url, video]);
  return [player, setPlayer];
}

/** Reads QR codes in the video about 8 times a second while `on`. `reading` is true while new frames arrive. */
function useCodeReader(video: RefObject<HTMLVideoElement | null>, on: boolean, onText: (text: string) => void) {
  const reading = useRef(false);
  const latest = useRef(onText);
  latest.current = onText;
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let reader: QrReader | null = null;
    let failures = 0;
    let lastTime = -1;
    let lastFrameAt = 0;
    const loop = async () => {
      if (stopped) return;
      const v = video.current;
      try {
        reader ??= await makeReader();
        if (v && v.readyState >= 2 && v.videoWidth && v.currentTime !== lastTime) {
          lastTime = v.currentTime;
          lastFrameAt = performance.now();
          const text = await reader.read(v);
          failures = 0;
          if (text && !stopped) latest.current(text);
        }
      } catch {
        // The phone's own detector failing again and again: use jsQR, as the desk does.
        if (reader?.engine === "native" && ++failures >= 3) {
          reader = jsqrReader();
          failures = 0;
        }
      }
      reading.current = performance.now() - lastFrameAt < 2_000;
      timer = setTimeout(loop, READ_GAP_MS);
    };
    void loop();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      reading.current = false;
    };
  }, [on, video]);
  return reading;
}

export function App() {
  const { insets } = useSafeArea();
  const [state, setState] = useState<State | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [cardKey, setCardKey] = useState(0);
  const [flash, setFlash] = useState<CardKind | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [pasted, setPasted] = useState("");
  const [muted, setMutedState] = useState(isMuted());
  const video = useRef<HTMLVideoElement>(null);
  const seen = useRef(new RecentCodes());
  const stateRef = useRef<State | null>(null);
  stateRef.current = state;
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = (scan: Scan, { sound = true, local = false } = {}) => {
    setShown({ scan, local });
    setCardKey(k => k + 1);
    if (!sound) return;
    const kind = kindOf(scan);
    feedback(kind);
    setFlash(null);
    requestAnimationFrame(() => setFlash(kind));
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 1_200);
  };

  useEffect(() => {
    const offState = mentra.on("state", s => {
      setState(s);
      setShown(prev => prev ?? (s.scans[0] ? { scan: s.scans[0] } : null));
    });
    const offResult = mentra.on("result", scan => show(scan));
    const offNote = mentra.on("note", n => {
      setNote(n);
      if (n.ok) setPasted("");
    });
    mentra.send("check", {});
    return () => {
      offState();
      offResult();
      offNote();
    };
  }, []);

  const live: Live = state?.live ?? { status: "off" };
  const url = live.status === "live" || live.status === "starting" ? live.url ?? null : null;
  const [player, setPlayer] = useLivePlayer(url, video);

  const onText = (text: string) => {
    const now = Date.now();
    if (pairingCode(text)) {
      if (seen.current.fresh(text, now)) {
        feedback("read");
        mentra.send("connect", { text });
      }
      return;
    }
    const code = deskCode(text);
    if (!seen.current.fresh(code ?? text, now)) return;
    if (!code) return show(localNotice("Not a check-in code", "That QR code isn't a DataHacks pass."), { sound: false, local: true });
    if (!usable(stateRef.current?.connection)) return show(localNotice("Not connected", "Pair the glasses first."), { local: true });
    feedback("read");
    mentra.send("code", { code });
  };
  const reading = useCodeReader(video, player === "playing", onText);

  useEffect(() => {
    const beat = setInterval(() => mentra.send("heartbeat", { reading: reading.current }), HEARTBEAT_MS);
    return () => clearInterval(beat);
  }, [reading]);

  const connection = state?.connection;
  const line = connection && connectionLine(connection);
  const paired = usable(connection);
  const frameState = player === "playing" ? "scanning" : live.status === "starting" || (url && player !== "failed") ? "starting" : live.status === "error" ? "error" : "idle";

  let message = "";
  if (!state) message = "Connecting to the glasses…";
  else if (!paired) message = "Pair the glasses below to start.";
  else if (live.status === "off") message = "Live view is off.";
  else if (live.status === "error") message = live.reason;
  else if (player === "failed") message = "The live view isn't playing on this phone yet. The glasses keep reading codes meanwhile.";
  else message = "Starting the glasses camera…";

  const toggleSound = () => {
    unlockAudio();
    setMuted(!muted);
    setMutedState(!muted);
  };
  const startLive = () => {
    unlockAudio();
    setPlayer("idle");
    mentra.send("live", { on: true });
  };
  const connect = (e: React.FormEvent) => {
    e.preventDefault();
    setNote(null);
    mentra.send("connect", { text: pasted });
  };
  const setSize = (size: PhotoSize) => mentra.send("set-size", { size });

  const recent = (state?.scans ?? []).filter(s => shown?.local || s.at !== shown?.scan.at).slice(0, RECENT_ROWS);

  return (
    <div className="app" style={{ paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
      <MiniappHeader title="DataHacks check-in" />
      <main className="scan-panel">
        <div className={`event-chip ${line?.good ? "good" : ""}`} aria-live="polite">
          <span className="event-chip-dot" aria-hidden />
          <span className="event-chip-label">{line?.text ?? "…"}</span>
          {line?.detail && <span className="event-chip-detail">{line.detail}</span>}
        </div>

        <div id="reader-frame" data-state={frameState} data-flash={flash ?? undefined}>
          <video ref={video} playsInline muted autoPlay disablePictureInPicture aria-label="Glasses camera" onPlaying={() => setPlayer("playing")} />
          <div className="corners" aria-hidden><span className="tl" /><span className="tr" /><span className="bl" /><span className="br" /></div>
          {(frameState === "scanning" || frameState === "starting") && (
            <div className="cam-hud">
              <span className="live-pill"><i aria-hidden />{frameState === "scanning" ? "Live" : "Starting"}{state?.busy && <span className="pill-busy"> · Checking</span>}</span>
              <div className="cam-btns">
                <button className="cam-btn" type="button" aria-pressed={!muted} aria-label="Scan sounds" title="Scan sounds" onClick={toggleSound}>
                  {muted ? <SoundOff /> : <SoundOn />}
                </button>
                <button className="cam-btn" type="button" onClick={() => mentra.send("live", { on: false })}>Stop</button>
              </div>
            </div>
          )}
          {frameState !== "scanning" && (
            <div id="scanner-overlay" role="status">
              {frameState === "starting" && <div className="pixel-spinner" aria-hidden><i /><i /><i /></div>}
              <p id="scanner-message">{message}</p>
              {paired && (live.status === "off" || live.status === "error") && (
                <button className="primary" type="button" onClick={startLive}>{live.status === "error" ? "Try again" : "Start"}</button>
              )}
            </div>
          )}
        </div>
        {state?.glassesReading && paired && (
          <p className="fallback-note">
            Glasses are reading codes themselves
            <span className="tip" title="The live view isn't being read on this phone, so the glasses send frames to check in. Slower, and uses more data." aria-label="About this">i</span>
          </p>
        )}

        {shown ? <ResultCard key={cardKey} scan={shown.scan} /> : <div id="status-card" className="idle" />}

        {recent.length > 0 && (
          <section className="recent" aria-labelledby="recent-label">
            <h2 className="section-label" id="recent-label">Recent</h2>
            <ul className="recent-list">
              {recent.map(s => <RecentRow key={s.at} scan={s} />)}
            </ul>
          </section>
        )}

        <section className="glasses glass" aria-labelledby="glasses-label">
          <h2 className="section-label" id="glasses-label">Glasses</h2>
          <p className="hint">Press the button for a single scan. Hold it to hear the last result again.</p>
          <details open={!paired}>
            <summary>{paired ? "Pair other glasses" : "Pair"}</summary>
            <form className="pair" onSubmit={connect}>
              <label htmlFor="code">Pairing code</label>
              <textarea id="code" rows={3} value={pasted} onChange={e => setPasted(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
              <div className="row">
                <button type="submit" className="primary" disabled={!pasted.trim()}>Connect</button>
              </div>
            </form>
          </details>
          {note && <p className={note.ok ? "ok" : "error"} role="status">{note.text}</p>}
          {state && (
            <div className="row size" role="group" aria-label="Photo size">
              <span>Photo size <span className="tip" title="For button presses while the live view is off." aria-label="About photo size">i</span></span>
              {(["medium", "high"] as const).map(size => (
                <button key={size} type="button" className={state.size === size ? "chip active" : "chip"} aria-pressed={state.size === size} onClick={() => setSize(size)}>
                  {size === "medium" ? "Medium" : "High"}
                </button>
              ))}
            </div>
          )}
          {connection && connection.status !== "none" && (
            <button type="button" className="ghost" onClick={() => mentra.send("disconnect", {})}>Disconnect</button>
          )}
        </section>
      </main>
    </div>
  );
}

function ResultCard({ scan }: { scan: Scan }) {
  const card: Card | undefined = scan.card;
  if (!card) {
    return (
      <div id="status-card" className={`${kindOf(scan)} enter`} aria-live="polite">
        <div className="band"><span className="band-title">{scan.say}</span><span className="band-time">{shortTime(scan.at)}</span></div>
      </div>
    );
  }
  const person = card.code !== null && card.role !== "none";
  const meta = [card.roleText && person ? card.roleText : null, card.detail].filter(Boolean) as string[];
  return (
    <div id="status-card" className={`${card.kind} enter`} aria-live="polite">
      <div className="band">
        <span className="band-title"><span aria-hidden>{card.icon}</span> {card.band}</span>
        <span className="band-time">{shortTime(scan.at)}</span>
      </div>
      <div className={card.age ? "body has-id" : "body"}>
        <div className={`avatar role-${card.role}`} aria-hidden>{person ? initials(card.name) : card.kind === "success" ? "✓" : "!"}</div>
        <div className="who">
          <div className="name">{card.name}</div>
          <div className="meta">
            {card.code && <code title={card.code}>{card.waiver ? shortCode(card.code) : card.code}</code>}
            {meta.length > 0 && <span className="meta-text">{meta.map((m, i) => `${i || card.code ? " · " : ""}${m}`).join("")}</span>}
            {card.waiver === "signed" && <span className="wv wv-ok">Waiver <span aria-hidden>✓</span></span>}
            {card.waiver === "missing" && <span className="wv wv-no"><span className="wv-dot" aria-hidden />No waiver</span>}
          </div>
          {card.age && (
            <div className="idl">
              {card.age === "ok" && <span className="age age-ok">18+</span>}
              {card.age === "under" && <span className="age age-under">Under 18</span>}
              {card.age === "unknown" && <span className="age age-unk">Check ID: age unknown</span>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RecentRow({ scan }: { scan: Scan }) {
  const card = scan.card;
  const kind = kindOf(scan);
  const person = card && card.code !== null && card.role !== "none";
  const name = card ? card.name : scan.say;
  const status = kind === "success" ? "✓" : kind === "warning" ? "↺" : "✕";
  return (
    <li className={`recent-row is-${kind}`}>
      <span className={`sq role-${person ? card.role : "none"}`} aria-hidden />
      <span className="nm">{name}</span>
      {card?.code && <code>{shortCode(card.code)}</code>}
      <span className="t"><span aria-hidden>{status}</span> {shortTime(scan.at)}</span>
    </li>
  );
}

const SoundOn = () => (
  <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" /><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
);
const SoundOff = () => (
  <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" /><path d="m16 9 6 6m0-6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
);
