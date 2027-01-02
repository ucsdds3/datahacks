import { useEffect, useRef, useState, type RefObject } from "react";
import { MiniappHeader, useSafeArea } from "@mentra/miniapp/ui";
import { deskCode, pairingCode } from "../../../../supabase/functions/glasses-checkin/scan";
import type { Card, CardKind } from "../shared/card";
import { BURST_DEFAULT, EXPOSURES, cleanRelay, exposureLabel, type Channels, type Connection, type Exposure, type Live, type PhotoSize, type Scan, type ScanMode, type State, ZOOMS, type Zoom } from "../shared/channels";
import { HEARTBEAT_MS, RecentCodes } from "../shared/live";
import { feedback, isMuted, setMuted, unlockAudio } from "./feedback";
import { jsqrReader, makeReader, type QrReader, type Read } from "./reader";
import { playWhep, type WhepSession } from "./whep";

/** The shortest rest between reads: the glasses send 10 frames a second, so this keeps up with them. */
const READ_GAP_MS = 50;
/** The rest after a read: half the time it took, and at least READ_GAP_MS. */
const readDelay = (readMs: number) => Math.max(READ_GAP_MS, readMs / 2);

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
/** Frames the video element has shown, counted with requestVideoFrameCallback where the WebView has it. */
const frameCounts = new WeakMap<HTMLVideoElement, number>();
type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
const countsFrames = (v: HTMLVideoElement) => typeof (v as FrameVideo).requestVideoFrameCallback === "function";
function countFrames(v: HTMLVideoElement, stopped: () => boolean) {
  if (!countsFrames(v)) return;
  const tick = () => {
    if (stopped()) return;
    frameCounts.set(v, (frameCounts.get(v) ?? 0) + 1);
    (v as FrameVideo).requestVideoFrameCallback!(tick);
  };
  (v as FrameVideo).requestVideoFrameCallback!(tick);
}
/** A number that changes whenever a new frame is on screen (falls back to currentTime). */
const frameMark = (v: HTMLVideoElement) => (countsFrames(v) ? frameCounts.get(v) ?? 0 : v.currentTime);

/** The screen's own player steps, merged with the glasses' trail on screen. */
let uiTrail: string[] = [];
const uiListeners = new Set<() => void>();
const uiStep = (text: string) => {
  console.log("[dh] ui:", text);
  uiTrail = [`${new Date().toTimeString().slice(0, 8)} phone: ${text}`, ...uiTrail].slice(0, 8);
  uiListeners.forEach(f => f());
};
function useUiTrail() {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump(n => n + 1);
    uiListeners.add(f);
    return () => void uiListeners.delete(f);
  }, []);
  return uiTrail;
}

/** How long a new connection gets to show its first frame (the glasses' first keyframe can be slow). */
const FIRST_FRAME_MS = 30_000;
/** A connection that showed frames and then stops for this long is reconnected. */
const STALL_MS = 10_000;
/** Reconnects stay quiet ("Starting") until this many fail in a row. */
const SHOW_FAILED_AFTER = 3;

let lastPlayError = "";
/**
 * Starts the video if it's paused. WebKit won't play (or pauses) video it can't
 * see, such as the camera box on another tab, so this runs again when it can.
 */
function kick(v: HTMLVideoElement | null, why: string) {
  if (!v || !v.srcObject || !v.paused) return;
  v.muted = true;
  v.play().then(() => {
    lastPlayError = "";
    uiStep(`video playing (${why})`);
  }).catch(e => {
    const text = String(e).slice(0, 50);
    if (text !== lastPlayError) uiStep(`play() failed (${why}): ${text}`);
    lastPlayError = text;
  });
}

