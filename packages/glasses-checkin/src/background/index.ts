/**
 * Glasses side. Press the button: the glasses take a photo, send it to the
 * glasses-checkin function (supabase/functions/glasses-checkin), and say what
 * happened (with the light: green checked in, orange look again, red no).
 * Hold the button: say the last result again.
 *
 * Pairing: look at the pairing code from the console (Day of → Glasses) and
 * press the button, or paste the code on the phone. The key and the function's
 * address are kept in session.storage.
 */

import { registerMiniapp } from "@mentra/miniapp/background";
import { isGlassesKey, pairingCode } from "../../../../supabase/functions/glasses-checkin/scan";
import { NO_CONNECTION, NO_PHOTO, connected, result, type Answer, type Result } from "../shared/answer";
import type { Channels, Connection, PhotoSize, Scan, State } from "../shared/channels";

/** Production. A pairing code replaces it with the address it carries. */
const DEFAULT_URL = "https://yrxjhrrphhbmqejresvy.supabase.co/functions/v1/glasses-checkin";
const KEEP_SCANS = 30;

type Pairing = { url: string; key: string };
type Hello = Answer & { status?: string; url?: string; key?: string };

/** Ask the function whether a key works. */
async function hello(url: string, key: string): Promise<Connection> {
  try {
    const res = await fetch(url, { headers: { "x-glasses-key": key } });
    const a = (await res.json()) as Hello;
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

/** A new id per photo; a retry of the same photo sends the same one. */
const newScanId = () => `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

registerMiniapp<Channels>(async session => {
  const store = session.storage;
  let url = (await store.get("url")) ?? DEFAULT_URL;
  let key = await store.get("key");
  let size: PhotoSize = (await store.get("size")) === "high" ? "high" : "medium";
  let scans = parseScans(await store.get("scans"));
  let connection: Connection = isGlassesKey(key) ? { status: "checking" } : { status: "none" };
  let busy = false;

  const state = (): State => ({ connection, busy, size, scans });
  const push = () => session.ui.send("state", state());
  // The light and the speaker are extras: a pair without them still checks people in.
  const quietly = (work: () => Promise<unknown>) => {
    try {
      work().catch(() => {});
    } catch {
      // not on these glasses
    }
  };

  const tell = (r: Result) => {
    scans = [{ at: Date.now(), ...r }, ...scans].slice(0, KEEP_SCANS);
    void store.set("scans", JSON.stringify(scans));
    push();
    quietly(() => r.light === "green"
      ? session.led.solid("green", 1500)
      : session.led.blink(r.light, 200, 150, r.light === "red" ? 3 : 2));
    quietly(() => session.speaker.speak(r.say, { stopOtherAudio: true }));
  };

  const check = async () => {
    if (!isGlassesKey(key)) {
      connection = { status: "none" };
    } else {
      connection = { status: "checking" };
      push();
      connection = await hello(url, key);
    }
    push();
    return connection;
  };

  /** Keeps the new key only if it works, so a stray code can't disconnect working glasses. */
  const pair = async (p: Pairing): Promise<Result> => {
    const c = await hello(p.url, p.key);
    if (c.status === "offline") return NO_CONNECTION;
    if (c.status !== "ready") return result({ status: c.status });
    url = p.url;
    key = p.key;
    connection = c;
    await store.set("url", url);
    await store.set("key", key);
    push();
    return connected(c.label);
  };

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

  /** Sends the photo; once more with the same scan id if the answer is lost. */
  const send = async (body: ArrayBuffer | Uint8Array, scanId: string): Promise<Hello | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "image/jpeg", "x-scan-id": scanId, ...(key ? { "x-glasses-key": key } : {}) },
          body: body as BodyInit, // the background's fetch takes typed arrays (Mentra docs)
        });
        if (res.status >= 500 && attempt === 0) continue;
        return (await res.json()) as Hello;
      } catch {
        // try again
      }
    }
    return null;
  };

  const scan = async () => {
    busy = true;
    push();
    try {
      let photo: unknown;
      try {
        photo = await session.camera.takePhoto({ size, mode: "text", sound: true, timeoutMs: 20_000 });
      } catch {
        return tell(NO_PHOTO);
      }
      const bytes = await photoBytes(photo);
      if (!bytes) return tell(NO_PHOTO);
      const answer = await send(bytes, newScanId());
      if (!answer) return tell(NO_CONNECTION);
      if (answer.status === "pair") {
        const p = pairingCode(`${answer.url}#${answer.key}`);
        return tell(p ? await pair(p) : result({}));
      }
      return tell(result(answer));
    } finally {
      busy = false;
      push();
      // The next photo comes sooner with the camera already on.
      quietly(() => session.camera.warmUp({ size, mode: "text", durationMs: 60_000 }));
    }
  };

  session.input.onButtonPress(({ pressType }) => {
    if (pressType === "long") {
      if (scans[0]) quietly(() => session.speaker.speak(scans[0].say, { stopOtherAudio: true }));
      return;
    }
    if (!busy) void scan();
  });

  session.ui.onOpen(() => {
    push();
    void check();
  });
  session.ui.on("connect", async ({ text }) => {
    const t = text.trim();
    const p = pairingCode(t) ?? (isGlassesKey(t) ? { url, key: t } : null);
    if (!p) return session.ui.send("note", { ok: false, text: "That isn't a pairing code." });
    const r = await pair(p);
    session.ui.send("note", { ok: r.light === "green", text: r.say });
  });
  session.ui.on("disconnect", async () => {
    key = null;
    url = DEFAULT_URL;
    connection = { status: "none" };
    await store.delete("key");
    await store.delete("url");
    push();
  });
  session.ui.on("check", () => void check());
  session.ui.on("set-size", async ({ size: s }) => {
    size = s === "high" ? "high" : "medium";
    await store.set("size", size);
    push();
  });

  void check();
});
