import { supabase } from "@/lib/supabaseClient";
import { MAX_LENGTH, cleanLine, cleanText, isHttpsLink } from "@/lib/applicantInput";
import { phoneProblem, storedPhone } from "@/staff-portal/formFields";
import { GRADUATION_YEARS, LEVELS_OF_STUDY, OVERNIGHT_STAY, SHIRT_SIZES, TEAM_MATCHING } from "@/staff-portal/formOptions";
import { errorText } from "./errors";
import { isPreview, previewUpdate } from "./preview";
import { JUDGING_TRACK_LABEL } from "./stats";
import type { ApplicantType, Application } from "./types";

/**
 * What an organizer can change on an application, with the applicant forms'
 * rules (HackerApplication, StaffApplication, src/lib/applicantInput.ts) and the
 * database's checks behind them. Email, account, event, resume, status and
 * decision aren't here: the database refuses those from organizers
 * (*_withdraw_and_edit.sql).
 */

export type EditField =
  | "first_name" | "last_name" | "phone"
  | "school" | "major" | "level_of_study" | "graduation_year"
  | "linkedin_url" | "github_url" | "devpost_url"
  | "emergency_contact_name" | "emergency_contact_phone" | "emergency_contact_relation"
  | "dietary_restrictions" | "shirt_size" | "overnight_stay" | "team_matching"
  | "organization" | "role_title" | "judging_track" | "bio";

type Kind = "line" | "text" | "phone" | "link" | "choice";

export type FieldSpec = {
  label: string;
  kind: Kind;
  /** The form's limit (MAX_LENGTH), under the database's cap. */
  max?: number;
  /** The applicant form requires it, so it can't be cleared. */
  required: boolean;
  /** Choices: [saved value, what the form shows]. */
  options?: [string, string][];
};

const same = (values: readonly string[]): [string, string][] => values.map(v => [v, v]);
const coded = (labels: Record<string, string>): [string, string][] => Object.entries(labels).map(([label, value]) => [value, label]);

export const FIELDS: Record<EditField, FieldSpec> = {
  first_name: { label: "First name", kind: "line", max: MAX_LENGTH.name, required: true },
  last_name: { label: "Last name", kind: "line", max: MAX_LENGTH.name, required: true },
  phone: { label: "Phone", kind: "phone", required: true },
  school: { label: "School", kind: "line", max: MAX_LENGTH.short, required: true },
  major: { label: "Major", kind: "line", max: MAX_LENGTH.short, required: true },
  level_of_study: { label: "Level of study", kind: "choice", required: true, options: same(LEVELS_OF_STUDY) },
  graduation_year: { label: "Graduation year", kind: "choice", required: true, options: same(GRADUATION_YEARS) },
  linkedin_url: { label: "LinkedIn", kind: "link", max: MAX_LENGTH.link, required: true },
  github_url: { label: "GitHub", kind: "link", max: MAX_LENGTH.link, required: true },
  devpost_url: { label: "Devpost", kind: "link", max: MAX_LENGTH.link, required: false },
  emergency_contact_name: { label: "Emergency contact's name", kind: "line", max: MAX_LENGTH.short, required: true },
  emergency_contact_phone: { label: "Emergency contact's phone", kind: "phone", required: true },
  emergency_contact_relation: { label: "Emergency contact's relationship", kind: "line", max: MAX_LENGTH.name, required: true },
  dietary_restrictions: { label: "Dietary restrictions", kind: "text", max: MAX_LENGTH.brief, required: false },
  shirt_size: { label: "T-shirt size", kind: "choice", required: true, options: same(SHIRT_SIZES) },
  overnight_stay: { label: "Staying overnight", kind: "choice", required: true, options: coded(OVERNIGHT_STAY) },
  team_matching: { label: "Teammates", kind: "choice", required: true, options: coded(TEAM_MATCHING) },
  organization: { label: "Organization", kind: "line", max: MAX_LENGTH.short, required: true },
  role_title: { label: "Role", kind: "line", max: MAX_LENGTH.short, required: true },
  judging_track: { label: "Judging track", kind: "choice", required: true, options: Object.entries(JUDGING_TRACK_LABEL) },
  bio: { label: "Mentor blurb", kind: "text", max: MAX_LENGTH.bio, required: false },
};

const NAMES: EditField[] = ["first_name", "last_name", "phone"];

