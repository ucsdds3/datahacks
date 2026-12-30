/**
 * Messages between the background (glasses) and the phone screen (UI).
 * Both halves import this file; the generic on mentra.send / mentra.on /
 * session.ui.send / session.ui.on checks names and payloads.
 */

import type { Light } from "./answer";
import type { Card } from "./card";

export type PhotoSize = "medium" | "high";
/** How far the glasses' camera zooms in (narrows its view) before it sends anything. */
export type Zoom = 1 | 2 | 3;
export const ZOOMS: Zoom[] = [1, 2, 3];
/** A laptop on the same Wi-Fi running MediaMTX ("192.168.1.20" or "host:port"), or "" to go through the phone. */
export const cleanRelay = (v: unknown): string => {
  const t = typeof v === "string" ? v.trim() : "";
  // An IPv4 address or a dotted name (mac.local), with an optional port: not a word like "on".
  return t.length <= 70 && /^(\d{1,3}(\.\d{1,3}){3}|[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+)(:\d{2,5})?$/.test(t) ? t : "";
};
/** MediaMTX's WebRTC addresses on that laptop: the glasses publish to whip, the phone plays whep. */
export const relayUrls = (host: string) => {
  const base = `http://${host}${host.includes(":") ? "" : ":8889"}/glasses`;
  return { whip: `${base}/whip`, whep: `${base}/whep` };
};
export const parseZoom = (v: unknown): Zoom => {
  const n = Number(v);
  return n === 1 || n === 2 ? n : 3;
};
/**
 * How a button photo is exposed, so a phone screen (far brighter than the room the camera meters) doesn't wash out.
 * 0: the camera's own exposure. 2, 4: that many stops darker than it meters (scan mode). "fast": no metering at
 * all, a fixed 1/500 s at ISO 200, about right for a phone screen at full brightness. Photos only: the live stream
 * always exposes itself.
 */
export type Exposure = 0 | 2 | 4 | "fast";
export const EXPOSURES: Exposure[] = [0, 2, 4, "fast"];
export const parseExposure = (v: unknown): Exposure =>
  v === "fast" ? "fast" : v === "2" || v === 2 ? 2 : v === "4" || v === 4 ? 4 : 0;
export const exposureLabel = (e: Exposure) => (e === "fast" ? "1/500" : e ? `−${e}` : "Auto");
/** The fixed shutter for "fast", in nanoseconds (1/500 s), and its ISO. */
export const FAST_SHUTTER_NS = 2_000_000;
export const FAST_ISO = 200;
/**
 * How the glasses look for codes. "live": the live view (960x540 at most, the glasses' cap), read on the phone.
 * "photos": a still photo about every two seconds (1600x1200 over Bluetooth, 2560x1920 over Wi-Fi), read by the
 * server, so passes read from farther away and take the darker exposures.
 */
export type ScanMode = "live" | "photos";
export const parseScanMode = (v: unknown): ScanMode => (v === "photos" ? "photos" : "live");

/** Whether the stored key works, as glasses_hello last said. */
/**
 * The burst test: photos taken back to back with the camera held open, to measure how fast full photos
 * come off the glasses. "running" counts the photos that arrived; "done" keeps the last result's line.
 */
export type Burst =
  | { status: "idle" }
  | { status: "running"; done: number; of: number }
  | { status: "done"; text: string };
export const BURST_DEFAULT = 20;
export const BURST_MAX = 60;

export type Connection =
  | { status: "none" }
  | { status: "checking" }
  | { status: "ready"; label: string; event_name: string }
  | { status: "bad_key" | "not_organizer" | "offline" };

/** `card` is missing on scans kept by version 1.0 of the app. */
export type Scan = { at: number; say: string; light: Light; card?: Card };

/**
 * The glasses' live stream. `url` is its WHEP playback address, there as soon
 * as the stream is set up (playback can take a few more seconds).
 */
export type Live =
  | { status: "off" }
  | { status: "starting"; url?: string }
  | { status: "live"; url: string }
  | { status: "error"; reason: string };

export type State = {
  connection: Connection;
  busy: boolean;
  size: PhotoSize;
  zoom: Zoom;
  exposure: Exposure;
  /** Laptop relay address, "" when the stream goes through the phone. */
  relay: string;
  scans: Scan[];
  live: Live;
  /** The glasses are reading frames themselves (the screen isn't). */
  glassesReading: boolean;
  /** The glasses' own Wi-Fi, which streaming needs. "unknown" on hosts that don't say. */
  wifi: { status: "unknown" | "on" | "off" | "no_link"; name?: string };
  scanMode: ScanMode;
  /** Photos mode: taking them, paused after a quiet spell (the button starts them again), or off (not paired). */
  photos: "taking" | "paused" | "off";
  burst: Burst;
  /** The last few stream steps, shown on screen (the phone can't reach a laptop while on the glasses' hotspot). */
  trail: string[];
};

export interface Channels {
  // UI → background
  "connect": { text: string };
  "disconnect": Record<string, never>;
  "check": Record<string, never>;
  "set-size": { size: PhotoSize };
  "set-zoom": { zoom: Zoom };
  "set-exposure": { exposure: Exposure };
  "set-relay": { host: string };
  "set-mode": { mode: ScanMode };
  /** The Scan tab is in view again: paused photos start again. */
  "wake": Record<string, never>;
  /** Take `count` photos back to back (default 20), with a preview each when `preview` is set, and time them. */
  "burst": { count?: number; preview?: boolean };
  /**
   * A check-in code the screen read in the live stream. With `name`, the code and name were read off the pass's
   * printed text (OCR, after no barcode read): the server checks in only if they're the same person on the roster.
   */
  "code": { code: string; name?: string };
  /** Every second while the screen is reading the stream. */
  "heartbeat": { reading: boolean };
  /** The screen's Start / Stop. */
  "live": { on: boolean };
  /** Open the Mentra app's Wi-Fi setup for the glasses. */
  "wifi-setup": Record<string, never>;

  // background → UI
  "state": State;
  "note": { ok: boolean; text: string };
  /** A new result, once (state.scans has the list). */
  "result": Scan;
  /** The last photo (button, or photos mode; not stream frames), as a JPEG data URL, to see what the exposure did. */
  "photo": { src: string; exposure: Exposure; at: number; from?: "button" | "loop" | "burst" };
}

declare global {
  var mentra: import("@mentra/miniapp/ui").MentraTyped<Channels>;
}
