import { isValidPhone, storedPhone } from "@/staff-portal/formFields";

/**
 * The public walk-in page's data (/walkin?k=<secret>, WalkIn.tsx): two calls to
 * the database (supabase/migrations/*_walk_in_link.sql), walk_in_link_open and
 * submit_walk_in. Plain fetches with the public anon key, like the stats page:
 * nobody signs in here, so the Supabase client stays out of this chunk.
 */

export const WALK_IN_PATH = "/walkin";

/** The link an organizer shares: the site, the page, and the secret. */
export const walkInLink = (origin: string, token: string) => `${origin.replace(/\/+$/, "")}${WALK_IN_PATH}?k=${encodeURIComponent(token)}`;

/** The secret from the page's address, or null when it isn't one (64 hex characters). */
export function tokenFrom(search: string): string | null {
  const k = new URLSearchParams(search).get("k")?.trim() ?? "";
  return /^[0-9a-f]{64}$/.test(k) ? k : null;
}

export type WalkInForm = {
  first_name: string;
  last_name: string;
  email: string;
  school: string;
  is_18_plus: boolean;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  dietary_restrictions: string;
};

export type WalkInField = keyof WalkInForm;

export const EMPTY_FORM: WalkInForm = {
  first_name: "", last_name: "", email: "", school: "", is_18_plus: false,
  emergency_contact_name: "", emergency_contact_phone: "", dietary_restrictions: "",
};

/** The database's limits (walk_ins_*_check). */
export const MAX = { name: 100, email: 254, school: 200, contact: 200, dietary: 300 } as const;

// As walk_ins_email_check (the database lower-cases it first).
const EMAIL = /^[a-z0-9._+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x01-\x1f\x7f]/;

export type Problem = { field: WalkInField; message: string };

const MESSAGES: Record<WalkInField, string> = {
  first_name: "Enter your first name.",
  last_name: "Enter your last name.",
  email: "Enter a valid email address.",
  school: "Enter your school.",
  is_18_plus: "You must be 18 or older to take part.",
  emergency_contact_name: "Enter your emergency contact's name.",
  emergency_contact_phone: "Enter a 10-digit phone number, or + and the country code for a number outside the US and Canada.",
  dietary_restrictions: `Keep this under ${MAX.dietary} characters, on one line.`,
};

/** What a field at fault says: the form's own check and the database's `invalid` answer use the same words. */
export const problemFor = (field: string): Problem | null =>
  field in MESSAGES ? { field: field as WalkInField, message: MESSAGES[field as WalkInField] } : null;

const line = (value: string, max: number) => {
  const v = value.trim();
  return v !== "" && v.length <= max && !CONTROL.test(v);
};

/** The first thing wrong with the form, top to bottom, or null. The database checks the same rules again. */
export function validate(form: WalkInForm): Problem | null {
  const bad = (field: WalkInField) => problemFor(field);
  if (!line(form.first_name, MAX.name)) return bad("first_name");
  if (!line(form.last_name, MAX.name)) return bad("last_name");
  const email = form.email.trim().toLowerCase();
  if (email.length > MAX.email || !EMAIL.test(email)) return bad("email");
  if (!line(form.school, MAX.school)) return bad("school");
  if (!line(form.emergency_contact_name, MAX.contact)) return bad("emergency_contact_name");
  if (!isValidPhone(form.emergency_contact_phone)) return bad("emergency_contact_phone");
  const diet = form.dietary_restrictions.trim();
  if (diet.length > MAX.dietary || CONTROL.test(diet)) return bad("dietary_restrictions");
  if (!form.is_18_plus) return bad("is_18_plus");
  return null;
}

/** What submit_walk_in answers. */
export type SubmitResult =
  | { status: "ok"; code: string }
  | { status: "invalid"; field: string }
  | { status: "closed" | "already_registered" | "full" | "busy" };

export type LinkState = { open: true; eventName: string } | { open: false };

async function rpc(name: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (!url || !key) throw new Error("This copy of the site isn't connected to the database.");
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json", Accept: "application/json" };
  // A legacy anon key is a JWT and goes in Authorization too; a new publishable key doesn't.
  if (!key.startsWith("sb_")) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${url.replace(/\/+$/, "")}/rest/v1/rpc/${name}`, { method: "POST", headers, body: JSON.stringify(body), signal });
  if (!response.ok) throw new Error(`The request failed (${response.status}).`);
  return response.json();
}

/** Is this link live right now, and for which event. */
export async function checkWalkInLink(token: string, signal?: AbortSignal): Promise<LinkState> {
  const raw = (await rpc("walk_in_link_open", { p_token: token }, signal)) as { open?: unknown; event_name?: unknown } | null;
  return raw?.open === true ? { open: true, eventName: typeof raw.event_name === "string" ? raw.event_name : "DataHacks" } : { open: false };
}

/** The arguments submit_walk_in takes, trimmed as the database stores them. */
export const submitArgs = (token: string, form: WalkInForm) => ({
  p_token: token,
  p_first_name: form.first_name.trim(),
  p_last_name: form.last_name.trim(),
  p_email: form.email.trim().toLowerCase(),
  p_school: form.school.trim(),
  p_is_18_plus: form.is_18_plus,
  p_emergency_contact_name: form.emergency_contact_name.trim(),
  p_emergency_contact_phone: storedPhone(form.emergency_contact_phone),
  p_dietary_restrictions: form.dietary_restrictions.trim() || null,
});

export async function submitWalkIn(token: string, form: WalkInForm): Promise<SubmitResult> {
  const raw = (await rpc("submit_walk_in", submitArgs(token, form))) as { status?: unknown; code?: unknown; field?: unknown } | null;
  switch (raw?.status) {
    case "ok":
      if (typeof raw.code === "string" && raw.code) return { status: "ok", code: raw.code };
      break;
    case "invalid":
      return { status: "invalid", field: String(raw.field ?? "") };
    case "closed": case "already_registered": case "full": case "busy":
      return { status: raw.status };
  }
  throw new Error("The answer wasn't understood. Please try again.");
}
