/**
 * Sounds and vibration, the same as the check-in desk's (DS3-DataHacks-Check-in,
 * src/feedback.js), plus a quiet tick the moment a code is read:
 *
 *   read      tick 1500 Hz (35 ms)                      no vibration
 *   success   rising chirp 880 → 1320 Hz (2 × 70 ms)   vibrate 30
 *   warning   two flat blips at 660 Hz (already in)    vibrate [40, 60, 40]
 *   error     low 220 Hz square buzz (180 ms)          vibrate [120, 60, 120]
 *
 * Web Audio, no files. Phones only let a page make sound after a tap, so the
 * first tap anywhere turns sound on.
 */

const MUTE_KEY = "datahacks-glasses:muted";
export type Sound = "read" | "success" | "warning" | "error";

let ctx: AudioContext | null = null;
let muted = (() => {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
})();

export const isMuted = () => muted;
export const audioReady = () => !!ctx && ctx.state === "running";

export function setMuted(value: boolean) {
  muted = value;
  try {
    localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {
    // private mode
  }
  if (!muted) unlockAudio();
}

/** Call from a tap. */
export function unlockAudio() {
  const AC = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return;
  try {
    ctx ??= new AC();
    if (ctx.state === "suspended") void ctx.resume();
    // A silent blip finishes the unlock on older iPhones.
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, 22050);
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // no audio here
  }
}

const GESTURES = ["pointerdown", "keydown", "touchend"] as const;
function onFirstGesture() {
  unlockAudio();
  if (audioReady()) GESTURES.forEach(t => document.removeEventListener(t, onFirstGesture, true));
}
GESTURES.forEach(t => document.addEventListener(t, onFirstGesture, true));

function tone(freq: number, start: number, duration: number, { type = "sine" as OscillatorType, gain = 0.16 } = {}) {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.exponentialRampToValueAtTime(gain, start + 0.008);
  amp.gain.setValueAtTime(gain, start + duration - 0.02);
  amp.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(amp).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.02);
}

function play(kind: Sound) {
  if (muted || !ctx || ctx.state !== "running") return;
  const t = ctx.currentTime + 0.01;
  if (kind === "read") {
    tone(1500, t, 0.035, { gain: 0.07 });
  } else if (kind === "success") {
    tone(880, t, 0.07);
    tone(1320, t + 0.08, 0.07);
  } else if (kind === "warning") {
    tone(660, t, 0.07, { type: "triangle", gain: 0.2 });
    tone(660, t + 0.13, 0.07, { type: "triangle", gain: 0.2 });
  } else {
    tone(220, t, 0.18, { type: "square", gain: 0.07 });
  }
}

const PATTERNS: Partial<Record<Sound, number | number[]>> = { success: 30, warning: [40, 60, 40], error: [120, 60, 120] };

export function feedback(kind: Sound) {
  play(kind);
  const pattern = PATTERNS[kind];
  try {
    if (pattern && typeof navigator.vibrate === "function") navigator.vibrate(pattern);
  } catch {
    // no vibration here
  }
}
