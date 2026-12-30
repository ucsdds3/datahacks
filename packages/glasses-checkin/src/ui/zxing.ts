/**
 * ZXing (zxing-cpp built to WebAssembly, zxing-wasm, MIT; zxing-cpp is Apache-2.0), the main decoder. The pipeline
 * (src/reader/pipeline.ts) hands it gray pictures: rectified, enlarged barcode boxes with different enhancements,
 * or the whole frame. Reader options per kind of picture are in src/reader/zxing-options.ts. The .wasm file is
 * served with the UI, not fetched from a CDN.
 */
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm" with { type: "file" };
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { toRgba, type Gray } from "../reader/image";
import type { ZxingOptions } from "../reader/pipeline";
import { zxingOptions } from "../reader/zxing-options";

export type ZxingRead = (image: Gray, opts: ZxingOptions) => Promise<string | null>;

export async function loadZxing(): Promise<ZxingRead> {
  await prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) },
    fireImmediately: true,
  });
  return async (image, opts) => {
    // QR, and Aztec too: being tried on test passes (TESTING.md, "Aztec vs QR").
    const results = await readBarcodes(new ImageData(toRgba(image), image.width, image.height), zxingOptions(opts));
    return results.find((r) => r.isValid)?.text || null;
  };
}
