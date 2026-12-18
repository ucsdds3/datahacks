/**
 * Messages between the background (glasses) and the phone screen (UI).
 * Both halves import this file; the generic on mentra.send / mentra.on /
 * session.ui.send / session.ui.on checks names and payloads.
 */

import type { Light } from "./answer";
import type { Card } from "./card";

export type PhotoSize = "medium" | "high";

/** Whether the stored key works, as glasses_hello last said. */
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
  scans: Scan[];
  live: Live;
  /** The glasses are reading frames themselves (the screen isn't). */
  glassesReading: boolean;
};

export interface Channels {
  // UI → background
  "connect": { text: string };
  "disconnect": Record<string, never>;
  "check": Record<string, never>;
  "set-size": { size: PhotoSize };
  /** A check-in code the screen read in the live stream. */
  "code": { code: string };
  /** Every second while the screen is reading the stream. */
  "heartbeat": { reading: boolean };
  /** The screen's Start / Stop. */
  "live": { on: boolean };

  // background → UI
  "state": State;
  "note": { ok: boolean; text: string };
  /** A new result, once (state.scans has the list). */
  "result": Scan;
}

declare global {
  var mentra: import("@mentra/miniapp/ui").MentraTyped<Channels>;
}
