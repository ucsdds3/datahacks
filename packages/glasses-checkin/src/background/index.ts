/**
 * Glasses side.
 *
 * Once paired, the glasses stream their camera live (WHIP, through the phone)
 * and the phone screen plays it and reads QR codes in it (src/ui). Each code
 * the screen reads comes here and goes to the glasses-checkin function
 * (supabase/functions/glasses-checkin) as JSON. The glasses say what happened,
 * with the light (green checked in, orange look again, red no), and the screen
 * shows the desk's result card.
 *
 * When the screen isn't reading (closed, or the stream won't play on the
 * phone), the glasses send stream frames to the function themselves, about
 * 1.5 a second, and the function reads the code (see src/shared/live.ts).
 *
 * The button still works: press for a single scan, hold to hear the last
 * result again.
 *
 * Photos mode (Glasses tab, Scanning: Photos) sends no stream. The glasses take
 * a still photo about every two seconds, quietly, and send it to the function.
 * A still is far sharper than the stream (the glasses cap that at 960x540), so
 * passes read from farther away, and it takes the darker exposures. After 3
 * minutes with no one scanned it pauses; the button or the Scan tab starts it
 * again.
 *
 * Burst test (Glasses tab): opens the camera, takes 20 photos back to back and
 * times them, to see how fast full photos really come off the glasses.
 *
 * Pairing: show the glasses the pairing code from the console (Day of →
 * Glasses), or paste it on the phone. The key and the function's address are
 * kept in session.storage.
 */

import { registerMiniapp } from "@mentra/miniapp/background";
import { deskCode, isGlassesKey, pairingCode } from "../../../../supabase/functions/glasses-checkin/scan";
import { NO_CONNECTION, NO_PHOTO, connected, result, type Answer, type Result } from "../shared/answer";
import { NO_CONNECTION_CARD, NO_PHOTO_CARD, cardFor, connectedCard, type Card } from "../shared/card";
import { FRAME_GAP_MS, PAUSE_AFTER_HIT_MS, RecentCodes, SCREEN_QUIET_MS, glassesShouldRead } from "../shared/live";
import { BURST_DEFAULT, BURST_MAX, FAST_ISO, FAST_SHUTTER_NS, cleanRelay, exposureLabel, parseExposure, parseScanMode, parseZoom, relayUrls } from "../shared/channels";
import type { Burst, Channels, Connection, Live, PhotoSize, Scan, State, Zoom } from "../shared/channels";

/** Production. A pairing code replaces it with the address it carries. */
const DEFAULT_URL = "https://yrxjhrrphhbmqejresvy.supabase.co/functions/v1/glasses-checkin";
const KEEP_SCANS = 30;

/**
 * WHIP streams (sub-second playback on the phone), one per quality setting. High (1080p) gives the reader more
 * pixels per QR module, so passes read from farther away; Medium (720p) uses
 * about half the data and is smoother on a weak cellular link. Both start
 * below their top bitrate and may drop low, so the encoder slows down on a bad
 * link instead of stalling.
 */
/**
 * The camera's view for each zoom. The glasses take 62° to 118° (presets: wide
 * 118, standard 102, narrow 82). At 118° a pass 2 ft away is only a few dozen
 * pixels across. A narrower view is set in the camera itself, before the video
 * is scaled down and compressed, so the pass fills more of the frame. It can't
 * change while streaming, and each change restarts the camera.
 */
export const VIEWS = {
  1: { preset: "wide" },
  2: { preset: "narrow" },
  // The narrowest the glasses take: asked for 43° they answered 62° (2026-12-20).
  3: { fov: 62 },
} as const;

// 10 fps (Mohak, 12-20): plenty for reading a pass, and each frame gets half again as many bits as at 15.
export const STREAMS = {
  high: { ingest: "whip", video: { width: 1920, height: 1080, bitrate: 2_500_000, initialBitrateBps: 1_500_000, minBitrateBps: 600_000, fps: 10 }, sound: false, captureAudio: false },
  medium: { ingest: "whip", video: { width: 1280, height: 720, bitrate: 1_200_000, initialBitrateBps: 700_000, minBitrateBps: 300_000, fps: 10 }, sound: false, captureAudio: false },
} as const;
/**
 * Through a laptop on the same Wi-Fi there's no cellular uplink to spare and nothing re-encodes the video on the
 * way (MediaMTX passes the glasses' H.264 through), so the glasses can send a much cleaner picture.
 */
export const RELAY_VIDEO = {
  high: { bitrate: 6_000_000, initialBitrateBps: 4_000_000, minBitrateBps: 2_000_000 },
  medium: { bitrate: 3_500_000, initialBitrateBps: 2_500_000, minBitrateBps: 1_200_000 },
} as const;
/** startStream only answers once the glasses are publishing (about 30 s on Mentra Live); give up after this. */
const START_TIMEOUT_MS = 75_000;
/** Setting the camera's view restarts the camera (the glasses allow it 20 s); give up after this and stream anyway. */
const FOV_TIMEOUT_MS = 25_000;
/** The view each zoom asks for, in degrees across: the glasses' wide and narrow presets, then their narrowest. */
export const VIEW_DEGREES = { 1: 118, 2: 82, 3: 62 } as const;
/**
 * How long to let the glasses finish stopping a stream before starting the next, and how long to wait
 * for them to rejoin Wi-Fi before streaming to a laptop (they leave it while relaying through the
 * phone, and come back within about 10 seconds). Tests shorten both.
 */
export const TIMING = {
  restartGapMs: 2_500,
  relayWifiWaitMs: 30_000,
  /** Photos mode: the gap after each photo is sent, and how long with no one scanned before it pauses. */
  photoGapMs: 1_500,
  photoIdleMs: 180_000,
  /** The burst test closes the camera after this, even if photos are still to come (glasses gone, say). */
  burstMaxMs: 120_000,
};
/** A warm camera is let go after this, unless photos mode is taking photos. */
const WARM_MS = 60_000;
const RELAY_NO_WIFI = "The glasses aren't on Wi-Fi. In the Mentra app, connect them to the same Wi-Fi as the laptop, then press Try again.";
/** The glasses leave Wi-Fi for their own hotspot while a stream starts, so only a long Wi-Fi gap counts. */
const WIFI_OFF_MS = 20_000;
const NO_WIFI = "The glasses need Wi-Fi to stream.";
/** Hosts that never report the video flowing: count the stream as live after this. */
const ASSUME_LIVE_MS = 45_000;
/** A stream that ends this many times in a row is left off. */
const MAX_RESTARTS = 3;
/** "No connection" is said at most this often while the glasses read frames. */
const OFFLINE_SAY_MS = 30_000;

