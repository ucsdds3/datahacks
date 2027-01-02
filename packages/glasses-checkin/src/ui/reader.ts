/**
 * Reads check-in codes in the live view's frames.
 *
 * - **iPhone (no BarcodeDetector):** the pipeline in src/reader: find the pass's white barcode box, rectify and
 *   enlarge it, and try a few deterministic enhancements with ZXing (and jsQR) within a time budget per frame. See
 *   src/reader/pipeline.ts, and tools/bench for how it compares with the reader it replaced.
 * - **Android:** the phone's own BarcodeDetector when it reads QR codes, like the check-in desk.
 * - **jsQR alone** if ZXing doesn't load.
 *
 * Every engine reports a code only once two frames read the same value (src/reader/agree.ts). And when a pass has
 * been in view for 3 s without a barcode read, the printed code and name are read with OCR (src/reader/printed.ts)
 * and sent together; the server checks them in only if both belong to the same person.
 */
import jsQR from "jsqr";
import { Agreement } from "../reader/agree";
import { stretch, toGray, toRgba, crop, gamma, type Gray } from "../reader/image";
import { Pipeline, stretchCode, type Attempt, type Decoders } from "../reader/pipeline";
import { PrintedAgreement, PrintedTimer, readPrinted, type Ocr, type Printed } from "../reader/printed";

/** A code read from a barcode, or a code and name read off the printed pass. */
export type Read = { text: string } | { printed: Printed };
export type QrReader = { engine: "native" | "jsqr" | "zxing"; read: (video: HTMLVideoElement) => Promise<Read | null> };

const jsqr = (g: Gray) => jsQR(toRgba(g), g.width, g.height, { inversionAttempts: "dontInvert" })?.data || null;

/** Draws the current video frame and returns it in gray, at the video's own size. */
function frameGrabber() {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  return (video: HTMLVideoElement): Gray | null => {
    if (!ctx || !video.videoWidth) return null;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    return toGray(ctx.getImageData(0, 0, w, h).data, w, h);
  };
}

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
    const agree = new Agreement();
    let frame = 0;
    return {
      engine: "native",
      read: async video => {
        const text = (await detector.detect(video)).find(c => c.rawValue)?.rawValue ?? null;
        const agreed = text ? agree.see(text, frame++, performance.now()) : null;
        return agreed ? { text: agreed } : null;
      },
    };
  } catch {
    return null;
  }
}

/** The jsQR-only attempts, for when ZXing doesn't load. */
const JSQR_BOX: Attempt[] = [
  { name: "jsqr stretch", run: g => jsqr(stretchCode(g)) },
  { name: "jsqr gamma 3", run: g => jsqr(stretchCode(gamma(g, 3))) },
];
const JSQR_FRAME: Attempt[] = [
  { name: "jsqr middle", run: g => jsqr(stretch(crop(g, g.width / 4, g.height / 4, g.width / 2, g.height / 2, 1.5))) },
  { name: "jsqr whole", run: g => jsqr(g) },
];

/**
 * The pipeline reader with two-frame agreement and the OCR fallback. `loadOcr` is called the first time the
 * fallback is due; if it fails, the fallback stays off.
 */
export function pipelineReader(decoders: Decoders, engine: "zxing" | "jsqr", loadOcr?: () => Promise<Ocr>): QrReader {
  const grab = frameGrabber();
  const pipeline =
    engine === "zxing" ? new Pipeline(decoders, { budgetMs: 60 }) : new Pipeline(decoders, { budgetMs: 60, boxAttempts: JSQR_BOX, frameAttempts: JSQR_FRAME });
  // On a bright iPhone screen only about one frame in seven reads, so two good ones can be a few seconds apart.
  const agree = new Agreement(5_000);
  const printedAgree = new PrintedAgreement();
  const timer = new PrintedTimer();
  let frame = 0;
  let ocr: Promise<Ocr | null> | null = null;
  let printed: Printed | null = null;
  return {
    engine,
    read: async video => {
      if (printed) {
        const p = printed;
        printed = null;
        return { printed: p };
      }
      const g = grab(video);
      if (!g) return null;
      const now = performance.now();
      const id = frame++;
      const r = await pipeline.read(g);
      if (r.text) {
        timer.reset();
        const agreed = agree.see(r.text, id, now);
        if (agreed) {
          printed = null; // a printed read still on its way is beaten by the barcode
          return { text: agreed };
        }
      }
      // The printed fallback: runs beside the reading (OCR takes longer than a frame), its result comes back on a
      // later read.
      if (loadOcr && timer.frame(now, r.boxes.length > 0)) {
        const box = r.boxes[0];
        ocr ??= loadOcr().catch(e => {
          console.log("[dh] ui: OCR didn't load:", String((e as Error)?.message ?? e).slice(0, 80));
          return null;
        });
        void ocr
          .then(async engine => {
            if (!engine) return;
            const p = await readPrinted(g, box, engine);
            const agreed = p ? printedAgree.see(p, id, performance.now()) : null;
            if (agreed) printed = agreed;
          })
          .catch(() => {})
          .finally(() => timer.done());
      }
      return null;
    },
  };
}

const ZXING_LOAD_MS = 8_000;

export function jsqrReader(): QrReader {
  return pipelineReader({ zxing: async () => null, jsqr }, "jsqr");
}

/** The phone's detector if it reads QR codes; otherwise the pipeline with ZXing, or with jsQR alone if ZXing doesn't load. */
export async function makeReader(): Promise<QrReader> {
  const native = await nativeReader();
  if (native) return native;
  const loadOcr = () => import("./ocr").then(m => m.loadOcr());
  try {
    const { loadZxing } = await import("./zxing");
    const zxing = await Promise.race([loadZxing(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), ZXING_LOAD_MS))]);
    console.log("[dh] ui: reader pipeline (zxing + jsqr), OCR fallback");
    return pipelineReader({ zxing, jsqr }, "zxing", loadOcr);
  } catch (e) {
    console.log("[dh] ui: reader jsqr (zxing didn't load:", String((e as Error)?.message ?? e).slice(0, 80) + ")");
    return pipelineReader({ zxing: async () => null, jsqr }, "jsqr", loadOcr);
  }
}
