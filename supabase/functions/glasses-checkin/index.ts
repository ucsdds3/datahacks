// Check-in with smart glasses (Mentra Live; the glasses app is packages/glasses-checkin).
//
// The glasses send a photo of someone's check-in QR code. This reads the code
// and checks the person in with glasses_check_in, as the organizer who added
// the glasses in the console (Day of → Glasses). The glasses key is the only
// proof of who's asking, so the gateway's JWT check is off for this function
// (supabase/config.toml) and the database checks the key.
//
// POST  the photo as the body (image/jpeg), or JSON { code } for a code read some other way,
//       or JSON { code, name } for a code and name read off the pass's printed text (the phone's OCR fallback):
//       checked in only if that name is the roster's name for that code (nameMatches), else name_mismatch.
//       x-glasses-key: dhg_…  (leave it out to read a pairing code)
//       x-scan-id: a new id per photo, the same one on a retry (8-64 letters, digits, dashes)
//   ->  { status, ... } with status
//       ok | dupe | unknown        check_in_by_code's answer: name, roles, team, waiver_signed_at,
//                                  is_18_plus_on_event_day, checked_in_by_name; plus glasses (their name)
//       pair                       the photo shows a pairing code from the console: { url, key }
//       no_code                    no QR code in the photo
//       not_a_code                 a QR code, but not a check-in code
//       name_mismatch              printed code and name ({ code, name }) aren't the same person on the roster;
//                                  nobody is checked in and the roster name isn't sent back
//       bad_key (401) | not_organizer (403)
//       Every photo answer has read_ms, the time spent reading it.
// GET   x-glasses-key  ->  glasses_hello: { status: "ready", label, event_name } | bad_key | not_organizer
// Errors are { error, code }; database details are only logged.
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
// Deploy: supabase functions deploy glasses-checkin

import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import jpeg from "npm:jpeg-js@0.4.4";
import jsQRModule from "npm:jsqr@1.4.0";
import { deskCode, findQr, isGlassesKey, isScanId, nameMatches, pairingCode, type QrReader } from "./scan.ts";

// jsqr is CommonJS: Deno types its default import as the whole module, whose
// default is jsQR (at run time both are the same function).
const jsQR: QrReader = jsQRModule.default;

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-glasses-key, x-scan-id",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const fail = (status: number, code: string, error: string) => json({ error, code }, status);

const statusFor = (answer: { status?: string }) =>
  answer.status === "bad_key" ? 401 : answer.status === "not_organizer" ? 403 : 200;

const admin = () =>
  createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

/** The text of the QR code in a JPEG, null if there's none, or "not_a_photo". */
function readPhoto(bytes: Uint8Array): string | null | "not_a_photo" {
  let img;
  try {
    img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 13, maxMemoryUsageInMB: 256 });
  } catch {
    return "not_a_photo";
  }
  return findQr(img, jsQR);
}

async function checkIn(key: string | null, code: string, scanId: string, extra: Record<string, unknown>) {
  if (!isGlassesKey(key)) return json({ status: "bad_key", ...extra }, 401);
  const { data, error } = await admin().rpc("glasses_check_in", { p_key: key, p_code: code, p_scan_id: scanId });
  if (error) {
    console.error("glasses_check_in:", error.code ?? "", error.message ?? "");
    return fail(500, "check_in_failed", "Couldn't check them in. Try again.");
  }
  return json({ ...data, ...extra }, statusFor(data));
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A code and name read off the printed pass: check in only if the roster's name for that code matches. The key is
 * checked first (glasses_hello: live, organizer still on the event), then the roster row is looked up for the key's
 * event, then glasses_check_in checks the key again and checks them in, as for any code.
 */
async function checkInIfNamed(key: string | null, code: string, name: string, scanId: string) {
  if (!isGlassesKey(key)) return json({ status: "bad_key" }, 401);
  const db = admin();
  const { data: hello, error: helloError } = await db.rpc("glasses_hello", { p_key: key });
  if (helloError) {
    console.error("glasses_hello:", helloError.code ?? "", helloError.message ?? "");
    return fail(500, "check_in_failed", "Couldn't check them in. Try again.");
  }
  if (hello?.status !== "ready") return json(hello, statusFor(hello));
  const { data: glasses, error: glassesError } = await db
    .from("glasses").select("event_id").eq("key_sha256", await sha256Hex(key)).maybeSingle();
  if (glassesError || !glasses) {
    if (glassesError) console.error("glasses lookup:", glassesError.code ?? "", glassesError.message ?? "");
    return fail(500, "check_in_failed", "Couldn't check them in. Try again.");
  }
  const { data: person, error: personError } = await db
    .from("attendees").select("name").eq("event_id", glasses.event_id).eq("code", code).maybeSingle();
  if (personError) {
    console.error("attendee lookup:", personError.code ?? "", personError.message ?? "");
    return fail(500, "check_in_failed", "Couldn't check them in. Try again.");
  }
  if (!person) return json({ status: "unknown", code });
  if (!nameMatches(person.name ?? "", name)) return json({ status: "name_mismatch", code });
  return checkIn(key, code, scanId, { via: "printed" });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const key = req.headers.get("x-glasses-key");

  if (req.method === "GET") {
    if (!isGlassesKey(key)) return json({ status: "bad_key" }, 401);
    const { data, error } = await admin().rpc("glasses_hello", { p_key: key });
    if (error) {
      console.error("glasses_hello:", error.code ?? "", error.message ?? "");
      return fail(500, "hello_failed", "Couldn't check the glasses. Try again.");
    }
    return json(data, statusFor(data));
  }
  if (req.method !== "POST") return fail(405, "method", "Use POST with a photo, or GET to check the key.");

  const header = req.headers.get("x-scan-id");
  const scanId = isScanId(header) ? header : crypto.randomUUID();

  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    let body: { code?: unknown; name?: unknown };
    try { body = await req.json(); } catch { return fail(400, "bad_json", "The body isn't JSON."); }
    const code = typeof body.code === "string" ? deskCode(body.code) : null;
    if (!code) return json({ status: "not_a_code" });
    if (body.name !== undefined) {
      if (typeof body.name !== "string" || body.name.length > 200) return fail(400, "bad_name", "name must be text.");
      return checkInIfNamed(key, code, body.name, scanId);
    }
    return checkIn(key, code, scanId, {});
  }

  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length === 0) return fail(400, "no_photo", "Send the photo as the body.");
  if (bytes.length > MAX_PHOTO_BYTES) return fail(413, "too_big", "The photo is over 8 MB.");

  const started = performance.now();
  const text = readPhoto(bytes);
  const read_ms = Math.round(performance.now() - started);
  if (text === "not_a_photo") return fail(400, "not_a_photo", "That isn't a JPEG photo.");
  if (text === null) return json({ status: "no_code", read_ms });

  const pairing = pairingCode(text);
  if (pairing) return json({ status: "pair", ...pairing, read_ms });
  const code = deskCode(text);
  if (!code) return json({ status: "not_a_code", read_ms });
  return checkIn(key, code, scanId, { read_ms });
});
