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
 * Pairing: show the glasses the pairing code from the console (Day of →
 * Glasses), or paste it on the phone. The key and the function's address are
 * kept in session.storage.
 */

import { registerMiniapp } from "@mentra/miniapp/background";
import { deskCode, isGlassesKey, pairingCode } from "../../../../supabase/functions/glasses-checkin/scan";
import { NO_CONNECTION, NO_PHOTO, connected, result, type Answer, type Result } from "../shared/answer";
import { NO_CONNECTION_CARD, NO_PHOTO_CARD, cardFor, connectedCard, type Card } from "../shared/card";
import { FRAME_GAP_MS, PAUSE_AFTER_HIT_MS, RecentCodes, SCREEN_QUIET_MS, glassesShouldRead } from "../shared/live";
import type { Channels, Connection, Live, PhotoSize, Scan, State } from "../shared/channels";

/** Production. A pairing code replaces it with the address it carries. */
const DEFAULT_URL = "https://yrxjhrrphhbmqejresvy.supabase.co/functions/v1/glasses-checkin";
const KEEP_SCANS = 30;

/**
 * WHIP: sub-second playback on the phone. 720p at 15 fps is sharp enough for a
 * pass at arm's length; about 550 MB of mobile data an hour.
 */
const STREAM = {
  ingest: "whip",
  video: { width: 1280, height: 720, bitrate: 1_200_000, fps: 15 },
  sound: false,
  captureAudio: false,
} as const;
/** Hosts that never say "webrtc_ready": count the stream as live after this. */
const ASSUME_LIVE_MS = 8_000;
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
function whyNoStream(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  const tag = typeof code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(code) ? ` (${code})` : "";
  return `The live view didn't start${tag}. The phone needs mobile data on.`;
}

registerMiniapp<Channels>(async session => {
  const store = session.storage;
  let url = (await store.get("url")) ?? DEFAULT_URL;
  let key = await store.get("key");
  let size: PhotoSize = (await store.get("size")) === "high" ? "high" : "medium";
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
  const recent = new RecentCodes();

  const state = (): State => ({ connection, busy: busy || pending > 0, size, scans, live, glassesReading });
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
  const wanted = () => usable() && !stoppedOnScreen;

  const startLive = async () => {
    if (!wanted() || starting || streamId) return;
    starting = true;
    setLive({ status: "starting" });
    try {
      const s = await session.stream.startStream(STREAM);
      if (!wanted()) {
        quietly(() => session.stream.stop(s.streamId));
        setLive({ status: "off" });
        return;
      }
      streamId = s.streamId;
      if (!s.webrtcUrl) {
        setLive({ status: "error", reason: "The live view has no playback address. Update the Mentra app." });
        return;
      }
      setLive({ status: "starting", url: s.webrtcUrl });
      const playUrl = s.webrtcUrl;
      assumeLive = setTimeout(() => {
        if (live.status === "starting" && streamId === s.streamId) setLive({ status: "live", url: playUrl });
      }, ASSUME_LIVE_MS);
    } catch (error) {
      setLive({ status: "error", reason: whyNoStream(error) });
    } finally {
      starting = false;
    }
  };

  const stopLive = () => {
    const id = streamId;
    streamId = null;
    if (live.status !== "off") setLive({ status: "off" });
    if (id) quietly(() => session.stream.stop(id));
  };

  /** Stream when paired and not stopped on the screen. */
  const syncLive = () => (wanted() ? void startLive() : stopLive());

  /** The stream ended on its own: start it again, a few times. */
  const restart = () => {
    streamId = null;
    if (!wanted()) return setLive({ status: "off" });
    if (restarts >= MAX_RESTARTS) {
      return setLive({ status: "error", reason: "The live view keeps stopping. Check the phone's mobile data, then press Start." });
    }
    restarts++;
    setLive({ status: "starting" });
    setTimeout(() => void startLive(), 1_500 * restarts);
  };

  session.stream.onStatus(s => {
    if (!streamId || (s.streamId && s.streamId !== streamId)) return;
    if ((s.source === "coordinator" && s.status === "error") || s.terminal === true) return restart();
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
    if (streamId) quietly(() => session.stream.stop(streamId!));
  });

  // ---------- Connection ----------

  const check = async () => {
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
    if (a.status === "no_code" || a.status === "not_a_code") {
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
    }
    if (from === "frame") pausedUntil = now + PAUSE_AFTER_HIT_MS;
    // The function answered, so a check that failed for a moment can be done again.
    if (connection.status === "offline") void check();
    tell(outcome(a));
  };

  // ---------- Codes the screen read ----------

  session.ui.on("code", async ({ code: text }) => {
    const code = deskCode(text);
    if (!code || !usable() || !recent.fresh(code, Date.now())) return;
    pending++;
    push();
    try {
      const answer = await post(JSON.stringify({ code }), "application/json", newScanId());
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
        photo = await session.camera.takePhoto({ size: "medium", sound: false, timeoutMs: 4_000 });
      } catch {
        pausedUntil = Date.now() + 2_000;
        return;
      }
      const bytes = await photoBytes(photo);
      if (!bytes) return;
      const answer = await post(bytes, "image/jpeg", newScanId());
      if (!answer) {
        pausedUntil = Date.now() + 3_000;
        if (Date.now() - saidOfflineAt > OFFLINE_SAY_MS) {
          saidOfflineAt = Date.now();
          tell(OFFLINE);
        }
        return;
      }
      await handle(answer, "frame");
    } finally {
      busy = false;
    }
  };

  // ---------- The button ----------

  const scan = async () => {
    busy = true;
    push();
    const fromStream = streaming();
    try {
      let photo: unknown;
      try {
        photo = await session.camera.takePhoto(fromStream
          ? { size: "medium", sound: false, timeoutMs: 5_000 }
          : { size, mode: "text", sound: true, timeoutMs: 20_000 });
      } catch {
        return tell(NO_FRAME);
      }
      const bytes = await photoBytes(photo);
      if (!bytes) return tell(NO_FRAME);
      const answer = await post(bytes, "image/jpeg", newScanId());
      if (!answer) return tell(OFFLINE);
      await handle(answer, "button");
    } finally {
      busy = false;
      push();
      // The next photo comes sooner with the camera already on (not while it's streaming).
      if (!streaming()) quietly(() => session.camera.warmUp({ size, mode: "text", durationMs: 60_000 }));
    }
  };

  session.input.onButtonPress(({ pressType }) => {
    if (pressType === "long") {
      if (scans[0]) quietly(() => session.speaker.speak(scans[0].say, { stopOtherAudio: true }));
      return;
    }
    if (!busy) void scan();
  });

  // ---------- The phone screen ----------

  session.ui.onOpen(() => {
    push();
    void check();
  });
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
  session.ui.on("set-size", async ({ size: s }) => {
    size = s === "high" ? "high" : "medium";
    await store.set("size", size);
    push();
  });

  void check();
});
