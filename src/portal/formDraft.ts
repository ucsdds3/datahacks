import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { EVENT_CODE, currentEventId } from "./event";

// Application drafts. The forms save what's been typed to the applicant's
// DataHacks account (table application_drafts, which only its owner can read),
// so a refresh, a closed tab or another device picks up where they left off.
//
// The browser keeps a copy only until the account has the latest answers, and
// only in this tab (sessionStorage, gone when the tab closes): between typing and
// the save landing, while signed out mid-form (so "Sign in again" comes back with
// them), or while the account can't be reached. Signing out (signOutEverywhere)
// saves open forms to the account first, then deletes every copy in the browser.
// Drafts that older versions of the site kept in localStorage move to the
// account the next time their owner opens the form or signs out.

export type DraftForm = "hacker" | "staff";
const FORMS: DraftForm[] = ["hacker", "staff"];

export const DRAFT_PREFIX = "datahacks.draft.";

/** This tab's copy (sessionStorage) and older versions' copy (localStorage) use the same key. */
export const draftKey = (form: string, eventCode: string, userId: string) => `${DRAFT_PREFIX}${form}.${eventCode}.${userId}`;

/** After this long without the account's draft, the form opens without it. */
export const DRAFT_LOAD_MS = 8000;
/** How long Sign out (or Submit) waits for a save under way before going ahead anyway. */
const SAVE_WAIT_MS = 3000;

type Saved = { v: 1; savedAt: string; form: Record<string, unknown> };
type Draft = { savedAt: string; form: Record<string, unknown> };
type Where = { userId: string; eventId: string; form: string };

// Set before leaving the page on purpose (signing out, signing in again): no
// "leave this page?" prompt. The answers are still saved on the way out.
let leavingOnPurpose = false;
export function allowLeaving() {
  leavingOnPurpose = true;
}

// Set once signing out has saved the open forms: from then on nothing is written
// to this browser, so the next person on it finds nothing.
let signingOut = false;

/** Tests only: a fresh page. */
export function resetLeaving() {
  leavingOnPurpose = false;
  signingOut = false;
}

/** Each open form's save, so signing out can save them all first. */
const openForms = new Set<() => Promise<void>>();

// --- This browser's copies ----------------------------------------------------

const store = (where: "tab" | "old") => (where === "tab" ? sessionStorage : localStorage);

function readCopy(where: "tab" | "old", key: string): Draft | null {
  try {
    const raw = store(where).getItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Saved;
    if (saved?.v !== 1 || typeof saved.form !== "object" || saved.form === null || Array.isArray(saved.form)) return null;
    return { savedAt: String(saved.savedAt), form: saved.form };
  } catch {
    return null;
  }
}

function writeTabCopy(key: string, form: object) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ v: 1, savedAt: new Date().toISOString(), form: form as Record<string, unknown> } satisfies Saved));
  } catch {
    /* Private mode or full storage: the "leave page?" prompt still guards the answers. */
  }
}

function removeCopy(where: "tab" | "old", key: string) {
  try {
    store(where).removeItem(key);
  } catch {
    /* storage blocked */
  }
}

// --- The account's draft --------------------------------------------------------

async function fetchDraft(where: Where): Promise<Draft | null> {
  const { data, error } = await supabase
    .from("application_drafts")
    .select("answers, updated_at")
    .eq("user_id", where.userId)
    .eq("event_id", where.eventId)
    .eq("form", where.form)
    .maybeSingle();
  if (error) throw error;
  const row = data as { answers?: unknown; updated_at?: string } | null;
  const answers = row?.answers;
  return answers && typeof answers === "object" && !Array.isArray(answers)
    ? { savedAt: String(row?.updated_at), form: answers as Record<string, unknown> }
    : null;
}

/** Saves `answers` as the account's draft, or deletes it (null). */
async function storeDraft(where: Where, answers: object | null) {
  const drafts = supabase.from("application_drafts");
  const { error } = answers
    ? await drafts.upsert({ user_id: where.userId, event_id: where.eventId, form: where.form, answers }, { onConflict: "user_id,event_id,form" })
    : await drafts.delete().eq("user_id", where.userId).eq("event_id", where.eventId).eq("form", where.form);
  if (error) throw error;
}

