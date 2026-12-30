/**
 * Tesseract.js (Apache-2.0) for the printed-code fallback, loaded only the first time it's needed (a pass in view
 * for 3 s without a barcode read). Everything ships with the UI, nothing from a CDN:
 *
 * - the worker script and the SIMD + LSTM build of the core (about 3.9 MB; iOS 16.4+ WebKit has wasm SIMD),
 * - the English LSTM model (eng.traineddata.gz, 4.0.0_best_int, about 2.9 MB), copied to dist/ui/tessdata by
 *   build.ts, because Tesseract.js asks for `<langPath>/eng.traineddata.gz` by that exact name.
 *
 * If any of it doesn't load (no Worker in the WebView, an older iPhone without wasm SIMD), the fallback stays off
 * and barcode reading carries on as before.
 */
import workerUrl from "tesseract.js/dist/worker.min.js" with { type: "file" };
import coreUrl from "tesseract.js-core/tesseract-core-simd-lstm.wasm.js" with { type: "file" };
import { createWorker, OEM } from "tesseract.js";
import type { Gray } from "../reader/image";
import type { Ocr } from "../reader/printed";
import { tesseractOcr, type TesseractWorker } from "../reader/tesseract";

const absolute = (url: string) => new URL(url, document.baseURI).href;

export async function loadOcr(): Promise<Ocr> {
  const worker = await createWorker("eng", OEM.LSTM_ONLY, {
    workerPath: absolute(workerUrl),
    corePath: absolute(coreUrl),
    langPath: absolute("./tessdata"),
    cacheMethod: "none",
    gzip: true,
  });
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const toCanvas = (g: Gray) => {
    canvas.width = g.width;
    canvas.height = g.height;
    const img = ctx!.createImageData(g.width, g.height);
    for (let i = 0, j = 0; i < g.data.length; i++, j += 4) {
      img.data[j] = img.data[j + 1] = img.data[j + 2] = g.data[i];
      img.data[j + 3] = 255;
    }
    ctx!.putImageData(img, 0, 0);
    return canvas;
  };
  return tesseractOcr(worker as unknown as TesseractWorker, toCanvas);
}