type Pairing = { url: string; key: string };
type Reply = Answer & { status?: string; url?: string; key?: string; team?: string | null };
type Outcome = { r: Result; card: Card };

/** Ask the function whether a key works. */
async function hello(url: string, key: string): Promise<Connection> {
  try {
    const res = await fetch(url, { headers: { "x-glasses-key": key } });
    const a = (await res.json()) as Reply;
    if (a.status === "ready") return { status: "ready", label: a.label ?? "", event_name: a.event_name ?? "" };
    if (a.status === "bad_key" || a.status === "not_organizer") return { status: a.status };
  } catch {
    // offline
  }
  return { status: "offline" };
}

const parseScans = (text: string | null): Scan[] => {
  try {
    const list = JSON.parse(text ?? "[]");
    return Array.isArray(list) ? list.slice(0, KEEP_SCANS) : [];
  } catch {
    return [];
  }
};

/** A new id per scan; a retry of the same scan sends the same one. */
const newScanId = () => `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const outcome = (a: Reply): Outcome => ({ r: result(a), card: cardFor(a) });
const OFFLINE: Outcome = { r: NO_CONNECTION, card: NO_CONNECTION_CARD };
const NO_FRAME: Outcome = { r: NO_PHOTO, card: NO_PHOTO_CARD };

/** What the screen shows when the stream won't start. */
/** Start failures the phone reports by code; each needs a different fix. */
const START_ERRORS: Record<string, string> = {
  ERR_HOTSPOT_USER_DENIED: "The iPhone didn't join the glasses' Wi-Fi. Press Try again, then tap Join.",
  ERR_HOTSPOT_JOIN: "The iPhone couldn't join the glasses' Wi-Fi. Press Try again, then tap Join.",
  STREAM_PROVISION_FAILED: "The stream couldn't be set up. Wait a few seconds, then press Try again.",
  ACTION_TIMEOUT: "The glasses took too long to start the camera. Press Try again.",
};

const LOW_BATTERY = /battery (?:level )?too low \((\d{1,3})%\)/i;

function whyNoStream(error: unknown, wifiOff = false): string {
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string" && Object.hasOwn(START_ERRORS, code)) return START_ERRORS[code];
  // The glasses refuse to stream under 15% battery ("Battery level too low (14%) - minimum 15% required"), and stop a
  // stream that drops under it ("Battery too low (14%) - streaming stopped; minimum 15% required").
  const battery = LOW_BATTERY.exec(String((error as Error)?.message ?? ""));
  if (battery) return `The glasses' battery is at ${battery[1]}%, and they won't stream under 15%. Plug them in (they can stream while charging), then press Try again.`;
  if (wifiOff) return NO_WIFI;
  if ((error as Error)?.message === "no_wifi_connection") return RELAY_NO_WIFI;
  const tag = typeof code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(code) ? ` (${code})` : "";
  return `The live view didn't start${tag}. Press Try again.`;
}


/** Temporary: stream lifecycle lines for the dev terminal. */
const dbg = (...a: unknown[]) => console.log("[dh]", ...a);

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** A JPEG's pixel size from its start-of-frame marker, for the dev log ("?" if it can't tell). */
export function jpegSize(u8: Uint8Array): string {
  for (let i = 2; i + 9 < u8.length; ) {
    if (u8[i] !== 0xff) return "?";
    const marker = u8[i + 1];
    const len = (u8[i + 2] << 8) | u8[i + 3];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return `${(u8[i + 7] << 8) | u8[i + 8]}x${(u8[i + 5] << 8) | u8[i + 6]}`;
    }
    i += 2 + len;
  }
  return "?";
}