const savedTime = (draft: Draft) => {
  const time = Date.parse(draft.savedAt);
  return Number.isNaN(time) ? 0 : time;
};

function withTimeout<V>(promise: Promise<V>, ms: number): Promise<V> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** A saved answer is only used if it has the same shape as the blank form's. */
function sameShape(blank: unknown, saved: unknown): boolean {
  if (Array.isArray(blank)) return Array.isArray(saved) && saved.every(item => typeof item === "string");
  if (blank === null) return saved === null || typeof saved === "boolean";
  return typeof saved === typeof blank;
}

/** `saved` over `blank`, keeping only the form's own fields with the right shape. */
function merge<T extends object>(blank: T, saved: Record<string, unknown>): T {
  const form = { ...blank };
  for (const field of Object.keys(blank) as (keyof T)[]) {
    const value = saved[field as string];
    if (field in saved && sameShape(blank[field], value)) form[field] = value as T[keyof T];
  }
  return form;
}

/** The signed-in account's drafts from older versions of the site (localStorage), moved to the account. */
async function moveOldDrafts() {
  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user.id;
  if (!userId) return;
  const old = FORMS.map(form => ({ form, key: draftKey(form, EVENT_CODE, userId) })).filter(({ key }) => readCopy("old", key));
  if (old.length === 0) return;
  const eventId = await currentEventId();
  for (const { form, key } of old) {
    const draft = readCopy("old", key);
    if (!draft) continue;
    const where = { userId, eventId, form };
    const current = await fetchDraft(where);
    if (!current || savedTime(draft) > savedTime(current)) await storeDraft(where, draft.form);
    removeCopy("old", key);
  }
}

/**
 * Signing out, before the session ends: open forms save to the account, and the
 * account's drafts from older versions of the site move there. Then nothing more
 * is written to this browser; signOutEverywhere deletes what's left. Gives up
 * after a few seconds, so Sign out never hangs.
 */
export async function saveDraftsBeforeSignOut() {
  const saving = Promise.all([...[...openForms].map(save => save()), moveOldDrafts()]);
  await withTimeout(saving, SAVE_WAIT_MS).catch(() => {});
  signingOut = true;
}

/**
 * A form's state, saved to the account as it's typed (debounced) and restored
 * when the form opens again for the same account and event, on any device. The
 * account is the one the form was opened with: if the session ends or another
 * tab switches accounts, the answers stay on screen and in this tab, and go to
 * that account once it's signed in again, never to another.
 *
 * `loading` is true until the account's draft has been read; the form shows
 * with it after that. `offline` is true while the account can't be reached.
 *
 * While there are answers that haven't been submitted, leaving or reloading the
 * page asks first.
 */
