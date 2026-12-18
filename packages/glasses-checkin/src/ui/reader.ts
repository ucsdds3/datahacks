/**
 * Reads QR codes in the live view's frames, like the check-in desk's scanner:
 * the phone's own BarcodeDetector where the WebView has one (Android), jsQR
 * otherwise (iPhone). The whole frame is read, not just the box in the middle.
 */

import jsQR from "jsqr";

/** Frames over this size are scaled down first (the stream is 1280×720). */
const MAX_SIDE = 1280;

export type QrReader = { engine: "native" | "jsqr"; read: (video: HTMLVideoElement) => Promise<string | null> };

type Detector = { detect: (source: HTMLVideoElement) => Promise<{ rawValue?: string }[]> };
type DetectorClass = {
  new (options: { formats: string[] }): Detector;
  getSupportedFormats: () => Promise<string[]>;
};

async function nativeReader(): Promise<QrReader | null> {
  const Detector = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (!Detector) return null;
  try {
    if (!(await Detector.getSupportedFormats()).includes("qr_code")) return null;
    const detector = new Detector({ formats: ["qr_code"] });
    return {
      engine: "native",
      read: async video => (await detector.detect(video)).find(c => c.rawValue)?.rawValue ?? null,
    };
  } catch {
    return null;
  }
}

export function jsqrReader(): QrReader {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  return {
    engine: "jsqr",
    read: async video => {
      if (!ctx || !video.videoWidth) return null;
      const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.round(video.videoWidth * scale);
      const h = Math.round(video.videoHeight * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.drawImage(video, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      return jsQR(data, w, h, { inversionAttempts: "dontInvert" })?.data || null;
    },
  };
}

/** The phone's detector if it reads QR codes, jsQR otherwise. */
export async function makeReader(): Promise<QrReader> {
  return (await nativeReader()) ?? jsqrReader();
}
