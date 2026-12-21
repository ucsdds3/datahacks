/**
 * ZXing (zxing-cpp built to WebAssembly), the second reader beside jsQR. In a test with simulated 960x540 frames of
 * an overexposed pass at about 2 ft (2.2 to 2.6 pixels per square, dark squares lifted to 170 to 200 of 255), it read
 * three that jsQR missed (Mohak, 2026-12-20: passes at high brightness). Neither reads a code under a strong glare
 * stripe: the squares there are clipped to white. The .wasm file is served with the UI, not fetched from a CDN.
 */
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm" with { type: "file" };
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";

export type ZxingRead = (image: ImageData) => Promise<string | null>;

export async function loadZxing(): Promise<ZxingRead> {
  await prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) },
    fireImmediately: true,
  });
  return async (image) => {
    // Aztec too: in a simulation (2026-12-21) a 15x15 Aztec drawn across the same width as our 21x21 QR read from
    // farther away and on brighter screens. Being tried on test passes; jsQR reads QR only.
    const results = await readBarcodes(image, { formats: ["QRCode", "Aztec"], tryHarder: true, maxNumberOfSymbols: 1 });
    return results.find((r) => r.isValid)?.text || null;
  };
}
