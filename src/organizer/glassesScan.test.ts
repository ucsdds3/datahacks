import jsQR from "jsqr";
import qrcode from "qrcode-generator";
import { describe, expect, it, vi } from "vitest";
import {
  brightPartsOnly, deskCode, editDistance, findQr, halve, isGlassesKey, isScanId, middle, nameMatches, pairingCode, type QrReader, type Rgba,
} from "../../supabase/functions/glasses-checkin/scan";

/** A gray picture with a QR code of `text` drawn at `cell` px a module, `left`/`top` from the corner. */
function picture(text: string, { width = 640, height = 480, cell = 6, left = 200, top = 120, dark = 0, light = 255, background = 150 } = {}): Rgba {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const data = new Uint8ClampedArray(width * height * 4).fill(background);
  const quiet = 4 * cell;
  for (let y = top - quiet; y < top + n * cell + quiet; y++) {
    for (let x = left - quiet; x < left + n * cell + quiet; x++) {
      const mx = Math.floor((x - left) / cell), my = Math.floor((y - top) / cell);
      const on = mx >= 0 && my >= 0 && mx < n && my < n && qr.isDark(my, mx);
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = on ? dark : light;
    }
  }
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { data, width, height };
}

const KEY = "dhg_" + "0123456789abcdef".repeat(4);
const URL_ = "https://yrxjhrrphhbmqejresvy.supabase.co/functions/v1/glasses-checkin";

describe("deskCode", () => {
  it("reads a check-in code the way the desk types it", () => {
    expect(deskCode(" dh27-ab-3f9a2c\n")).toBe("DH27-AB-3F9A2C");
    expect(deskCode(" dh27-h012\n")).toBe("DH27-H012");
    expect(deskCode("DH27-B004")).toBe("DH27-B004");
  });

  it("turns down any other QR code", () => {
    for (const text of ["", "hello", "https://datahacks.ds3ucsd.com", "DH27 H012", "DH27-H012-X", "DH27-AB-3F9A2C-1234", `${URL_}#${KEY}`]) {
      expect(deskCode(text)).toBeNull();
    }
  });
});

describe("pairingCode", () => {
  it("takes the function address and the key", () => {
    expect(pairingCode(`${URL_}#${KEY}`)).toEqual({ url: URL_, key: KEY });
  });

  it("takes the site's own Supabase address too", () => {
    const own = "https://auth.ds3atucsd.com/functions/v1/glasses-checkin";
    expect(pairingCode(`${own}#${KEY}`)).toEqual({ url: own, key: KEY });
  });

  it("only sends photos to a Supabase glasses-checkin function", () => {
    for (const text of [
      `https://evil.example.com/functions/v1/glasses-checkin#${KEY}`,
      `http://yrxjhrrphhbmqejresvy.supabase.co/functions/v1/glasses-checkin#${KEY}`,
      `https://yrxjhrrphhbmqejresvy.supabase.co/functions/v1/send-email#${KEY}`,
      `https://yrxjhrrphhbmqejresvy.supabase.co.evil.com/functions/v1/glasses-checkin#${KEY}`,
      `https://auth.ds3atucsd.com.evil.com/functions/v1/glasses-checkin#${KEY}`,
      `https://xauth.ds3atucsd.com/functions/v1/glasses-checkin#${KEY}`,
      `${URL_}#dhg_short`,
      URL_,
    ]) {
      expect(pairingCode(text)).toBeNull();
    }
  });
});

describe("keys and scan ids", () => {
  it("knows a glasses key", () => {
    expect(isGlassesKey(KEY)).toBe(true);
    expect(isGlassesKey(KEY.toUpperCase())).toBe(false);
    expect(isGlassesKey(null)).toBe(false);
  });

  it("knows a scan id the desk rules accept", () => {
    expect(isScanId("g-lx3k2-9f8a7")).toBe(true);
    expect(isScanId("short")).toBe(false);
    expect(isScanId("has space in it")).toBe(false);
  });
});

