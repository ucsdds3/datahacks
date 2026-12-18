/**
 * Messages between the background (glasses) and the phone screen (UI).
 * Both halves import this file; the generic on mentra.send / mentra.on /
 * session.ui.send / session.ui.on checks names and payloads.
 */

import type { Light } from "./answer";

export type PhotoSize = "medium" | "high";

/** Whether the stored key works, as glasses_hello last said. */
export type Connection =
  | { status: "none" }
  | { status: "checking" }
  | { status: "ready"; label: string; event_name: string }
  | { status: "bad_key" | "not_organizer" | "offline" };

export type Scan = { at: number; say: string; light: Light };

export type State = { connection: Connection; busy: boolean; size: PhotoSize; scans: Scan[] };

export interface Channels {
  // UI → background
  "connect": { text: string };
  "disconnect": Record<string, never>;
  "check": Record<string, never>;
  "set-size": { size: PhotoSize };

  // background → UI
  "state": State;
  "note": { ok: boolean; text: string };
}

declare global {
  var mentra: import("@mentra/miniapp/ui").MentraTyped<Channels>;
}