/** One photo of a burst test: when it was asked for, taken, previewed and on the phone (ms since 1970). */
export type BurstShot = {
  askedAt: number;
  capturedAt?: number;
  previewAt?: number;
  previewSize?: string;
  arrivedAt?: number;
  bytes?: number;
  size?: string;
  error?: string;
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const secs = (ms: number) => (ms / 1000).toFixed(1);
const perSec = (n: number, ms: number) => (ms > 0 ? (n * 1000 / ms).toFixed(1) : "?");

/**
 * A burst test's result in one line: how many arrived and how fast (overall, and after the first, which
 * includes opening the camera), each photo's time from asking to bytes on the phone, how often the camera
 * took one, the sizes (at High, the size says the link: 2560x1920 Wi-Fi, 1600x1200 Bluetooth), and errors.
 */
export function burstSummary(startedAt: number, shots: BurstShot[], size: PhotoSize, asked = shots.length): string {
  const got = shots.filter((s): s is BurstShot & { arrivedAt: number; bytes: number } => s.arrivedAt != null && s.bytes != null);
  const errors = shots.filter(s => s.error);
  const parts: string[] = [];
  if (!got.length) {
    parts.push(`0 of ${asked} photos arrived.`);
  } else {
    const arrived = got.map(s => s.arrivedAt).sort((a, b) => a - b);
    const total = arrived.at(-1)! - startedAt;
    const steady = got.length > 1 ? ` (${perSec(got.length - 1, arrived.at(-1)! - arrived[0])} after the first)` : "";
    parts.push(`${got.length} of ${asked} photos in ${secs(total)} s: ${perSec(got.length, total)} a second${steady}.`);
    const waits = got.map(s => s.arrivedAt - s.askedAt);
    parts.push(`Each took ${Math.round(median(waits))} ms median, ${Math.max(...waits)} ms worst.`);
    const taken = shots.map(s => s.capturedAt).filter((t): t is number => t != null).sort((a, b) => a - b);
    if (taken.length > 1) parts.push(`The camera took one every ${Math.round(median(taken.slice(1).map((t, i) => t - taken[i])))} ms.`);
    const link = (wh: string) => (size === "high" && wh === "2560x1920" ? " (Wi-Fi)" : size === "high" && wh === "1600x1200" ? " (Bluetooth)" : "");
    const sizes = [...new Set(got.map(s => s.size ?? "?"))].map(wh => wh + link(wh));
    parts.push(`${sizes.join(", ")}, ${Math.round(got.reduce((n, s) => n + s.bytes, 0) / got.length / 1024)} KB each.`);
  }
  const previews = shots.filter((s): s is BurstShot & { previewAt: number } => s.previewAt != null);
  if (previews.length) {
    parts.push(`Previews in ${Math.round(median(previews.map(s => s.previewAt - s.askedAt)))} ms${previews[0].previewSize ? ` (${previews[0].previewSize})` : ""}.`);
  }
  parts.push(errors.length ? `${errors.length} failed: ${errors[0].error}.` : "No errors.");
  return parts.join(" ");
}

/** Base64 without btoa, which the glasses' JS host may not have. */
export function base64(u8: Uint8Array): string {
  let out = "";
  for (let i = 0; i < u8.length; i += 3) {
    const n = (u8[i] << 16) | ((u8[i + 1] ?? 0) << 8) | (u8[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < u8.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < u8.length ? B64[n & 63] : "=");
  }
  return out;
}
const clock = () => new Date().toTimeString().slice(0, 8);
const TRAIL_LINES = 12;

registerMiniapp<Channels>(async session => {
  const store = session.storage;
  let url = (await store.get("url")) ?? DEFAULT_URL;
  let key = await store.get("key");
  // High unless someone picked Medium: reading codes needs the detail.
  let size: PhotoSize = (await store.get("size")) === "medium" ? "medium" : "high";
  // Zoomed in unless someone picked less: passes read from 1 to 2 ft away.
  let zoom: Zoom = parseZoom(await store.get("zoom"));
  let exposure = parseExposure(await store.get("exposure"));
  let scanMode = parseScanMode(await store.get("mode"));
  /** The zoom the camera was last set to, so it isn't restarted for nothing. */
  let cameraZoom: Zoom | null = null;
  let relay = cleanRelay(await store.get("relay"));
  let scans = parseScans(await store.get("scans"));
  let connection: Connection = isGlassesKey(key) ? { status: "checking" } : { status: "none" };

  /** A photo or frame is on its way (button or frame loop); one at a time. */
  let busy = false;
  /** Codes from the screen on their way. */
  let pending = 0;
  let live: Live = { status: "off" };
  let streamId: string | null = null;
  let starting = false;
  let stoppedOnScreen = false;
  let restarts = 0;
  let assumeLive: ReturnType<typeof setTimeout> | null = null;
  let loop: ReturnType<typeof setInterval> | null = null;
  let lastBeat = 0;
  let pausedUntil = 0;
  let glassesReading = false;
  let saidOfflineAt = 0;
  let wifi: State["wifi"] = { status: "unknown" };
  /** Read through a function: the Wi-Fi state can change while a start is waiting. */
  const noWifi = () => wifi.status === "off";
  const recent = new RecentCodes();
  /** Photos mode: whether the loop runs, and which run is current (starting a new one ends the old). */
  let photos: State["photos"] = "off";
  let photoRun = 0;
  /** A photos-mode photo on its way; the button and the stream wait for it (one photo at a time). */
  let shot: Promise<void> | null = null;
  /** Someone was scanned, or the button or the screen asked for photos: photos mode pauses after a quiet spell. */
  let activeAt = Date.now();
  /** When the last stream was stopped: the camera needs a moment before it takes a photo. */
  let streamEndedAt = 0;
  let burst: Burst = { status: "idle" };
  /** A burst test on its way: the button, photos mode and the live view wait for it. */
  let bursting: Promise<void> | null = null;

  let trail: string[] = [];
  /** One short line on the screen's stream log (and the dev terminal). */
  const step = (text: string) => {
    dbg(text);
    trail = [`${clock()} ${text}`, ...trail].slice(0, TRAIL_LINES);
  };
  /** A warm camera (after a button photo) stays on until released: let it go after a minute, or for a stream. */
  let warm: { release(): Promise<void> } | void | null = null;
  let warmTimer: ReturnType<typeof setTimeout> | null = null;
  /** The settings the camera was warmed with: a photo with others isn't taken at once. */
  let warmFor = "";
  const warmKey = () => `${size}|${exposure}`;
  const coolDown = () => {
    if (warmTimer) clearTimeout(warmTimer);
    warmTimer = null;
    warmFor = "";
    const w = warm;
    warm = null;
    if (w) quietly(() => w.release());
  };
  /** Let go of the warm camera after a minute, or hold it while photos mode is taking photos. */
  const holdWarm = () => {
    if (warmTimer) clearTimeout(warmTimer);
    warmTimer = setTimeout(() => (photos === "taking" ? holdWarm() : coolDown()), WARM_MS);
  };
  const warmUp = async () => {
    coolDown();
    const k = warmKey();
    try {
      // Manual and scan-mode stills take no ZSL, so the warm camera matches them.
      warm = await session.camera.warmUp({ size, mode: "text", ...(exposure === "fast" ? { exposureTimeNs: FAST_SHUTTER_NS, zsl: false } : exposure ? { zsl: false } : {}) });
      warmFor = k;
      holdWarm();
    } catch {
      // camera_busy, or not on these glasses: photos still work, only slower
    }
  };
  /** How a photo is exposed (the button's and photos mode's; stream frames can't be). */
  const exposed = () => exposure === "fast"
    ? { exposureTimeNs: FAST_SHUTTER_NS, iso: FAST_ISO }
    : exposure ? { aeExposureDivisor: 2 ** exposure } : {};
  const state = (): State => ({ connection, busy: busy || pending > 0, size, zoom, exposure, relay, scans, live, glassesReading, wifi, scanMode, photos, burst, trail });
  const push = () => session.ui.send("state", state());
  // The light and the speaker are extras: a pair without them still checks people in.
  const quietly = (work: () => Promise<unknown>) => {
    try {
      work().catch(() => {});
    } catch {
      // not on these glasses
    }
  };

  const tell = ({ r, card }: Outcome) => {
    const scan: Scan = { at: Date.now(), ...r, card };
    scans = [scan, ...scans].slice(0, KEEP_SCANS);
    void store.set("scans", JSON.stringify(scans));
    session.ui.send("result", scan);
    push();
    quietly(() => r.light === "green"
      ? session.led.solid("green", 1500)
      : session.led.blink(r.light, 200, 150, r.light === "red" ? 3 : 2));
    // A new result cuts off the last one, so a line of people never queues up.
    quietly(() => session.speaker.speak(r.say, { stopOtherAudio: true }));
  };

  // ---------- Live stream ----------

  const streaming = () => live.status === "live";

  const setLive = (next: Live) => {
    live = next;
    if (assumeLive && live.status !== "starting") {
      clearTimeout(assumeLive);
      assumeLive = null;
    }
    if (streaming() && !loop) loop = setInterval(() => void tick(), FRAME_GAP_MS);
    if (!streaming() && loop) {
      clearInterval(loop);
      loop = null;
    }
    glassesReading = streaming() && Date.now() - lastBeat > SCREEN_QUIET_MS;
    push();
  };

  /**
   * A key that isn't known to be bad. A failed check (no connection for a
   * moment) keeps the stream and the screen's codes going.
   */
  const usable = () => isGlassesKey(key) && (connection.status === "ready" || connection.status === "offline" || connection.status === "checking");
  const wanted = () => usable() && !stoppedOnScreen && scanMode === "live";

  /** Point the camera's view at the zoom. It restarts the camera, so not mid-stream. */
  const setView = async () => {
    if (cameraZoom === zoom) return step(`Camera view already ${VIEW_DEGREES[zoom]}°`);
    const want = zoom;
    coolDown();
    try {
      const r = await Promise.race([
        session.camera.setFov(VIEWS[want]),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("no answer")), FOV_TIMEOUT_MS)),
      ]);
      cameraZoom = want;
      step(`Camera view ${Math.round(r.fov)}°`);
    } catch (e) {
      step(`Camera view not changed: ${String((e as { code?: unknown })?.code ?? (e as Error)?.message ?? e).slice(0, 50)}`);
    }
  };

  const startLive = async () => {
    if (!wanted() || starting || streamId) return;
    starting = true;
    coolDown();
    step(`Starting the live view: ${size === "high" ? "High (1080p)" : "Medium (720p)"}, zoom ${zoom}×${relay ? `, through ${relay}` : ""}`);
    setLive({ status: "starting" });
    // A photos-mode photo or a burst test still on its way finishes first.
    if (shot) await shot;
    if (bursting) await bursting;
    // Set the camera's view first: it restarts the camera, so not mid-stream.
    const zoomTried = zoom;
    await setView();
    if (!wanted()) {
      starting = false;
      return setLive({ status: "off" });
    }
    // With a laptop relay the glasses publish straight to it over Wi-Fi: no phone hotspot, no cloud.
    const wifiOn = () => wifi.status === "on";
    if (relay && !wifiOn() && wifi.status !== "unknown") {
      step("Waiting for the glasses to join Wi-Fi");
      push();
      for (const end = Date.now() + TIMING.relayWifiWaitMs; !wifiOn() && Date.now() < end;) {
        await new Promise(r => setTimeout(r, 50));
      }
      if (!wifiOn()) {
        starting = false;
        step("The glasses didn't join Wi-Fi");
        setLive({ status: "error", reason: RELAY_NO_WIFI });
        return;
      }
      if (!wanted()) {
        starting = false;
        return setLive({ status: "off" });
      }
    }
    // Read after the wait, so a relay changed meanwhile is the one used.
    const direct = relay ? relayUrls(relay) : null;
    const used = `${zoomTried}|${size}|${relay}`;
    step(direct ? `Asked the glasses to stream to ${relay}` : "Asked the glasses to stream");
    let timedOut = false;
    let request: ReturnType<typeof session.stream.startStream> | null = null;
    try {
      request = session.stream.startStream(direct
        ? { direct: direct.whip, video: { ...STREAMS[size].video, ...RELAY_VIDEO[size] }, sound: false, captureAudio: false }
        : STREAMS[size]);
      const s = await Promise.race([
        request,
        new Promise<never>((_, reject) => setTimeout(() => {
          timedOut = true;
          reject(Object.assign(new Error("No answer from the glasses"), { code: "TIMEOUT" }));
        }, START_TIMEOUT_MS)),
      ]);
      step(`Stream answered${s?.webrtcUrl ? "" : " (no playback address)"}`);
      dbg("startStream: answered", JSON.stringify({ keys: Object.keys(s ?? {}), streamId: s?.streamId, mode: (s as { mode?: unknown })?.mode, url: s?.webrtcUrl ? s.webrtcUrl.replace(/^https?:\/\/([^/]+).*$/, "$1") : null }));
      if (!wanted()) {
        quietly(() => session.stream.stop(s.streamId));
        setLive({ status: "off" });
        return;
      }
      streamId = s.streamId;
      const playUrl = direct ? direct.whep : s.webrtcUrl;
      if (!playUrl) {
        setLive({ status: "error", reason: "The live view has no playback address. Update the Mentra app." });
        return;
      }
      setLive({ status: "starting", url: playUrl });
      assumeLive = setTimeout(() => {
        if (live.status === "starting" && streamId === s.streamId) setLive({ status: "live", url: playUrl });
      }, ASSUME_LIVE_MS);
    } catch (error) {
      step(`Stream failed: ${String((error as { code?: unknown })?.code ?? (error as Error)?.message ?? "error").slice(0, 60)}`);
      dbg("startStream: failed", JSON.stringify({ code: (error as { code?: unknown })?.code, message: String((error as Error)?.message ?? error).slice(0, 300) }));
      setLive({ status: "error", reason: whyNoStream(error) });
    } finally {
      starting = false;
      // A setting changed while this start was under way: start again with it.
      if (streamId && `${zoom}|${size}|${relay}` !== used) void applySetting("A setting changed while starting");
      // A start that answers after we gave up: use it if nothing else is streaming.
      if (timedOut && request) {
        request.then(late => {
          if (!late?.streamId || late.streamId === streamId) return;
          const latePlay = direct ? direct.whep : late.webrtcUrl;
          if (streamId || !wanted() || !latePlay) return quietly(() => session.stream.stop(late.streamId));
          step("Stream answered late, using it");
          adopt(late.streamId, latePlay);
        }).catch(() => {});
      }
    }
  };

  /** Take over a stream that is already up (a late answer, or one seen in a status). */
  const adopt = (id: string, playUrl: string) => {
    streamId = id;
    restarts = 0;
    setLive({ status: "starting", url: playUrl });
    assumeLive = setTimeout(() => {
      if (live.status === "starting" && streamId === id) setLive({ status: "live", url: playUrl });
    }, ASSUME_LIVE_MS);
  };

  const stopLive = () => {
    const id = streamId;
    streamId = null;
    if (live.status !== "off") setLive({ status: "off" });
    if (id) {
      streamEndedAt = Date.now();
      quietly(() => session.stream.stop(id));
    }
  };

  /**
   * Stream when paired and not stopped on the screen. After a failure only
   * Try again starts it: each start rebuilds the glasses' hotspot, so starting
   * again on its own would pull it away while the iPhone is still joining.
   */
  const syncLive = () => {
    if (!wanted()) stopLive();
    else if (live.status !== "error") void startLive();
    syncPhotos();
  };

  /**
   * A setting the stream was started with changed: say so, and if the live view is up, stop it and
   * start it again so the change shows now. The pause lets the glasses finish the stop first
   * (starting straight away fails with STREAM_CLEANUP_PENDING).
   */
  const applySetting = async (what: string) => {
    if (!streamId) {
      step(starting ? `${what}. It applies when this start finishes.` : what);
      push();
      return;
    }
    step(`${what}. Restarting the live view to use it.`);
    const id = streamId;
    streamId = null;
    restarts = 0;
    setLive({ status: "starting" });
    try {
      await session.stream.stop(id);
    } catch (e) {
      dbg("stop for a setting failed", String(e));
    }
    await new Promise(r => setTimeout(r, TIMING.restartGapMs));
    if (wanted()) void startLive();
  };

  /** The stream ended on its own: start it again, a few times. */
  const restart = () => {
    streamId = null;
    if (!wanted()) return setLive({ status: "off" });
    if (restarts >= MAX_RESTARTS) {
      return setLive({ status: "error", reason: "The live view keeps stopping. Check the glasses' Wi-Fi, then press Try again." });
    }
    restarts++;
    setLive({ status: "starting" });
    setTimeout(() => void startLive(), 1_500 * restarts);
  };

  // Streaming needs the glasses on Wi-Fi (Bluetooth alone carries photos, not video).
  try {
    let offTimer: ReturnType<typeof setTimeout> | null = null;
    session.glasses.onWifi(d => {
      dbg("glasses wifi", JSON.stringify({ connected: d.connected, link: d.linkConnected, ssid: d.ssid ? "set" : null }));
      step(`Glasses Wi-Fi ${d.connected ? "on" : d.linkConnected === false ? "unknown (no Bluetooth)" : "off"}`);
      const before = wifi.status;
      wifi = d.connected ? { status: "on", name: d.ssid } : d.linkConnected === false ? { status: "no_link" } : { status: "off" };
      push();
      if (offTimer && wifi.status !== "off") {
        clearTimeout(offTimer);
        offTimer = null;
      }
      if (wifi.status === "off" && before !== "off" && !offTimer) {
        offTimer = setTimeout(() => {
          offTimer = null;
          if (noWifi() && !starting && !streamId && live.status === "off" && wanted()) setLive({ status: "error", reason: NO_WIFI });
        }, WIFI_OFF_MS);
      }
    });
  } catch {
    // older host: no Wi-Fi state, just try
  }

  session.stream.onStatus(s => {
    dbg("onStatus", JSON.stringify(s).slice(0, 300), "ours:", streamId);
    step(`${s.source ?? "?"}: ${s.status ?? "?"}${(s as { reason?: unknown }).reason ? ` (${String((s as { reason?: unknown }).reason).slice(0, 40)})` : ""}`);
    push();
    // What the glasses actually send (sent once), so a test shows whether 1080p was granted.
    const v = s.resolvedConfig?.video;
    if (v) step(`Glasses send ${v.width}x${v.height}${v.captureWidth ? ` (from ${v.captureWidth}x${v.captureHeight})` : ""} at ${v.fps} fps, up to ${Math.round(v.bitrate / 1000)} kbps`);
    const seenUrl = (s as { webrtcUrl?: unknown }).webrtcUrl;
    if (!streamId && starting && s.streamId && s.source === "coordinator" && s.status === "streaming" && typeof seenUrl === "string") {
      step("Stream is up, using it");
      adopt(s.streamId, seenUrl);
    }
    if (!streamId || (s.streamId && s.streamId !== streamId)) return;
    if ((s.source === "coordinator" && s.status === "error") || s.terminal === true) {
      // A stream that played and then dropped is started again; one that never played waits for Try again, and so
      // does one the glasses stopped for low battery (starting it again would only fail the same way).
      const details = String((s as { errorDetails?: unknown }).errorDetails ?? "");
      if (live.status === "live" && !LOW_BATTERY.test(details)) return restart();
      const id = streamId;
      streamId = null;
      quietly(() => session.stream.stop(id));
      return setLive({ status: "error", reason: whyNoStream({ code: s.reason, message: details }) });
    }
    const playing = s.status === "webrtc_ready"
      || (s.source === "cloudflare" && s.status === "connected")
      || (s.source === "glasses" && s.status === "streaming");
    if (playing && live.status === "starting" && live.url) {
      restarts = 0;
      setLive({ status: "live", url: live.url });
    }
  });

  // Stop streaming when the app closes; the phone tears the socket down right after.
  session.onBeforeDisconnect(() => {
    photoRun++;
    if (streamId) quietly(() => session.stream.stop(streamId!));
  });

  // ---------- Connection ----------

  const check = async () => {
    dbg("check: key?", isGlassesKey(key));
    if (!isGlassesKey(key)) {
      connection = { status: "none" };
    } else {
      connection = { status: "checking" };
      push();
      connection = await hello(url, key);
    }
    push();
    syncLive();
    return connection;
  };

  /** Keeps the new key only if it works, so a stray code can't disconnect working glasses. */
  const pair = async (p: Pairing): Promise<Outcome> => {
    const c = await hello(p.url, p.key);
    if (c.status === "offline") return OFFLINE;
    if (c.status !== "ready") return outcome({ status: c.status });
    url = p.url;
    key = p.key;
    connection = c;
    await store.set("url", url);
    await store.set("key", key);
    push();
    syncLive();
    return { r: connected(c.label), card: connectedCard(c.label) };
  };

  // ---------- Talking to the function ----------

  const photoBytes = async (photo: unknown): Promise<ArrayBuffer | Uint8Array | null> => {
    // Newer Mentra apps keep the photo on the phone (blob key); older ones upload it and give a link.
    const p = photo as { key?: string; photoUrl?: string; url?: string };
    try {
      if (p.key) {
        const bytes = await session.blob.bytes(p.key);
        if (bytes) return bytes;
      }
      const link = p.photoUrl ?? p.url;
      if (!link) return null;
      const res = await fetch(link);
      return res.ok ? await res.arrayBuffer() : null;
    } catch {
      return null;
    }
  };

  /** Sends a photo or a code; once more with the same scan id if the answer is lost. */
  const post = async (body: ArrayBuffer | Uint8Array | string, type: string, scanId: string): Promise<Reply | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": type, "x-scan-id": scanId, ...(key ? { "x-glasses-key": key } : {}) },
          body: body as BodyInit, // the background's fetch takes typed arrays (Mentra docs)
        });
        if (res.status >= 500 && attempt === 0) continue;
        return (await res.json()) as Reply;
      } catch {
        // try again
      }
    }
    return null;
  };

  /**
   * One answer from the function. `from` is where the code came from:
   * the button (say everything), the screen (already checked for repeats) or
   * a stream frame the glasses sent (stay quiet unless it's a new person).
   */
  const handle = async (a: Reply, from: "button" | "screen" | "frame") => {
    const now = Date.now();
    if (a.status === "pair") {
      const p = pairingCode(`${a.url}#${a.key}`);
      if (!p) return tell(outcome({}));
      if (p.key === key && p.url === url && connection.status === "ready") {
        if (from === "button") tell({ r: connected(connection.label), card: connectedCard(connection.label) });
        return;
      }
      return tell(await pair(p));
    }
    // A printed code and name that don't match (OCR) stay quiet too: the next frames try again.
    if (a.status === "no_code" || a.status === "not_a_code" || a.status === "name_mismatch") {
      if (from === "button") tell(outcome(a));
      return;
    }
    if (a.status === "bad_key" || a.status === "not_organizer") {
      connection = { status: a.status };
      syncLive();
      return tell(outcome(a));
    }
    const code = a.code ? deskCode(a.code) : null;
    if (code) {
      if (from === "frame" && !recent.fresh(code, now)) return;
      recent.touch(code, now);
      activeAt = now;
    }
    if (from === "frame") pausedUntil = now + PAUSE_AFTER_HIT_MS;
    // The function answered, so a check that failed for a moment can be done again.
    if (connection.status === "offline") void check();
    tell(outcome(a));
  };

  // ---------- Codes the screen read ----------

  session.ui.on("code", async ({ code: text, name }) => {
    const code = deskCode(text);
    // A printed read counts per code and name, so a misread name doesn't hold up the corrected one for 10 s.
    const printed = typeof name === "string" ? `${code}|${name.trim().toUpperCase()}` : null;
    if (!code || !usable() || !recent.fresh(printed ?? code, Date.now())) return;
    pending++;
    push();
    try {
      const body = typeof name === "string" && name.trim() ? { code, name: name.trim() } : { code };
      const answer = await post(JSON.stringify(body), "application/json", newScanId());
      if (!answer) return tell(OFFLINE);
      await handle(answer, "screen");
    } finally {
      pending--;
      push();
    }
  });

  session.ui.on("heartbeat", ({ reading }) => {
    if (reading) lastBeat = Date.now();
  });

  /** A frame or loop photo got no answer: wait a little, and say "no connection" now and then, not every time. */
  const lostFrame = () => {
    pausedUntil = Date.now() + 3_000;
    if (Date.now() - saidOfflineAt > OFFLINE_SAY_MS) {
      saidOfflineAt = Date.now();
      tell(OFFLINE);
    }
  };

  const asBytes = (b: ArrayBuffer | Uint8Array) => (b instanceof Uint8Array ? b : new Uint8Array(b));
  /** Shows a photo on the phone screen, to see what the exposure did. */
  const showPhoto = (u8: Uint8Array, from: "button" | "loop" | "burst", e = exposure) =>
    quietly(async () => session.ui.send("photo", { src: `data:image/jpeg;base64,${base64(u8)}`, exposure: e, at: Date.now(), from }));

  // ---------- Frames the glasses read themselves ----------

  const tick = async () => {
    const now = Date.now();
    const reading = streaming() && now - lastBeat > SCREEN_QUIET_MS;
    if (reading !== glassesReading) {
      glassesReading = reading;
      push();
    }
    if (!glassesShouldRead({ now, streaming: streaming(), paired: usable(), lastBeat, busy, pausedUntil })) return;
    busy = true;
    try {
      let photo: unknown;
      try {
        // During a WHIP stream this is the stream's next frame: no shutter, no gallery.
        photo = await session.camera.takePhoto({ size, sound: false, timeoutMs: 4_000 });
      } catch {
        pausedUntil = Date.now() + 2_000;
        return;
      }
      const bytes = await photoBytes(photo);
      if (!bytes) return;
      const answer = await post(bytes, "image/jpeg", newScanId());
      if (!answer) return lostFrame();
      await handle(answer, "frame");
    } finally {
      busy = false;
    }
  };

  // ---------- Photos mode ----------

  const photosWanted = () => scanMode === "photos" && usable();
  const setPhotos = (next: State["photos"]) => {
    if (next === photos) return;
    photos = next;
    push();
  };
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

  /** One photo: taken quietly, shown on the screen and sent. Only a person is said out loud. */
  const loopPhoto = async () => {
    if (!warm || warmFor !== warmKey()) await warmUp();
    const e = exposure;
    let photo: unknown;
    try {
      photo = await session.camera.takePhoto({ size, mode: "text", sound: false, timeoutMs: 8_000, ...exposed() });
    } catch (err) {
      dbg(`loop photo failed: ${String((err as { code?: unknown })?.code ?? (err as Error)?.message ?? err).slice(0, 60)}`);
      pausedUntil = Date.now() + 2_000;
      return;
    }
    const bytes = await photoBytes(photo);
    if (!bytes) {
      dbg("loop photo: no bytes");
      pausedUntil = Date.now() + 2_000;
      return;
    }
    const u8 = asBytes(bytes);
    dbg(`loop photo: ${jpegSize(u8)}, ${Math.round(u8.length / 1024)} KB, exposure ${exposureLabel(e)}`);
    showPhoto(u8, "loop", e);
    const answer = await post(bytes, "image/jpeg", newScanId());
    if (!answer) return lostFrame();
    await handle(answer, "frame");
  };

  /** Takes photos until the run is replaced, photos mode ends, the glasses unpair, or no one is scanned for a while. */
  const photoLoop = async (run: number) => {
    const current = () => run === photoRun && photosWanted();
    if (shot) await shot;
    if (bursting) await bursting;
    // A stream that just stopped needs a moment, or the first photo is refused.
    const settling = streamEndedAt + TIMING.restartGapMs - Date.now();
    if (settling > 0) await sleep(settling);
    if (!current()) return;
    await setView();
    if (!current()) return;
    step(`Taking photos: ${size === "high" ? "High" : "Medium"}, zoom ${zoom}×, exposure ${exposureLabel(exposure)}`);
    while (current()) {
      if (Date.now() - activeAt > TIMING.photoIdleMs) {
        step(`No one scanned for ${Math.round(TIMING.photoIdleMs / 60_000)} minutes, so photos paused. Press the button to start them again.`);
        return stopPhotos("paused");
      }
      // A button scan or a burst test is on its way, or someone was just checked in.
      const wait = busy || bursting ? 200 : pausedUntil - Date.now();
      if (wait > 0) {
        await sleep(wait);
        continue;
      }
      shot = loopPhoto();
      try {
        await shot;
      } finally {
        shot = null;
      }
      if (current()) await sleep(TIMING.photoGapMs);
    }
  };

  const startPhotos = () => {
    activeAt = Date.now();
    const run = ++photoRun;
    setPhotos("taking");
    void photoLoop(run).catch(e => {
      dbg("photo loop stopped", String(e));
      if (run === photoRun) stopPhotos("off");
    });
  };
  const stopPhotos = (next: "paused" | "off") => {
    photoRun++;
    setPhotos(next);
  };
  /** Start, stop or keep the photos to match the mode and the pairing. A pause lasts until something wakes it. */
  const syncPhotos = () => {
    if (!photosWanted()) return stopPhotos("off");
    if (photos === "off") startPhotos();
  };
  /** The button, or the screen back in view: paused photos start again, and the quiet spell starts over. */
  const wake = () => {
    activeAt = Date.now();
    if (photos === "paused" && photosWanted()) startPhotos();
  };

  // ---------- Burst test ----------

  const errText = (err: unknown) => String((err as { code?: unknown })?.code ?? (err as Error)?.message ?? err).slice(0, 60);
  const setBurst = (next: Burst) => {
    burst = next;
    push();
  };

  /**
   * Opens the camera (the Mentra App then holds the glasses' Wi-Fi link and keeps the camera warm) and takes
   * `count` photos back to back, each queued in the glasses' camera as soon as the session has room, timing
   * each from asking to bytes on the phone. The last photo is shown and sent like a photos-mode photo.
   */
  const runBurst = async (count: number, withPreview: boolean) => {
    if (streaming() || starting || streamId) {
      step("The burst test needs the live view off. Pick Photos, or press Stop, then try again.");
      return;
    }
    if (shot) await shot;
    await setView();
    // The session keeps the camera warm itself.
    coolDown();
    const e = exposure;
    step(`Burst test: ${count} photos${withPreview ? " with previews" : ""}, ${size === "high" ? "High" : "Medium"}, zoom ${zoom}×, exposure ${exposureLabel(e)}`);
    setBurst({ status: "running", done: 0, of: count });
    const startedAt = Date.now();
    const shots: BurstShot[] = [];
    // Set inside collect(): typed with `as` so the checks below don't narrow it to null.
    let last = null as Uint8Array | null;
    let failures = 0;
    let camera: ReturnType<typeof session.camera.open>;
    try {
      camera = session.camera.open({ size, mode: "text", sound: false, preview: withPreview, ...exposed() });
    } catch (err) {
      const text = `The camera didn't open: ${errText(err)}.`;
      step(`Burst test: ${text}`);
      return setBurst({ status: "done", text });
    }
    const cam = camera;
    let timedOut = false;
    const limit = setTimeout(() => {
      timedOut = true;
      cam.close().catch(() => {});
    }, TIMING.burstMaxMs);
    const arrived = () => shots.filter(x => x.arrivedAt != null).length;
    /** Waits for one photo's stages and bytes, then lets the glasses delete it (the session counts unreleased photos). */
    const collect = async (c: Awaited<ReturnType<typeof cam.capture>>, s: BurstShot, n: number) => {
      c.captured.then(() => { s.capturedAt = Date.now(); }, () => {});
      const preview = (c as { preview?: Promise<{ width?: number; height?: number }> }).preview;
      preview?.then(p => {
        s.previewAt = Date.now();
        if (p.width && p.height) s.previewSize = `${p.width}x${p.height}`;
      }, () => {});
      try {
        const bytes = await photoBytes(await c.photo());
        if (!bytes) throw new Error("no bytes");
        const u8 = asBytes(bytes);
        s.arrivedAt = Date.now();
        s.bytes = u8.length;
        s.size = jpegSize(u8);
        last = u8;
        dbg(`burst ${n}: ${s.size}, ${Math.round(u8.length / 1024)} KB, ${s.arrivedAt - s.askedAt} ms${s.previewAt ? `, preview ${s.previewAt - s.askedAt} ms` : ""}`);
        setBurst({ status: "running", done: arrived(), of: count });
      } catch (err) {
        s.error = errText(err);
        failures++;
        dbg(`burst ${n} failed: ${s.error}`);
      } finally {
        await Promise.resolve().then(() => c.release()).catch(() => {});
      }
    };
    const coming: Promise<void>[] = [];
    try {
      for (let n = 1; n <= count && !timedOut && failures < 3; n++) {
        await cam.ready();
        const s: BurstShot = { askedAt: Date.now() };
        shots.push(s);
        try {
          coming.push(collect(await cam.capture({ queue: true }), s, n));
        } catch (err) {
          s.error = errText(err);
          failures++;
          dbg(`burst ${n} not taken: ${s.error}`);
        }
      }
      await Promise.all(coming);
    } catch (err) {
      // ready() rejects once the camera is closed (the time limit), or when the glasses can't take photos.
      if (!timedOut) shots.push({ askedAt: Date.now(), error: errText(err) });
    } finally {
      clearTimeout(limit);
      await cam.close().catch(() => {});
      // Photos still on their way after a time limit: give them a moment, not forever.
      let wait: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.allSettled(coming), new Promise(r => { wait = setTimeout(r, 2_000); })]);
      clearTimeout(wait);
    }
    let text = burstSummary(startedAt, shots, size, count);
    if (timedOut) text = `Stopped after ${Math.round(TIMING.burstMaxMs / 1000)} s. ${text}`;
    step(`Burst test: ${text}`);
    setBurst({ status: "done", text });
    const photo = last;
    if (!photo) return;
    showPhoto(photo, "burst", e);
    if (!usable()) return;
    const answer = await post(photo, "image/jpeg", newScanId());
    if (!answer) return lostFrame();
    await handle(answer, "frame");
  };

  session.ui.on("burst", ({ count, preview }) => {
    if (bursting) return step("A burst test is already running.");
    if (busy) return step("A photo is on its way. Try the burst test again in a moment.");
    const n = Math.max(1, Math.min(BURST_MAX, Math.round(Number(count) || BURST_DEFAULT)));
    bursting = runBurst(n, preview === true)
      .catch(err => {
        step(`Burst test stopped: ${errText(err)}`);
        setBurst({ status: "done", text: `Stopped: ${errText(err)}.` });
      })
      .finally(() => {
        bursting = null;
        // The burst counts as activity, so photos mode doesn't pause right after it.
        activeAt = Date.now();
        push();
      });
    push();
  });

  // ---------- The button ----------

  const scan = async () => {
    busy = true;
    push();
    wake();
    try {
      // A photos-mode photo on its way finishes first.
      if (shot) await shot;
      const fromStream = streaming();
      const e = exposure;
      let photo: unknown;
      try {
        // A stream frame can't be exposed differently; a photo can, after the camera meters (scan mode).
        dbg(`photo: ${fromStream ? "stream frame" : `exposure ${exposureLabel(e)}`}`);
        photo = await session.camera.takePhoto(fromStream
          ? { size, sound: false, timeoutMs: 5_000 }
          : { size, mode: "text", sound: true, timeoutMs: 20_000, ...exposed() });
      } catch {
        return tell(NO_FRAME);
      }
      const bytes = await photoBytes(photo);
      if (!bytes) return tell(NO_FRAME);
      if (!fromStream) {
        const u8 = asBytes(bytes);
        dbg(`photo: ${Math.round(u8.length / 1024)} KB, ${jpegSize(u8)}`);
        showPhoto(u8, "button", e);
      }
      const answer = await post(bytes, "image/jpeg", newScanId());
      if (!answer) return tell(OFFLINE);
      await handle(answer, "button");
    } finally {
      busy = false;
      push();
      // The next photo comes sooner with the camera already on (not while it's streaming). Photos mode keeps it on.
      if (!streaming() && !(photos === "taking" && warm && warmFor === warmKey())) void warmUp();
    }
  };

  session.input.onButtonPress(({ pressType }) => {
    if (pressType === "long") {
      if (scans[0]) quietly(() => session.speaker.speak(scans[0].say, { stopOtherAudio: true }));
      return;
    }
    if (!busy && !bursting) void scan();
  });

  // ---------- The phone screen ----------

  session.ui.onOpen(() => {
    wake();
    push();
    void check();
  });
  session.ui.on("wake", () => wake());
  session.ui.on("connect", async ({ text }) => {
    const t = text.trim();
    const p = pairingCode(t) ?? (isGlassesKey(t) ? { url, key: t } : null);
    if (!p) return session.ui.send("note", { ok: false, text: "That isn't a pairing code." });
    if (p.key === key && p.url === url && connection.status === "ready") {
      return session.ui.send("note", { ok: true, text: `Connected: ${connection.label}.` });
    }
    const o = await pair(p);
    tell(o);
    session.ui.send("note", { ok: o.r.light === "green", text: o.r.say });
  });
  session.ui.on("disconnect", async () => {
    key = null;
    url = DEFAULT_URL;
    connection = { status: "none" };
    stopLive();
    syncPhotos();
    await store.delete("key");
    await store.delete("url");
    push();
  });
  session.ui.on("check", () => void check());
  session.ui.on("live", ({ on }) => {
    stoppedOnScreen = !on;
    restarts = 0;
    if (on && live.status === "error") setLive({ status: "off" });
    syncLive();
  });
  session.ui.on("wifi-setup", () => {
    try {
      session.glasses.requestWifiSetup("The live view needs your glasses on Wi-Fi.").catch(e => dbg("wifi setup failed", String(e)));
    } catch (e) {
      dbg("wifi setup missing", String(e));
    }
  });
  session.ui.on("set-relay", async ({ host }) => {
    const next = cleanRelay(host);
    if (!next && host.trim()) step(`"${host.trim().slice(0, 30)}" isn't an address. Use the laptop's Wi-Fi address, like 192.168.1.20.`);
    const changed = next !== relay;
    relay = next;
    if (relay) await store.set("relay", relay);
    else await store.delete("relay");
    push();
    if (changed) await applySetting(relay ? `Laptop relay set to ${relay}` : "Laptop relay off, streaming through the phone");
  });
  session.ui.on("set-zoom", async ({ zoom: z }) => {
    const next = parseZoom(z);
    const changed = next !== zoom;
    zoom = next;
    await store.set("zoom", String(zoom));
    push();
    if (!changed) return;
    await applySetting(`Zoom set to ${zoom}× (${VIEW_DEGREES[zoom]}°)`);
    // Photos mode sets the camera's view when it (re)starts.
    if (photos === "taking") startPhotos();
  });
  session.ui.on("set-exposure", async ({ exposure: e }) => {
    const next = parseExposure(e);
    if (next === exposure) return;
    exposure = next;
    await store.set("exposure", String(exposure));
    step(exposure === "fast" ? "Photos at a fixed 1/500 s, ISO 200" : exposure ? `Photos ${exposure} stops darker` : "Photos at the camera's own exposure");
    push();
    // Re-arm the warm camera to match (stream frames don't change).
    if (!streaming() && !bursting) void warmUp();
  });
  session.ui.on("set-mode", async ({ mode }) => {
    const next = parseScanMode(mode);
    if (next === scanMode) return;
    scanMode = next;
    await store.set("mode", scanMode);
    if (scanMode === "live") {
      // Back to the live view as it was before photos: it starts again on its own.
      stoppedOnScreen = false;
      restarts = 0;
      if (live.status === "error") live = { status: "off" };
      step("Scanning with the live view");
    } else {
      step("Scanning with photos. The live view is off.");
    }
    syncLive();
    push();
  });
  session.ui.on("set-size", async ({ size: s }) => {
    const next = s === "high" ? "high" : "medium";
    const changed = next !== size;
    size = next;
    await store.set("size", size);
    push();
    if (!changed) return;
    if (scanMode === "photos") step(`Photo size set to ${size === "high" ? "High" : "Medium"}`);
    else await applySetting(`Quality set to ${size === "high" ? "High (1080p)" : "Medium (720p)"}`);
  });

  void check();
});