export function useFormDraft<T extends object>({ form: name, eventCode, userId, blank, delay = 800 }: {
  form: DraftForm;
  eventCode: string;
  userId: string | null | undefined;
  blank: T;
  delay?: number;
}) {
  const [owner] = useState(() => userId ?? null);
  const key = owner ? draftKey(name, eventCode, owner) : null;
  const [form, setForm] = useState<T>(blank);
  const [loading, setLoading] = useState(key !== null);
  const [restoredAt, setRestoredAt] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const latest = useRef(form);
  latest.current = form;
  const blankRef = useRef(blank);
  /** Set once the draft has loaded: saving starts then. */
  const ready = useRef(false);
  /** The account's draft, once it could be read. Until then (or if it can't be), answers stay in this tab only. */
  const account = useRef<Where | null>(null);
  /** What the account has saved (the blank form for nothing). */
  const onAccount = useRef(JSON.stringify(blank));
  /** Saves to the account, one at a time and in order. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const held = useRef(false);
  const done = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Saves now: to the account, and to this tab until the account has it. Resolves once the account's save is done. */
  const save = useCallback((): Promise<void> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!key || !ready.current || done.current || held.current) return queue.current;
    const answers = latest.current;
    const json = JSON.stringify(answers);
    const empty = json === JSON.stringify(blankRef.current);
    if (json === onAccount.current) {
      // Nothing new: any copy here is the account's already (or there's nothing to keep).
      if (account.current || empty) removeCopy("tab", key);
      if (account.current) removeCopy("old", key);
      return queue.current;
    }
    if (empty) removeCopy("tab", key);
    else if (!signingOut) writeTabCopy(key, answers);
    const where = account.current;
    if (!where) return queue.current;
    queue.current = queue.current.then(async () => {
      if (done.current) return;
      try {
        // Only ever to the account that opened the form, and only while it's the one signed in.
        const { data } = await supabase.auth.getSession();
        if (data.session?.user.id !== where.userId) return;
        await storeDraft(where, empty ? null : answers);
      } catch {
        setOffline(true);
        return;
      }
      onAccount.current = json;
      setOffline(false);
      if (JSON.stringify(readCopy("tab", key)?.form) === json) removeCopy("tab", key);
      removeCopy("old", key);
    });
    return queue.current;
  }, [key]);

  // Load: the newest of the account's draft, this tab's copy and an older version's
  // copy. A copy newer than the account's goes to the account (the save at the end).
  useEffect(() => {
    if (!key || !owner) return;
    let live = true;
    void (async () => {
      const copies = [readCopy("tab", key), readCopy("old", key)];
      const read = async () => {
        const where: Where = { userId: owner, eventId: await currentEventId(), form: name };
        return { where, saved: await fetchDraft(where) };
      };
      let where: Where | null = null;
      let saved: Draft | null = null;
      try {
        ({ where, saved } = await withTimeout(read(), DRAFT_LOAD_MS));
      } catch {
        /* Can't reach the account: the form opens with this browser's copy, if any. */
      }
      if (!live) return;
      const newest = [saved, ...copies].reduce<Draft | null>((a, b) => (b && (!a || savedTime(b) > savedTime(a)) ? b : a), null);
      const restored = newest ? merge(blankRef.current, newest.form) : blankRef.current;
      const blankJson = JSON.stringify(blankRef.current);
      latest.current = restored;
      onAccount.current = saved ? JSON.stringify(merge(blankRef.current, saved.form)) : blankJson;
      account.current = where;
      ready.current = true;
      setForm(restored);
      setRestoredAt(newest && JSON.stringify(restored) !== blankJson ? newest.savedAt : null);
      setOffline(!where);
      setLoading(false);
      void save();
    })();
    return () => {
      live = false;
    };
  }, [key, owner, name, save]);

  useEffect(() => {
    if (!key || loading || done.current) return;
    timer.current = setTimeout(save, delay);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [form, key, loading, delay, save]);

  // Signed back in as the owner (or out, or as someone else): save, to the account or to this tab.
  useEffect(() => {
    void save();
  }, [userId, save]);

  // Save on the way out too (refresh, closed tab, Back, unmount), not just after the pause.
  useEffect(() => {
    const onHide = () => void save();
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onHide);
    openForms.add(save);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onHide);
      openForms.delete(save);
      void save();
    };
  }, [save]);

  const dirty = !submitted && JSON.stringify(form) !== JSON.stringify(blank);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      void save();
      if (leavingOnPurpose || done.current) return;
      e.preventDefault();
      e.returnValue = ""; // Older Safari and Chrome need this to show the prompt.
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, save]);

  /**
   * Just before submitting: no new saves start, and one under way finishes first
   * (for a few seconds at most; the database refuses a draft that lands after the application).
   */
  const hold = useCallback(async () => {
    held.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await withTimeout(queue.current, SAVE_WAIT_MS).catch(() => {});
  }, []);

  /** The submit didn't go through: back to saving, starting with what's on screen. */
  const release = useCallback(() => {
    held.current = false;
    void save();
  }, [save]);

  /**
   * After a successful submit: the database deleted the account's draft along
   * with it, this browser's copies go too, and leaving no longer asks.
   */
  const clear = useCallback(() => {
    done.current = true;
    if (timer.current) clearTimeout(timer.current);
    if (key) {
      removeCopy("tab", key);
      removeCopy("old", key);
    }
    setSubmitted(true);
  }, [key]);

  /** "Start over": a blank form, and no saved draft on the account or here. */
  const reset = useCallback(() => {
    if (key) {
      removeCopy("tab", key);
      removeCopy("old", key);
    }
    latest.current = blankRef.current;
    setRestoredAt(null);
    setForm(blankRef.current);
    void save();
  }, [key, save]);

  return { form, setForm, owner, loading, restoredAt, offline, dirty, save, hold, release, clear, reset };
}