/** The fields on each kind of application's form, in the form's order. */
export function editFields(type: ApplicantType): EditField[] {
  if (type === "hacker") {
    return [
      ...NAMES, "school", "major", "level_of_study", "graduation_year", "linkedin_url", "github_url", "devpost_url",
      "emergency_contact_name", "emergency_contact_phone", "emergency_contact_relation",
      "dietary_restrictions", "shirt_size", "overnight_stay", "team_matching",
    ];
  }
  return [
    ...NAMES, "organization", "role_title", "linkedin_url",
    ...(type === "mentor" ? [] : ["judging_track" as const]),
    ...(type === "judge" ? [] : ["bio" as const]),
  ];
}

export type EditForm = Partial<Record<EditField, string>>;

/** The form as it opens: what's saved now ("" for nothing). */
export const editForm = (app: Application): EditForm =>
  Object.fromEntries(editFields(app.applicant_type).map(f => [f, app[f] ?? ""]));

/** A choice's options, plus what's saved if the list has moved on since (an old graduation year), so it isn't lost. */
export function choices(field: EditField, saved: string | null): [string, string][] {
  const options = FIELDS[field].options ?? [];
  return saved && !options.some(([v]) => v === saved) ? [[saved, saved], ...options] : options;
}

/** What's saved for a typed value: cleaned like the applicant forms clean it, null when blank. */
export function stored(field: EditField, value: string): string | null {
  const { kind } = FIELDS[field];
  if (kind === "line") return cleanLine(value) || null;
  if (kind === "text") return cleanText(value) || null;
  if (kind === "phone") return value.trim() ? storedPhone(value) : null;
  return value.trim() || null;
}

/** What's wrong with one new value, or null. */
export function fieldProblem(field: EditField, value: string, saved: string | null): string | null {
  const spec = FIELDS[field];
  const next = stored(field, value);
  if (next === null) return spec.required ? `${spec.label} can't be empty.` : null;
  if (spec.max && next.length > spec.max) return `${spec.label} is too long (at most ${spec.max.toLocaleString("en-US")} characters).`;
  if (spec.kind === "phone") {
    const problem = phoneProblem(value.trim());
    return problem ? `${spec.label}: ${problem}` : null;
  }
  if (spec.kind === "link" && !isHttpsLink(next)) return `${spec.label} should be a link starting with https://.`;
  if (spec.kind === "choice" && !choices(field, saved).some(([v]) => v === next)) return `Choose a ${spec.label.toLowerCase()}.`;
  return null;
}

/**
 * The changes to save: only fields whose value changed, each checked like the
 * applicant form checks it. Fields left alone aren't checked, so an older
 * application with a gap (say, no shirt size) can still have its phone fixed.
 */
export function editChanges(app: Application, form: EditForm): { changes: Partial<Record<EditField, string | null>>; problems: Partial<Record<EditField, string>> } {
  const changes: Partial<Record<EditField, string | null>> = {};
  const problems: Partial<Record<EditField, string>> = {};
  for (const field of editFields(app.applicant_type)) {
    const value = form[field] ?? "";
    const saved = app[field] ?? null;
    const next = stored(field, value);
    if (next === (saved === "" ? null : saved)) continue;
    const problem = fieldProblem(field, value, saved);
    if (problem) problems[field] = problem;
    else changes[field] = next;
  }
  return { changes, problems };
}

/** A database refusal, in words: which field a check stopped, or why. */
export function editErrorMessage(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  if (code === "23514") {
    const field = message?.match(/application_([a-z_]+)_check/)?.[1] as EditField | undefined;
    if (field && FIELDS[field]) return `Couldn't save: the database doesn't accept that ${FIELDS[field].label.toLowerCase()}. Check it and try again.`;
    return "Couldn't save: the database doesn't accept one of these answers. Check them and try again.";
  }
  return `Couldn't save: ${errorText(error)}`;
}

/** Saves an organizer's changes to one application at the event. Nobody is emailed. */
export async function updateApplication(eventId: string, id: string, changes: Partial<Record<EditField, string | null>>): Promise<void> {
  if (Object.keys(changes).length === 0) return;
  if (isPreview()) return previewUpdate(id, changes);
  const { data, error } = await supabase.from("applications").update(changes).eq("id", id).eq("event_id", eventId).select("id");
  if (error) throw new Error(editErrorMessage(error));
  if (!data?.length) throw new Error("Couldn't save: that application isn't at this event, or you're no longer one of its organizers.");
}
