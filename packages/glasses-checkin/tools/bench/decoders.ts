/** zxing-wasm and jsQR for the benchmark, in Bun (the phone loads the same zxing_reader.wasm from the UI bundle). */
import jsQR from "jsqr";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { toRgba, type Gray } from "../../src/reader/image";
import type { Decoders, ZxingOptions } from "../../src/reader/pipeline";
import { zxingOptions } from "../../src/reader/zxing-options";

export async function benchDecoders(): Promise<Decoders & { zxingRgba: (img: { data: Uint8ClampedArray; width: number; height: number }) => Promise<string | null> }> {
  const path = Bun.resolveSync("zxing-wasm/reader/zxing_reader.wasm", import.meta.dir);
  const wasmBinary = await Bun.file(path).arrayBuffer();
  await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
  return {
    zxing: async (img: Gray, o: ZxingOptions) => {
      const r = await readBarcodes({ data: toRgba(img), width: img.width, height: img.height }, zxingOptions(o));
      return r.find(x => x.isValid)?.text || null;
    },
    jsqr: (img: Gray) => jsQR(toRgba(img), img.width, img.height, { inversionAttempts: "dontInvert" })?.data || null,
    // The old reader's call, unchanged: QR and Aztec, tryHarder, one symbol.
    zxingRgba: async img => {
      const r = await readBarcodes(img, { formats: ["QRCode", "Aztec"], tryHarder: true, maxNumberOfSymbols: 1 });
      return r.find(x => x.isValid)?.text || null;
    },
  };
}
