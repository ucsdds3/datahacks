/**
 * Tesseract.js for the benchmark, with the same language file and settings the phone uses. Runs under Node (Bun's
 * worker threads don't start Tesseract's worker): tools/bench/ocr-bench.sh bundles the benchmark for Node first.
 */
import { createCanvas } from "@napi-rs/canvas";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { createWorker, OEM } from "tesseract.js";
import { toRgba, type Gray } from "../../src/reader/image";
import type { Ocr } from "../../src/reader/printed";
import { tesseractOcr, type TesseractWorker } from "../../src/reader/tesseract";

export async function benchOcr(): Promise<Ocr & { stop: () => Promise<unknown> }> {
  const require = createRequire(import.meta.url);
  const langPath = dirname(require.resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"));
  const worker = await createWorker("eng", OEM.LSTM_ONLY, { langPath, cacheMethod: "none", gzip: true });
  const png = async (g: Gray) => {
    const c = createCanvas(g.width, g.height);
    const ctx = c.getContext("2d");
    const id = ctx.createImageData(g.width, g.height);
    id.data.set(toRgba(g));
    ctx.putImageData(id, 0, 0);
    return Buffer.from(await c.encode("png"));
  };
  const ocr = tesseractOcr(worker as unknown as TesseractWorker, png);
  return Object.assign(ocr, { stop: () => worker.terminate() });
}
