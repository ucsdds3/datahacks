/**
 * Tesseract.js as the OCR engine for the printed-code fallback, for any host: the phone passes a canvas, the
 * benchmark a PNG. Only the setup differs (src/ui/ocr.ts, tools/bench/ocr.ts); the settings are here.
 *
 * - "fields" (NAME / CODE rows): one block of text (PSM 6), any characters.
 * - "code" (the line under the QR): one line (PSM 7), only the code's characters, which is most of the gain of a
 *   constrained reader: Tesseract can't turn a 0 into an O when O isn't allowed.
 */
import type { Line } from "./printed";

/** The parts of Tesseract.js's worker this uses. */
export type TesseractWorker = {
  setParameters: (p: Record<string, string>) => Promise<unknown>;
  recognize: (image: never, options?: object, output?: { blocks: boolean; text: boolean }) => Promise<{ data: TesseractPage }>;
};
type TesseractPage = {
  blocks: { paragraphs: { lines: { words: { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[] }[] | null;
};

export const CODE_CHARS = "DH27-MJ0123456789";
export const PARAMS = {
  fields: { tessedit_pageseg_mode: "6", tessedit_char_whitelist: "" },
  code: { tessedit_pageseg_mode: "7", tessedit_char_whitelist: CODE_CHARS },
} as const;

export function linesOf(page: TesseractPage): Line[] {
  const out: Line[] = [];
  for (const b of page.blocks ?? [])
    for (const p of b.paragraphs)
      for (const l of p.lines)
        out.push({ words: l.words.map(w => ({ text: w.text, conf: w.confidence, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 })) });
  return out;
}

/** Wraps a worker: switches its settings only when the mode changes, and returns lines of words. */
export function tesseractOcr<I>(worker: TesseractWorker, toImage: (g: import("./image").Gray) => I | Promise<I>) {
  let mode: "fields" | "code" | null = null;
  return async (g: import("./image").Gray, m: "fields" | "code"): Promise<Line[]> => {
    if (m !== mode) {
      await worker.setParameters({ ...PARAMS[m] });
      mode = m;
    }
    const { data } = await worker.recognize((await toImage(g)) as never, {}, { blocks: true, text: false });
    return linesOf(data);
  };
}
