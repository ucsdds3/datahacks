// The printed-code fallback's parsing and timing (the OCR engine itself is exercised by tools/bench/ocr-bench.sh).
// Run: bun test (in packages/glasses-checkin).
import { expect, test } from "bun:test";
import { parseCodeLine, parseFields, PrintedAgreement, PrintedTimer, readCode, type Line, type Word } from "./printed";

const word = (text: string, x0: number, y0: number, w = text.length * 10, h = 14): Word => ({ text, x0, y0, x1: x0 + w, y1: y0 + h, conf: 90 });

test("readCode takes the code alphabet and fixes the usual mix-ups in the digits", () => {
  expect(readCode("DH27-H042")).toBe("DH27-H042");
  expect(readCode("dh27-hO42")).toBe("DH27-H042");
  expect(readCode("DH27-JI2S")).toBe("DH27-J125");
  expect(readCode("DH27–M007")).toBe("DH27-M007");
  expect(readCode("DH27-X042")).toBeNull();
  expect(readCode("DH27-H04")).toBeNull();
  expect(readCode("Avery")).toBeNull();
});

test("parseFields takes the name from under NAME, up to where TEAM starts", () => {
  const lines: Line[] = [
    { words: [word("NAME", 0, 0), word("TEAM", 300, 0), word("CODE", 520, 0)] },
    { words: [word("Avery", 0, 20), word("Testwell", 60, 20), word("Byte", 300, 20), word("Me", 345, 20), word("DH27-H042", 480, 20)] },
  ];
  expect(parseFields(lines)).toEqual({ name: "Avery Testwell", code: "DH27-H042" });
});

test("parseFields without labels: the words left of the middle on the code's line", () => {
  const lines: Line[] = [{ words: [word("Avery", 10, 20), word("Testwell", 70, 20), word("bony", 330, 20), word("DH27-H042", 500, 20)] }];
  expect(parseFields(lines, 600)).toEqual({ name: "Avery Testwell", code: "DH27-H042" });
  expect(parseFields([{ words: [word("~~", 0, 0)] }], 600)).toEqual({ name: null, code: null });
});

test("parseCodeLine finds a code even when OCR splits it", () => {
  expect(parseCodeLine([{ words: [word("DH27-", 0, 0), word("H042", 60, 0)] }])).toBe("DH27-H042");
  expect(parseCodeLine([{ words: [word("--", 0, 0)] }])).toBeNull();
});

test("PrintedTimer waits 3 s with a pass in view, then about every 0.7 s, one at a time", () => {
  const t = new PrintedTimer(3_000, 700);
  // Frames every 125 ms from `from` to `to`; the times OCR was due (finishing at once unless `busy`).
  const run = (from: number, to: number, seen: boolean, busy = false) => {
    const due: number[] = [];
    for (let at = from; at <= to; at += 125) {
      if (t.frame(at, seen)) {
        due.push(at);
        if (!busy) t.done();
      }
    }
    return due;
  };
  expect(run(0, 2_875, true)).toEqual([]);
  expect(run(3_000, 4_500, true)).toEqual([3_000, 3_750, 4_500]);
  // While one is still running, no second one starts.
  expect(run(4_625, 6_000, true, true)).toEqual([5_250]);
  t.done();
  // Out of view for over a second: the wait starts again.
  expect(run(6_125, 7_500, false)).toEqual([]);
  expect(run(7_625, 10_500, true)).toEqual([]);
  expect(run(10_625, 10_625, true)).toEqual([10_625]);
  // A barcode read resets it too.
  t.reset();
  expect(run(10_750, 13_625, true)).toEqual([]);
});

test("PrintedAgreement wants the same code and nearly the same name from two frames", () => {
  const a = new PrintedAgreement(3_000);
  expect(a.see({ code: "DH27-H042", name: "Avery Testwel" }, 1, 0)).toBeNull();
  expect(a.see({ code: "DH27-H042", name: "Avery Testwel" }, 1, 10)).toBeNull(); // same frame
  expect(a.see({ code: "DH27-H043", name: "Avery Testwell" }, 2, 700)).toBeNull(); // other code
  expect(a.see({ code: "DH27-H042", name: "Avery Testwell" }, 3, 1_400)).toEqual({ code: "DH27-H042", name: "Avery Testwell" });
  expect(a.see({ code: "DH27-H042", name: "Jordan Fakely" }, 4, 1_500)).toBeNull();
  expect(a.see({ code: "DH27-H042", name: "Avery Testwell" }, 5, 1_600)).toBeNull(); // Jordan's read doesn't agree
});
