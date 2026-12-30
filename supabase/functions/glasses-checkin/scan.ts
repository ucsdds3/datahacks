// The glasses-checkin function's photo reading, kept free of Deno and npm
// imports so it can be tested anywhere: index.ts hands in jsQR.

/** jsQR's shape: the text of the QR code it finds, or null. */
export type QrReader = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { inversionAttempts?: "dontInvert" | "onlyInvert" | "attemptBoth" | "invertFirst" },
) => { data: string } | null;

/** An RGBA picture, 4 bytes a pixel. */
export type Rgba = { data: Uint8Array | Uint8ClampedArray; width: number; height: number };

/** Half the size, each pixel the average of a 2×2 block. A soft or very close code often reads better smaller. */
export function halve(img: Rgba): Rgba {
  const width = img.width >> 1;
  const height = img.height >> 1;
  const out = new Uint8ClampedArray(width * height * 4);
  const src = img.data;
  const row = img.width * 4;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = (2 * y * img.width + 2 * x) * 4;
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) out[o + c] = (src[a + c] + src[a + 4 + c] + src[a + row + c] + src[a + row + 4 + c] + 2) >> 2;
      out[o + 3] = 255;
    }
  }
  return { data: out, width, height };
}

/** The middle of a picture: `keep` of its width and height. A small code far away reads better on its own. */
export function middle(img: Rgba, keep: number): Rgba {
  const width = Math.max(1, Math.round(img.width * keep));
  const height = Math.max(1, Math.round(img.height * keep));
  const left = (img.width - width) >> 1;
  const top = (img.height - height) >> 1;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const start = ((top + y) * img.width + left) * 4;
    out.set(img.data.subarray(start, start + width * 4), y * width * 4);
  }
  return { data: out, width, height };
}

/**
 * Gray, with the levels from `from` to 255 spread over the whole range. A phone
 * screen with glare on it washes its dark squares out to light gray; this
 * brings them back.
 */
export function brightPartsOnly(img: Rgba, from: number): Rgba {
  const out = new Uint8ClampedArray(img.data.length);
  const scale = 255 / (255 - from);
  for (let i = 0; i < out.length; i += 4) {
    const gray = (img.data[i] * 77 + img.data[i + 1] * 150 + img.data[i + 2] * 29) >> 8;
    out[i] = out[i + 1] = out[i + 2] = (gray - from) * scale;
    out[i + 3] = 255;
  }
  return { data: out, width: img.width, height: img.height };
}

const clamped = (img: Rgba) =>
  img.data instanceof Uint8ClampedArray ? img.data : new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength);

const MAX_WIDTH = 2048;

/**
 * The text of the first QR code found in the photo, or null. Tries the whole
 * photo, then smaller copies, then the middle of it, then a half-size copy
 * with glare taken out: most photos read on the first try, and a 12-megapixel
 * photo with no code in it costs about half a second, reading the JPEG included.
 */
export function findQr(original: Rgba, read: QrReader): string | null {
  // Over 2048 px wide, halve first: a QR code on a phone screen is still big
  // enough, and every try on a 12-megapixel photo costs too much time.
  let photo = original;
  while (photo.width > MAX_WIDTH) photo = halve(photo);
  let half: Rgba | null = null;
  const halfSize = () => (half ??= halve(photo));
  const tries: [() => Rgba, "attemptBoth" | "dontInvert"][] = [
    [() => photo, "attemptBoth"],
    [halfSize, "attemptBoth"],
    [() => middle(photo, 0.5), "attemptBoth"],
  ];
  if (photo.width >= 1600) tries.push([() => halve(halfSize()), "attemptBoth"]);
  tries.push([() => brightPartsOnly(halfSize(), 150), "dontInvert"], [() => brightPartsOnly(halfSize(), 200), "dontInvert"]);
  for (const [next, inversionAttempts] of tries) {
    const img = next();
    const found = read(clamped(img), img.width, img.height, { inversionAttempts });
    if (found?.data) return found.data;
  }
  return null;
}

/** A check-in code as the desk types it (DH27-AB-3F9A2C, or an older DH27-H012), or null for any other QR. */
export function deskCode(text: string): string | null {
  const code = text.trim().toUpperCase();
  return /^[A-Z0-9]{2,12}-[A-Z0-9]{1,12}(-[A-Z0-9]{4,12})?$/.test(code) ? code : null;
}

/**
 * A pairing code from Day of → Glasses in the console: the function's address
 * and the glasses key, `https://<ref>.supabase.co/functions/v1/glasses-checkin#dhg_<64 hex>`
 * (or the site's own Supabase address, auth.ds3atucsd.com, in place of <ref>.supabase.co).
 * Only those addresses are taken, so a QR code can't send the glasses' photos
 * anywhere else.
 */
export function pairingCode(text: string): { url: string; key: string } | null {
  const m = /^(https:\/\/(?:[a-z0-9]{20}\.supabase\.co|auth\.ds3atucsd\.com)\/functions\/v1\/glasses-checkin)#(dhg_[0-9a-f]{64})$/
    .exec(text.trim());
  return m ? { url: m[1], key: m[2] } : null;
}

/** A glasses key as the console makes it. */
export const isGlassesKey = (key: string | null | undefined): key is string => !!key && /^dhg_[0-9a-f]{64}$/.test(key);

/** A scan id: the glasses send a new one per photo and the same one on a retry. */
export const isScanId = (id: string | null | undefined): id is string => !!id && /^[A-Za-z0-9-]{8,64}$/.test(id);

/** A name as it compares: accents dropped, letters only, upper case, no spaces (OCR often merges or splits words). */
export function nameLetters(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z]/g, "");
}

/** Edit distance (insertions, deletions, substitutions). */
export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/**
 * Whether a name read off a pass (OCR) is the roster's name for that code. At most one letter wrong per 8, so a
 * small OCR slip still matches but someone else's name doesn't. A name the wallet cut short ("Alexandria Ocas…")
 * matches the start of the roster name, from 8 letters. Fewer than 3 letters never match.
 */
export function nameMatches(roster: string, seen: string): boolean {
  const a = nameLetters(roster);
  const b = nameLetters(seen);
  if (b.length < 3 || a.length < 3) return false;
  const cut = /(…|\.\.\.)\s*$/.test(seen.trim());
  const target = cut && b.length >= 8 && b.length < a.length ? a.slice(0, b.length) : a;
  return editDistance(target, b) <= Math.floor(target.length / 8);
}
