/**
 * zxing-cpp reader options for each kind of attempt. Shared by the phone (src/ui/zxing.ts) and the benchmark.
 *
 * - On a rectified box: no rotation, inversion or downscaling (it's upright, dark-on-light and small already), so
 *   each call is cheap; tryHarder stays on. The binarizer is chosen per attempt: LocalAverage (zxing's hybrid,
 *   a local mean threshold) by default, GlobalHistogram after a gamma curve, FixedThreshold for a picture that's
 *   already black and white (Sauvola).
 * - On a whole frame: the settings the reader used before (tryHarder, rotation, inversion, downscaling).
 */
import type { ReaderOptions } from "zxing-wasm/reader";
import type { ZxingOptions } from "./pipeline";

export function zxingOptions(o: ZxingOptions): ReaderOptions {
  if (o.whole) return { formats: ["QRCode", "Aztec"], tryHarder: true, maxNumberOfSymbols: 1 };
  return {
    formats: ["QRCode", "Aztec"],
    tryHarder: true,
    tryRotate: false,
    tryInvert: false,
    tryDownscale: false,
    tryDenoise: o.tryDenoise ?? false,
    binarizer: o.binarizer ?? "LocalAverage",
    maxNumberOfSymbols: 1,
  };
}