describe("the picture helpers", () => {
  const four: Rgba = { width: 2, height: 2, data: new Uint8ClampedArray([0, 0, 0, 255, 100, 100, 100, 255, 200, 200, 200, 255, 104, 104, 104, 255]) };

  it("halves by averaging each 2x2 block", () => {
    expect(Array.from(halve(four).data)).toEqual([101, 101, 101, 255]);
  });

  it("keeps the middle of a picture", () => {
    const img = picture("x", { width: 100, height: 80 });
    const mid = middle(img, 0.5);
    expect([mid.width, mid.height]).toEqual([50, 40]);
    expect(Array.from(mid.data.subarray(0, 4))).toEqual(Array.from(img.data.subarray((20 * 100 + 25) * 4, (20 * 100 + 25) * 4 + 4)));
  });

  it("spreads the bright levels over the whole range", () => {
    const bright = brightPartsOnly({ width: 2, height: 1, data: new Uint8ClampedArray([150, 150, 150, 255, 255, 255, 255, 255]) }, 150);
    expect(Array.from(bright.data)).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
  });
});

describe("findQr", () => {
  it("reads a check-in code from a picture", () => {
    expect(findQr(picture("DH27-H012"), jsQR as QrReader)).toBe("DH27-H012");
  });

  it("reads a code washed out by glare", () => {
    const washed = picture("DH27-H012", { dark: 225, light: 255, background: 245 });
    expect(jsQR(washed.data as Uint8ClampedArray, washed.width, washed.height)).toBeNull();
    expect(findQr(washed, jsQR as QrReader)).toBe("DH27-H012");
  });

  it("reads a pairing code", () => {
    expect(pairingCode(findQr(picture(`${URL_}#${KEY}`, { cell: 5, left: 150, top: 60 }), jsQR as QrReader) ?? "")).toEqual({ url: URL_, key: KEY });
  });

  it("answers null when there's no code", () => {
    expect(findQr({ width: 640, height: 480, data: new Uint8ClampedArray(640 * 480 * 4).fill(150) }, jsQR as QrReader)).toBeNull();
  });

  it("tries the whole photo first, then smaller and middle copies, then without glare", () => {
    const sizes: string[] = [];
    const read = vi.fn<QrReader>((_d, w, h) => { sizes.push(`${w}x${h}`); return null; });
    findQr({ width: 2000, height: 1500, data: new Uint8ClampedArray(2000 * 1500 * 4) }, read);
    expect(sizes).toEqual(["2000x1500", "1000x750", "1000x750", "500x375", "1000x750", "1000x750"]);
  });

  it("halves a very big photo before it starts", () => {
    const sizes: string[] = [];
    const read = vi.fn<QrReader>((_d, w, h) => { sizes.push(`${w}x${h}`); return null; });
    findQr({ width: 4032, height: 3024, data: new Uint8ClampedArray(4032 * 3024 * 4) }, read);
    expect(sizes[0]).toBe("2016x1512");
    expect(sizes.every(s => Number(s.split("x")[0]) <= 2048)).toBe(true);
  });
});

describe("nameMatches (the printed code and name read off a pass)", () => {
  it("counts edits", () => {
    expect(editDistance("TESTWELL", "TESTWEL")).toBe(1);
    expect(editDistance("ABC", "ABC")).toBe(0);
    expect(editDistance("KITTEN", "SITTING")).toBe(3);
  });

  it("matches the roster's name despite case, accents, spacing and a small OCR slip", () => {
    expect(nameMatches("Avery Testwell", "AVERY TESTWELL")).toBe(true);
    expect(nameMatches("Avery Testwell", "Avery Testwel")).toBe(true); // one letter in 13
    expect(nameMatches("Avery Testwell", "AveryTestwell")).toBe(true);
    expect(nameMatches("José Ñúñez-Fakely", "Jose Nunez Fakely")).toBe(true);
  });

  it("doesn't match someone else, or too many slips", () => {
    expect(nameMatches("Avery Testwell", "Jordan Testwell")).toBe(false);
    expect(nameMatches("Avery Testwell", "Avary Tostwel")).toBe(false); // three slips in 13 letters
    expect(nameMatches("Bo Li", "Bo Lu")).toBe(false); // short names allow none
    expect(nameMatches("Avery Testwell", "")).toBe(false);
    expect(nameMatches("Avery Testwell", "Av")).toBe(false);
  });

  it("matches a name the wallet cut short, from 8 letters", () => {
    expect(nameMatches("Alexandria Fakely-Sampleton", "Alexandria Fakel…")).toBe(true);
    expect(nameMatches("Alexandria Fakely-Sampleton", "Alexandria Fakel")).toBe(false); // no ellipsis: whole name
    expect(nameMatches("Alexandria Fakely-Sampleton", "Alex…")).toBe(false); // too short to tell
  });
});