/** Video frames decoded and bytes received so far, from the connection's stats. */
async function videoProgress(peer: RTCPeerConnection): Promise<{ frames: number; bytes: number }> {
  const found: { frames: number; bytes: number }[] = [];
  try {
    (await peer.getStats()).forEach(r => {
      if (r.type === "inbound-rtp" && (r.kind ?? r.mediaType) === "video") found.push({ frames: r.framesDecoded ?? 0, bytes: r.bytesReceived ?? 0 });
    });
  } catch {
    // closed meanwhile
  }
  return found[0] ?? { frames: 0, bytes: 0 };
}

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
    let fails = 0;
    let frames = 0;
    let movedAt = Date.now();

    const again = () => {
      if (stopped || retry) return;
      session?.close();
      session = null;
      fails++;
      setPlayer(fails >= SHOW_FAILED_AFTER ? "failed" : "connecting");
      retry = setTimeout(() => {
        retry = null;
        void connect();
      }, 2_500);
    };

    const connect = async () => {
      if (stopped) return;
      setPlayer(p => (p === "playing" || p === "failed" ? p : "connecting"));
      uiStep(`playing video (WebRTC ${typeof RTCPeerConnection === "function" ? "ok" : "missing"})`);
      const media = new MediaStream();
      try {
        const s = await playWhep(url, {
          onTrack: track => {
            uiStep(`got ${track.kind}`);
            const v = video.current;
            // Video only, in one stream set once: swapping streams mid-start aborts play().
            if (!v || track.kind !== "video") return;
            media.addTrack(track);
            if (v.srcObject !== media) v.srcObject = media;
            kick(v, "new video");
          },
          onState: state => {
            uiStep(`video ${state}`);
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
        else {
          session = s;
          frames = 0;
          movedAt = Date.now();
        }
      } catch (e) {
        uiStep(`video failed: ${String((e as Error)?.message ?? e).slice(0, 80)}`);
        again();
      }
    };

    void connect();
    if (element) countFrames(element, () => stopped);
    // Counts decoded frames from the connection itself, so a hidden tab or a slow first keyframe isn't a stall.
    const watchdog = setInterval(async () => {
      const s = session;
      if (!s) return;
      const p = await videoProgress(s.peer);
      if (stopped || s !== session) return;
      const now = Date.now();
      if (p.frames > frames) {
        const v = video.current;
        if (frames === 0) uiStep(`first video frame (${v?.paused ? "paused" : "playing"}, ${v?.videoWidth ?? 0}x${v?.videoHeight ?? 0})`);
        frames = p.frames;
        movedAt = now;
        fails = 0;
        kick(v, "frames arriving");
        return;
      }
      if (now - movedAt > (frames > 0 ? STALL_MS : FIRST_FRAME_MS)) {
        uiStep(`no video for ${Math.round((now - movedAt) / 1000)}s (${p.frames} frames, ${Math.round(p.bytes / 1024)} KB in), reconnecting`);
        again();
      }
    }, 2_000);
    return () => {
      stopped = true;
      clearInterval(watchdog);
      if (retry) clearTimeout(retry);
      if (dropped) clearTimeout(dropped);
      session?.close();
      if (element) element.srcObject = null;
    };
  }, [url, video]);
  return [player, setPlayer];
}

/**
 * Reads QR codes in the video about 8 times a second while `on` (less often when a frame takes longer to read).
 * `reading` is true while new frames arrive.
 */
