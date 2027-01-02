/**
 * Timing for live scanning, shared by the glasses side and the phone screen.
 * No Mentra imports, so `bun test` covers it.
 *
 * The phone screen plays the glasses' live stream and reads QR codes in it.
 * While it does, it says so every second (a heartbeat). When the heartbeats
 * stop (screen closed, stream not playing on the phone), the glasses read
 * frames themselves and send them to the server.
 */

/** A code counts again only after it has been out of view this long. */
export const SAME_CODE_MS = 10_000;
/** How often the phone screen says it's reading the stream. */
export const HEARTBEAT_MS = 1_000;
/** No heartbeat for this long: the glasses read frames themselves. */
export const SCREEN_QUIET_MS = 4_000;
/** Gap between frames the glasses send (about 1.5 a second, one at a time). */
export const FRAME_GAP_MS = 650;
/** After a check-in from a frame, wait this long before the next frame. */
export const PAUSE_AFTER_HIT_MS = 3_000;

/**
 * Codes seen lately. `fresh` is true the first time a code shows up, and again
 * once it has been out of view for `windowMs`. Holding a pass in front of the
 * camera keeps it from counting again.
 */
export class RecentCodes {
  private seen = new Map<string, number>();
  constructor(private readonly windowMs = SAME_CODE_MS) {}

  fresh(code: string, now: number): boolean {
    const last = this.seen.get(code);
    this.seen.set(code, now);
    if (this.seen.size > 200) {
      for (const [c, at] of this.seen) if (now - at > this.windowMs) this.seen.delete(c);
    }
    return last === undefined || now - last > this.windowMs;
  }

  /** Marks a code as just seen (a check-in that came another way). */
  touch(code: string, now: number) {
    this.seen.set(code, now);
  }
}

export type FrameLoop = {
  now: number;
  /** The stream is up (takePhoto then returns its next frame at once). */
  streaming: boolean;
  /** A working key is stored. */
  paired: boolean;
  /** When the phone screen last said it was reading the stream (0: never). */
  lastBeat: number;
  /** A photo or a check-in is already on its way. */
  busy: boolean;
  /** No frames before this (just after a check-in). */
  pausedUntil: number;
};

/** Whether the glasses should send the next frame themselves. */
export function glassesShouldRead(s: FrameLoop): boolean {
  return s.streaming && s.paired && !s.busy && s.now >= s.pausedUntil && s.now - s.lastBeat > SCREEN_QUIET_MS;
}