function useCodeReader(video: RefObject<HTMLVideoElement | null>, on: boolean, onText: (read: Read) => void) {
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
    let readMs = 0;
    let reads = 0;
    let readTotal = 0;
    let readMax = 0;
    let statsAt = performance.now();
    let size = "";
    const loop = async () => {
      if (stopped) return;
      const v = video.current;
      try {
        reader ??= await makeReader();
        if (v && v.readyState >= 2 && v.videoWidth && frameMark(v) !== lastTime) {
          lastTime = frameMark(v);
          lastFrameAt = performance.now();
          // The glasses' video changes size as the connection adapts (640x360 to 1280x720 seen), which decides how far
          // away a pass reads; logged, not shown on screen.
          if (`${v.videoWidth}x${v.videoHeight}` !== size) {
            size = `${v.videoWidth}x${v.videoHeight}`;
            console.log("[dh] ui: video size", size);
          }
          const got = await reader.read(v);
          readMs = performance.now() - lastFrameAt;
          failures = 0;
          if (got && !stopped) latest.current(got);
        }
      } catch {
        // The phone's own detector failing again and again: use jsQR, as the desk does.
        if (reader?.engine === "native" && ++failures >= 3) {
          reader = jsqrReader();
          failures = 0;
        }
      }
      reading.current = performance.now() - lastFrameAt < 2_000;
      // How fast this phone really reads, every 10 s: a pass needs two good frames, so reads per second decide how
      // long it takes.
      if (readMs) {
        reads++;
        readTotal += readMs;
        readMax = Math.max(readMax, readMs);
      }
      const since = performance.now() - statsAt;
      if (since >= 10_000) {
        if (reads) console.log(`[dh] ui: reads ${(reads / (since / 1000)).toFixed(1)}/s, ${Math.round(readTotal / reads)} ms each, slowest ${Math.round(readMax)} ms`);
        reads = readTotal = readMax = 0;
        statsAt = performance.now();
      }
      // Rest between reads for half as long as the last one took, so a slow phone's screen still gets a turn.
      timer = setTimeout(loop, readDelay(readMs));
      readMs = 0;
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
  const [relayText, setRelayText] = useState<string | null>(null);
  const [photo, setPhoto] = useState<Channels["photo"] | null>(null);
  const [photoSize, setPhotoSize] = useState("");
  const [muted, setMutedState] = useState(isMuted());
  const [tab, setTab] = useState<Tab>("scan");
  const phoneTrail = useUiTrail();
  const video = useRef<HTMLVideoElement>(null);
  // Back on the Scan tab the camera box is visible again, so the video can start.
  useEffect(() => {
    if (tab === "scan") kick(video.current, "scan tab");
  }, [tab]);
  const seen = useRef(new RecentCodes());
  const stateRef = useRef<State | null>(null);
  stateRef.current = state;
  const photosMode = state?.scanMode === "photos";
  // Back on the Scan tab, photos that paused for a quiet spell start again.
  useEffect(() => {
    if (tab === "scan" && photosMode) mentra.send("wake", {});
  }, [tab, photosMode]);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = (scan: Scan, { sound = true, local = false } = {}) => {
    if (isNotice(scan)) return;
    setShown({ scan, local });
    setCardKey(k => k + 1);
    // A miss ("No QR code") goes away by itself; a person stays until the next scan.
    if (clearTimer.current) clearTimeout(clearTimer.current);
    if (!isPerson(scan)) clearTimer.current = setTimeout(() => setShown(prev => (prev?.scan === scan ? null : prev)), MISS_CARD_MS);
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
      // On opening, bring back only a check-in from the last couple of minutes, never an old miss.
      setShown(prev => {
        if (prev) return prev;
        const last = s.scans.find(x => !isNotice(x));
        return last && isPerson(last) && Date.now() - last.at < RESTORE_CARD_MS ? { scan: last } : null;
      });
    });
    const offResult = mentra.on("result", scan => show(scan));
    const offPhoto = mentra.on("photo", p => setPhoto(p));
    const offNote = mentra.on("note", n => {
      setNote(n);
      if (n.ok) setPasted("");
    });
    mentra.send("check", {});
    return () => {
      offPhoto();
      offState();
      offResult();
      offNote();
    };
  }, []);

  const live: Live = state?.live ?? { status: "off" };
  // Connect only once video is flowing: a player that joins an empty stream stays black.
  const url = live.status === "live" ? live.url : null;
  const [player, setPlayer] = useLivePlayer(url, video);

  const onText = (read: Read) => {
    const now = Date.now();
    if ("printed" in read) {
      // The printed code and name (OCR fallback). The server checks them in only if they're the same person.
      const { code, name } = read.printed;
      if (!seen.current.fresh(`${code}|${name.toUpperCase()}`, now)) return;
      if (!usable(stateRef.current?.connection)) return show(localNotice("Not connected", "Pair the glasses first."), { local: true });
      feedback("read");
      mentra.send("code", { code, name });
      return;
    }
    const { text } = read;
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
  const frameState = photosMode
    ? (!paired ? "idle" : photo ? "photos" : state?.photos === "taking" ? "starting" : "idle")
    : player === "playing" ? "scanning" : live.status === "starting" || (url && player !== "failed") ? "starting" : live.status === "error" ? "error" : "idle";
  const photoTime = photo ? new Date(photo.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "";

  // Unpaired glasses open on the Glasses tab; pairing goes back to Scan.
  useEffect(() => {
    if (state) setTab(paired ? "scan" : "glasses");
  }, [paired, !!state]);

  let message = "";
  if (!state) message = "Connecting to the glasses…";
  else if (!paired) message = "Pair the glasses in the Glasses tab.";
  else if (photosMode) message = state.photos === "paused" ? "Paused: no one scanned for 3 minutes. Press the button on the glasses to start again." : "Taking the first photo…";
  else if (live.status === "off") message = "Live view is off.";
  else if (live.status === "error") message = live.reason;
  else if (player === "failed") message = "The live view isn't playing on this phone yet. The glasses keep reading codes meanwhile.";
  else message = "Starting the glasses camera. This takes about 30 seconds.";

  const toggleSound = () => {
    unlockAudio();
    setMuted(!muted);
    setMutedState(!muted);
  };
  const startLive = () => {
    unlockAudio();
    // A play() inside the tap lets WebKit play this element later without one.
    video.current?.play().catch(() => {});
    setPlayer("idle");
    mentra.send("live", { on: true });
  };
  const connect = (e: React.FormEvent) => {
    e.preventDefault();
    setNote(null);
    mentra.send("connect", { text: pasted });
  };
  const setSize = (size: PhotoSize) => mentra.send("set-size", { size });
  const setZoom = (zoom: Zoom) => mentra.send("set-zoom", { zoom });
  const setExposure = (exposure: Exposure) => mentra.send("set-exposure", { exposure });
  const setMode = (mode: ScanMode) => mentra.send("set-mode", { mode });
  const runBurst = (preview: boolean) => mentra.send("burst", { count: BURST_DEFAULT, preview });
  const burst = state?.burst ?? { status: "idle" as const };
  const liveOn = state?.live.status === "live" || state?.live.status === "starting";
  const wifi = state?.wifi ?? { status: "unknown" as const };
  const wifiOff = wifi.status === "off";
  const setUpWifi = () => mentra.send("wifi-setup", {});

  const scans = (state?.scans ?? []).filter(s => !isNotice(s));
  const trailLines = [...(state?.trail ?? []), ...phoneTrail].sort().reverse();

  return (
    <div className="app" style={{ paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
      <MiniappHeader title="DataHacks check-in" />
      <nav className="tabs" role="tablist" aria-label="Sections">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "tab active" : "tab"} onClick={() => setTab(id)}>
            {label}{id === "recent" && scans.length > 0 && <span className="tab-count">{scans.length}</span>}
          </button>
        ))}
      </nav>

      {/* Kept mounted on other tabs so the video and the code reader keep running. */}
      <main className={tab === "scan" ? "scan-panel" : "scan-panel tab-off"} role="tabpanel" aria-hidden={tab !== "scan"}>
        <div id="reader-frame" data-state={frameState} data-mode={photosMode ? "photos" : undefined} data-paused={photosMode && state?.photos === "paused" ? "" : undefined} data-flash={flash ?? undefined} onClick={() => kick(video.current, "tap")}>
          <video ref={video} playsInline muted autoPlay disablePictureInPicture aria-label="Glasses camera" onPlaying={() => setPlayer("playing")} onPause={() => uiStep("video paused")} />
          {photosMode && photo && (
            <>
              <img className="shot" src={photo.src} alt="Latest photo from the glasses" onLoad={e => setPhotoSize(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)} />
              <span className="shot-caption">{photoSize} · {exposureLabel(photo.exposure)} · {photoTime}</span>
            </>
          )}
          <div className="corners" aria-hidden><span className="tl" /><span className="tr" /><span className="bl" /><span className="br" /></div>
          {photosMode && paired && (
            <div className="cam-hud">
              <span className="live-pill"><i aria-hidden />{state?.photos === "paused" ? "Paused, press the button" : "Taking photos"}{state?.busy && <span className="pill-busy"> · Checking</span>}</span>
              <div className="cam-btns">
                <button className="cam-btn" type="button" aria-pressed={!muted} aria-label="Scan sounds" title="Scan sounds" onClick={toggleSound}>
                  {muted ? <SoundOff /> : <SoundOn />}
                </button>
              </div>
            </div>
          )}
          {!photosMode && (frameState === "scanning" || frameState === "starting") && (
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
          {frameState !== "scanning" && frameState !== "photos" && (
            <div id="scanner-overlay" role="status">
              {frameState === "starting" && <div className="pixel-spinner" aria-hidden><i /><i /><i /></div>}
              <p id="scanner-message">{message}</p>
              {paired && wifiOff && !photosMode && (
                <button className="primary" type="button" onClick={setUpWifi}>Set up Wi-Fi</button>
              )}
              {paired && !photosMode && (live.status === "off" || live.status === "error") && (
                <button className={wifiOff ? "ghost" : "primary"} type="button" onClick={startLive}>{live.status === "error" ? "Try again" : "Start"}</button>
              )}
              {state && !paired && <button className="primary" type="button" onClick={() => setTab("glasses")}>Pair glasses</button>}
            </div>
          )}
        </div>
        {state?.glassesReading && paired && (
          <p className="fallback-note">
            Glasses are reading codes themselves
            <span className="tip" title="The live view isn't being read on this phone, so the glasses send frames to check in. Slower, and uses more data." aria-label="About this">i</span>
          </p>
        )}

        {shown && <ResultCard key={cardKey} scan={shown.scan} />}
      </main>

      {tab === "recent" && (
        <section className="scan-panel" role="tabpanel" aria-label="Recent">
          {scans.length > 0
            ? <ul className="recent-list">{scans.map(s => <RecentRow key={s.at} scan={s} />)}</ul>
            : <p className="hint">No scans yet.</p>}
        </section>
      )}

      {tab === "glasses" && (
        <section className="scan-panel" role="tabpanel" aria-label="Glasses">
          <div className={`event-chip ${line?.good ? "good" : ""}`} aria-live="polite">
            <span className="event-chip-dot" aria-hidden />
            <span className="event-chip-label">{line?.text ?? "…"}</span>
            {line?.detail && <span className="event-chip-detail">{line.detail}</span>}
          </div>
          <div className="glasses glass">
            <div className="row wifi-row">
              <span>Wi-Fi <span className="tip" title="The live view needs the glasses on Wi-Fi. At the event, the phone's hotspot works." aria-label="About Wi-Fi">i</span></span>
              <span className={wifi.status === "on" ? "ok" : wifi.status === "off" ? "error" : "hint"}>
                {wifi.status === "on" ? wifi.name || "On" : wifi.status === "off" ? "Off" : wifi.status === "no_link" ? "Glasses not connected" : "…"}
              </span>
              {wifi.status !== "on" && <button type="button" className="chip" onClick={setUpWifi}>Set up</button>}
            </div>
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
              <div className="row size" role="group" aria-label="Scanning">
                <span>Scanning <span className="tip" title="Live view: video, read on this phone. Quick, but the glasses send it at 960×540, so passes have to be close. Photos: a sharp photo about every 2 seconds, read from farther away, and Exposure works. Photos pause after 3 minutes with no one scanned; press the button to start them again." aria-label="About scanning">i</span></span>
                {(["live", "photos"] as const).map(m => (
                  <button key={m} type="button" className={(state.scanMode ?? "live") === m ? "chip active" : "chip"} aria-pressed={(state.scanMode ?? "live") === m} onClick={() => setMode(m)}>
                    {m === "live" ? "Live view" : "Photos"}
                  </button>
                ))}
              </div>
            )}
            {state && (
              <div className="row size" role="group" aria-label="Quality">
                <span>Quality <span className="tip" title="High: 1080p live view and full-size photos, reads codes from farther away. Medium: 720p and smaller photos, smoother on a weak connection. Changing it restarts the live view." aria-label="About quality">i</span></span>
                {(["medium", "high"] as const).map(size => (
                  <button key={size} type="button" className={state.size === size ? "chip active" : "chip"} aria-pressed={state.size === size} onClick={() => setSize(size)}>
                    {size === "medium" ? "Medium" : "High"}
                  </button>
                ))}
              </div>
            )}
            {state && (
              <div className="row size" role="group" aria-label="Zoom">
                <span>Zoom <span className="tip" title="How far the glasses' camera zooms in. 3× (62°) is the narrowest the glasses go and reads passes from farthest away, but you have to look right at them. 2× is 82°, 1× the full 118°. Changing it restarts the live view." aria-label="About zoom">i</span></span>
                {ZOOMS.map(z => (
                  <button key={z} type="button" className={state.zoom === z ? "chip active" : "chip"} aria-pressed={state.zoom === z} onClick={() => setZoom(z)}>
                    {z}×
                  </button>
                ))}
              </div>
            )}
            {state && (
              <div className="row size" role="group" aria-label="Exposure">
                <span>Exposure <span className="tip" title="For phone screens, which the camera overexposes. −2 and −4 take photos that many stops darker than the camera meters. 1/500 skips metering: a fixed 1/500 s at ISO 200. Photos only: the live view always sets its own exposure." aria-label="About exposure">i</span></span>
                {EXPOSURES.map(e => (
                  <button key={e} type="button" className={(state.exposure ?? 0) === e ? "chip active" : "chip"} aria-pressed={(state.exposure ?? 0) === e} onClick={() => setExposure(e)}>
                    {exposureLabel(e)}
                  </button>
                ))}
              </div>
            )}
            {state && (
              <div className="burst">
                <div className="row size" role="group" aria-label="Burst test">
                  <span>Burst test <span className="tip" title={`Takes ${BURST_DEFAULT} full photos back to back with the camera held open and times them: how many a second reach this phone, and at what size. At High, 2560×1920 means they came over Wi-Fi, 1600×1200 over Bluetooth. Needs the live view off; photos mode waits until it's done.`} aria-label="About the burst test">i</span></span>
                  <button type="button" className="chip" disabled={burst.status === "running" || liveOn} onClick={() => runBurst(false)}>{BURST_DEFAULT} photos</button>
                  <button type="button" className="chip" disabled={burst.status === "running" || liveOn} onClick={() => runBurst(true)}>{BURST_DEFAULT} with previews</button>
                </div>
                {burst.status === "running" && <p className="hint" role="status">{burst.done} of {burst.of} photos…</p>}
                {burst.status === "done" && <p className="hint burst-result" role="status">{burst.text}</p>}
                {burst.status !== "running" && liveOn && <p className="hint">Pick Photos, or stop the live view, to run it.</p>}
              </div>
            )}
            {photo && (
              <figure className="last-photo">
                <img src={photo.src} alt={PHOTO_FROM[photo.from ?? "button"]} onLoad={e => setPhotoSize(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)} />
                <figcaption>{PHOTO_FROM[photo.from ?? "button"]} · {photoSize} · {exposureLabel(photo.exposure)} · {photoTime}</figcaption>
              </figure>
            )}
            {state && (
              <form className="pair relay" onSubmit={e => { e.preventDefault(); mentra.send("set-relay", { host: relayText ?? state.relay }); setRelayText(null); }}>
                <label htmlFor="relay">
                  Laptop relay <span className="tip" title="The address of a laptop on the same Wi-Fi running MediaMTX, for example 192.168.1.20. The glasses stream straight to it and this phone plays from it, without the hotspot. Leave it empty to stream through the phone. The glasses have to be on that Wi-Fi too. Changing it restarts the live view." aria-label="About laptop relay">i</span>
                </label>
                <div className="row">
                  <input id="relay" inputMode="decimal" placeholder="192.168.1.20" value={relayText ?? state.relay} onChange={e => setRelayText(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
                  <button type="submit" className="chip" disabled={(relayText ?? state.relay).trim() === state.relay || (!!(relayText ?? "").trim() && !cleanRelay(relayText ?? ""))}>Save</button>
                </div>
              </form>
            )}
            {connection && connection.status !== "none" && (
              <button type="button" className="ghost" onClick={() => mentra.send("disconnect", {})}>Disconnect</button>
            )}
          </div>
          {trailLines.length > 0 && (
            <details className="glasses glass">
              <summary>Live view log</summary>
              <pre className="trail">{trailLines.join("\n")}</pre>
            </details>
          )}
        </section>
      )}
    </div>
  );
}

const PHOTO_FROM = { button: "Last button photo", loop: "Last photo", burst: "Last burst photo" } as const;

type Tab = "scan" | "recent" | "glasses";
const TABS: [Tab, string][] = [["scan", "Scan"], ["recent", "Recent"], ["glasses", "Glasses"]];

/** "Connected" after pairing is said on the glasses, not shown as a result. */
/** How long a miss ("No QR code", "Not a check-in code") stays under the camera. */
const MISS_CARD_MS = 6_000;
/** On opening, a check-in this recent is shown again. */
const RESTORE_CARD_MS = 120_000;
const isPerson = (scan: Scan) => !!scan.card && scan.card.code !== null && scan.card.role !== "none";
const isNotice = (scan: Scan) => scan.card?.band === "Connected" && scan.card.code === null;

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
