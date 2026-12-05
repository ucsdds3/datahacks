import { useEffect, useState } from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The hacker and mentor/judge forms save a draft of what's typed to the account
// (application_drafts, per event and form), restore it on any device, keep
// nothing in the browser after signing out, and keep the answers on screen (and
// in this tab) when the session ends mid-form. Before saving an application they
// make sure the account's profiles row exists (portal/profile.ts).

type DraftRow = { answers: Record<string, unknown>; updated_at: string };

const db = vi.hoisted(() => ({
  session: { user: { id: "u1", email: "ada@example.com" } } as null | { user: { id: string; email: string } },
  listeners: [] as ((event: string, session: unknown) => void)[],
  insertError: null as null | { code?: string; message: string },
  inserts: [] as Record<string, unknown>[],
  profileError: null as null | { code?: string; message: string },
  /** Writes in order: "profiles upsert" / "applications insert" / "application_drafts upsert" / "application_drafts delete". */
  writes: [] as string[],
  upserts: [] as { row: Record<string, unknown>; options: unknown }[],
  invokes: [] as { name: string; body: unknown }[],
  /** The accounts' drafts, by "user/event/form". */
  drafts: new Map<string, { answers: Record<string, unknown>; updated_at: string }>(),
  /** Every request to application_drafts fails with this. */
  draftError: null as null | { code?: string; message: string },
  /** Draft requests wait for this first (to catch the page in between). */
  draftGate: null as null | Promise<void>,
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: db.session } }),
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        db.listeners.push(cb);
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      signOut: async () => {},
      signInWithOAuth: async () => ({ error: null }),
    },
    from: (table: string) => {
      if (table === "application_drafts") {
        // Like RLS: only the signed-in account's own rows.
        const filters: Record<string, unknown> = {};
        const id = () => `${filters.user_id}/${filters.event_id}/${filters.form}`;
        const mine = () => filters.user_id === db.session?.user.id;
        const run = async <V,>(f: () => V) => {
          await db.draftGate;
          return db.draftError ? { data: null, error: db.draftError } : { data: f(), error: null };
        };
        const query = {
          select: () => query,
          eq: (column: string, value: unknown) => { filters[column] = value; return query; },
          maybeSingle: () => run(() => (mine() ? db.drafts.get(id()) ?? null : null)),
          upsert: (row: Record<string, unknown>) => {
            db.writes.push("application_drafts upsert");
            return run(() => {
              if (row.user_id === db.session?.user.id) {
                db.drafts.set(`${row.user_id}/${row.event_id}/${row.form}`, { answers: row.answers as Record<string, unknown>, updated_at: new Date().toISOString() });
              }
              return null;
            });
          },
          delete: () => {
            db.writes.push("application_drafts delete");
            const del = {
              eq: (column: string, value: unknown) => { filters[column] = value; return del; },
              then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
                run(() => { if (mine()) db.drafts.delete(id()); return null; }).then(resolve, reject),
            };
            return del;
          },
        };
        return query;
      }
      const result = async () => (table === "events" ? { data: { id: "event-1" }, error: null } : { data: [], error: null });
      const query = {
        select: () => query, eq: () => query, in: () => query, order: () => query, limit: result, maybeSingle: result,
        insert: async (row: Record<string, unknown>) => {
          db.writes.push(`${table} insert`);
          db.inserts.push(row);
          return { error: db.insertError };
        },
        upsert: async (row: Record<string, unknown>, options: unknown) => {
          db.writes.push(`${table} upsert`);
          db.upserts.push({ row, options });
          return { error: db.profileError };
        },
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => result().then(resolve, reject),
      };
      return query;
    },
    functions: {
      invoke: async (name: string, options?: { body?: unknown }) => {
        db.invokes.push({ name, body: options?.body });
        return { data: { sent: 1 }, error: null };
      },
    },
  },
}));

import { AuthProvider, useAuth } from "@/context/AuthContext";
import { EVENT_CODE } from "@/portal/event";
import { draftKey, resetLeaving } from "@/portal/formDraft";
import { forgetReceivedEmailRequests } from "@/portal/receivedEmail";
import { signOutEverywhere } from "@/portal/signIn";
import HackerApplication from "./HackerApplication";
import StaffApplication from "./StaffApplication";
import { rememberSponsorJudge, sponsorJudge } from "./sponsorJudge";
import { GENDERS, GRADUATION_YEARS, HACKATHON_EXPERIENCE, HEARD_ABOUT, LEVELS_OF_STUDY, RACES, STAFF_HEARD_ABOUT } from "./formOptions";

/** This tab's copy (sessionStorage) and an older version's copy (localStorage) of u1's hacker draft. */
const HACKER_KEY = draftKey("hacker", EVENT_CODE, "u1");
const STAFF_KEY = draftKey("staff", EVENT_CODE, "u1");

const valid = {
  first_name: "Ada", last_name: "Lovelace", phone: "(858) 555-0123", gender: GENDERS[0], race_ethnicity: [RACES[0]],
  birthdate: "2000-01-01", country_of_residence: "United States", city_of_residence: "San Diego",
  level_of_study: LEVELS_OF_STUDY[0], school: "UC San Diego", major: "Data Science", graduation_year: GRADUATION_YEARS[0],
  hackathon_experience: HACKATHON_EXPERIENCE[0], attended_before: false, linkedin_url: "https://www.linkedin.com/in/ada",
  github_url: "https://github.com/ada", devpost_url: "", resume_url: "https://drive.google.com/file/d/x",
  essay_proudest_project: "The analytical engine.", essay_unique_thing: "Poetical science.", essay_goal: "Meet people.",
  funniest_joke: "", lifetime_goal: "", suggested_food: "Boba", suggested_activity: "Smash tournament",
  heard_about: [HEARD_ABOUT[0]],
  emergency_contact_name: "Anne Byron", emergency_contact_phone: "(858) 555-0199", emergency_contact_relation: "Mother",
  dietary_restrictions: "", shirt_size: "M", overnight_stay: "Maybe", team_matching: "Yes, I'm looking for a team",
  wants_travel_stipend: false, travel_region: "",
  travel_method: "", travel_distance: "", travel_stipend_reason: "", agreed_to_terms: true,
};

/** A judge's complete mentor/judge application. */
const staffDraft = {
  first_name: "Grace", last_name: "Hopper", phone: "(858) 555-0123", organization: "Navy", role_title: "Admiral",
  linkedin_url: "https://www.linkedin.com/in/grace", ucsd_affiliation: "none", applicant_type: "judge",
  judging_track: "finance", heard_about: ["DataHacks Industry Sponsor"], acknowledged_in_person_judging: true, acknowledged_in_person: true,
};

/** A draft saved on the account (from this or another device). */
const saveDraft = (form: object, which: "hacker" | "staff" = "hacker", user = "u1", savedAt = "2026-11-09T18:00:00Z") =>
  db.drafts.set(`${user}/event-1/${which}`, { answers: form as Record<string, unknown>, updated_at: savedAt } satisfies DraftRow);
const savedForm = (which: "hacker" | "staff" = "hacker", user = "u1") => db.drafts.get(`${user}/event-1/${which}`)?.answers ?? null;
/** A copy in this browser: this tab's (sessionStorage) or an older version of the site's (localStorage). */
const putCopy = (storage: Storage, key: string, form: object, savedAt = "2026-11-09T18:00:00Z") =>
  storage.setItem(key, JSON.stringify({ v: 1, savedAt, form }));
const copyOf = (storage: Storage, key = HACKER_KEY) => {
  const raw = storage.getItem(key);
  return raw ? (JSON.parse(raw).form as Record<string, unknown>) : null;
};
const draftKeys = (storage: Storage) => Object.keys(storage).filter(k => k.startsWith("datahacks.draft."));

/** Like ApplyLayout: the form opens once there's a session, and stays open if it ends. */
function Gate({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const [opened, setOpened] = useState(false);
  useEffect(() => { if (session) setOpened(true); }, [session]);
  return opened ? <>{children}</> : null;
}

function renderForm(form: "hacker" | "staff" = "hacker") {
  const path = form === "hacker" ? "/portal/apply/hacker" : "/portal/apply/mentor-judge";
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/portal/apply/hacker" element={<Gate><HackerApplication /></Gate>} />
            <Route path="/portal/apply/mentor-judge" element={<Gate><StaffApplication /></Gate>} />
            <Route path="/portal" element={<h1>portal home</h1>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetLeaving();
  db.session = { user: { id: "u1", email: "ada@example.com" } };
  db.listeners = [];
  db.insertError = null;
  db.inserts = [];
  db.profileError = null;
  db.writes = [];
  db.upserts = [];
  db.invokes = [];
  db.drafts = new Map();
  db.draftError = null;
  db.draftGate = null;
  forgetReceivedEmailRequests();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

async function mountWithSession(form: "hacker" | "staff" = "hacker") {
  const view = renderForm(form);
  await screen.findByRole("button", { name: /Submit/i });
  return view;
}

const signInEvent = (event: string, session: typeof db.session) => {
  db.session = session;
  act(() => db.listeners.forEach(cb => cb(event, session)));
};

describe("application drafts", () => {
  it("saves what's typed to the account, per event and form, after a short pause, and keeps no copy in the browser", async () => {
    await mountWithSession();
    expect(screen.getByText("Your answers are saved to your DataHacks account as you type, until you submit.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada" } });
    await waitFor(() => expect(savedForm()?.first_name).toBe("Ada"), { timeout: 2000 });
    expect(savedForm("staff")).toBeNull();
    await waitFor(() => expect(draftKeys(sessionStorage)).toEqual([]));
    expect(draftKeys(localStorage)).toEqual([]);
  });

  it("restores the account's draft when the form opens, on any device", async () => {
    saveDraft({ ...valid, essay_goal: "Ship something." });
    await mountWithSession();
    expect(screen.getByLabelText(/First name/)).toHaveValue("Ada");
    expect(screen.getByLabelText(/get out of this event/)).toHaveValue("Ship something.");
    expect(screen.getByText(/We restored the answers you saved/)).toBeInTheDocument();
    expect(db.writes).toEqual([]);
  });

  it("shows a loading line, not the form, until the account's draft is in", async () => {
    saveDraft(valid);
    let open = () => {};
    db.draftGate = new Promise<void>(resolve => { open = resolve; });
    renderForm();
    expect(await screen.findByText("Loading your saved answers…")).toBeInTheDocument();
    expect(screen.queryByLabelText(/First name/)).toBeNull();
    open();
    expect(await screen.findByLabelText(/First name/)).toHaveValue("Ada");
    expect(screen.queryByText("Loading your saved answers…")).toBeNull();
  });

  it("ignores another account's draft and answers of the wrong shape", async () => {
    saveDraft({ ...valid, first_name: "Someone else" }, "hacker", "u2");
    saveDraft({ last_name: 42, race_ethnicity: "not a list" });
    await mountWithSession();
    expect(screen.getByLabelText(/First name/)).toHaveValue("");
    expect(screen.getByLabelText(/Last name/)).toHaveValue("");
  });

  it("moves an older version's draft from this browser's localStorage to the account, and deletes it here", async () => {
    putCopy(localStorage, HACKER_KEY, { ...valid, essay_goal: "From the old site." });
    await mountWithSession();
    expect(screen.getByLabelText(/get out of this event/)).toHaveValue("From the old site.");
    await waitFor(() => expect(savedForm()?.essay_goal).toBe("From the old site."), { timeout: 2000 });
    await waitFor(() => expect(localStorage.getItem(HACKER_KEY)).toBeNull());
  });

  it("prefers the account's newer draft to an older copy in this browser, which is deleted", async () => {
    saveDraft({ ...valid, essay_goal: "From my phone." }, "hacker", "u1", "2026-12-01T10:00:00Z");
    putCopy(localStorage, HACKER_KEY, { ...valid, essay_goal: "From the old site." }, "2026-11-20T10:00:00Z");
    await mountWithSession();
    expect(screen.getByLabelText(/get out of this event/)).toHaveValue("From my phone.");
    await waitFor(() => expect(localStorage.getItem(HACKER_KEY)).toBeNull());
    expect(db.writes).toEqual([]);
  });

  it("deletes this browser's copies after a successful submit, with no draft saved after the application", async () => {
    saveDraft(valid);
    putCopy(sessionStorage, HACKER_KEY, valid, "2026-11-01T00:00:00Z");
    await mountWithSession();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada B." } });
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0]).toMatchObject({ first_name: "Ada B.", user_id: "u1", email: "ada@example.com" });
    expect(db.writes.slice(db.writes.indexOf("applications insert") + 1)).toEqual([]);
    expect(draftKeys(sessionStorage)).toEqual([]);
    expect(draftKeys(localStorage)).toEqual([]);
  });

  it("waits for a save under way before submitting, so it can't land after the application", async () => {
    saveDraft(valid);
    await mountWithSession();
    let open = () => {};
    db.draftGate = new Promise<void>(resolve => { open = resolve; });
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada B." } });
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(db.writes).toEqual(["application_drafts upsert"]));
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(db.inserts).toHaveLength(0);
    open();
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.writes).toEqual(["application_drafts upsert", "profiles upsert", "applications insert"]);
  });

  it("signing out with no form open moves this account's older drafts to it, then leaves no drafts in the browser", async () => {
    putCopy(localStorage, HACKER_KEY, valid);
    putCopy(localStorage, STAFF_KEY, staffDraft);
    putCopy(localStorage, draftKey("hacker", EVENT_CODE, "u2"), { ...valid, first_name: "Someone else" });
    localStorage.setItem("datahacks.waiverSigned", "1");
    await signOutEverywhere();
    expect(savedForm()?.first_name).toBe("Ada");
    expect(savedForm("staff")?.first_name).toBe("Grace");
    expect(savedForm("hacker", "u2")).toBeNull();
    expect(draftKeys(localStorage)).toEqual([]);
    expect(localStorage.getItem("datahacks.waiverSigned")).toBeNull();
  });

  it("signing out with the form open saves the latest answers to the account, then nothing is left in the browser", async () => {
    saveDraft(valid);
    localStorage.setItem("datahacks.waiverSigned", "1");
    localStorage.setItem("sb-auth-auth-token", "{}");
    await mountWithSession();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada B." } });
    await act(async () => { await signOutEverywhere(); });
    expect(savedForm()?.first_name).toBe("Ada B.");
    expect(savedForm()?.essay_goal).toBe(valid.essay_goal);
    expect(localStorage.getItem("datahacks.waiverSigned")).toBeNull();
    expect(localStorage.getItem("sb-auth-auth-token")).toBeNull();
    // The form hears about the sign-out afterwards, and is still typed in before the page goes: nothing is kept here.
    signInEvent("SIGNED_OUT", null);
    expect(await screen.findByText(/You were signed out\./)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada C." } });
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(draftKeys(sessionStorage)).toEqual([]);
    expect(draftKeys(localStorage)).toEqual([]);
  });

  it("signing out keeps nothing in the browser even when the account can't be reached", async () => {
    saveDraft(valid);
    await mountWithSession();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada B." } });
    db.draftError = { code: "", message: "TypeError: Failed to fetch" };
    await act(async () => { await signOutEverywhere(); });
    expect(draftKeys(sessionStorage)).toEqual([]);
    expect(draftKeys(localStorage)).toEqual([]);
  });

  it("asks before leaving the page while there are unsubmitted answers", async () => {
    await mountWithSession();
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada" } });
    expect(leave()).toBe(true);
    // ...and saves first: this tab keeps them right away (a reload brings them back), and the account gets them.
    expect(copyOf(sessionStorage)?.first_name).toBe("Ada");
    await waitFor(() => expect(savedForm()?.first_name).toBe("Ada"));
    await waitFor(() => expect(draftKeys(sessionStorage)).toEqual([]));
  });

  it("start over clears the restored answers and deletes the account's draft", async () => {
    saveDraft(valid);
    await mountWithSession();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(screen.getByLabelText(/First name/)).toHaveValue("");
    await waitFor(() => expect(savedForm()).toBeNull());
    expect(db.writes).toEqual(["application_drafts delete"]);
  });

  it("keeps the mentor/judge form's answers too, with the email from the account", async () => {
    saveDraft({ first_name: "Grace", email: "spoof@example.com" }, "staff");
    await mountWithSession("staff");
    expect(screen.getByLabelText(/First name/)).toHaveValue("Grace");
    expect(screen.getByLabelText(/^Email/)).toHaveValue("ada@example.com");
  });
});

describe("when the account can't be reached", () => {
  it("the form opens anyway, says so, and keeps the answers in this tab until it can save them", async () => {
    db.draftError = { code: "", message: "TypeError: Failed to fetch" };
    const view = await mountWithSession();
    expect(screen.getByText(/couldn't save your answers to your DataHacks account just now, so they're only kept in this tab/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada" } });
    await waitFor(() => expect(copyOf(sessionStorage)?.first_name).toBe("Ada"), { timeout: 2000 });
    expect(db.writes).toEqual([]);

    // Reloading once it's back: the answers come back from this tab and go to the account.
    view.unmount();
    db.draftError = null;
    await mountWithSession();
    expect(screen.getByLabelText(/First name/)).toHaveValue("Ada");
    await waitFor(() => expect(savedForm()?.first_name).toBe("Ada"), { timeout: 2000 });
    await waitFor(() => expect(draftKeys(sessionStorage)).toEqual([]));
    expect(screen.queryByText(/only kept in this tab/)).toBeNull();
  });

  it("a save that fails says so, and the next one that works clears it", async () => {
    await mountWithSession();
    db.draftError = { code: "", message: "TypeError: Failed to fetch" };
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada" } });
    expect(await screen.findByText(/only kept in this tab/, {}, { timeout: 2000 })).toBeInTheDocument();
    expect(copyOf(sessionStorage)?.first_name).toBe("Ada");
    db.draftError = null;
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: "Lovelace" } });
    await waitFor(() => expect(savedForm()?.last_name).toBe("Lovelace"), { timeout: 2000 });
    expect(screen.queryByText(/only kept in this tab/)).toBeNull();
    expect(draftKeys(sessionStorage)).toEqual([]);
  });
});

describe("the \"we've received your application\" email", () => {
  it("the hacker form asks the server for it once the application is in, with nothing about who or what", async () => {
    saveDraft(valid);
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.invokes).toEqual([{ name: "send-received-email", body: {} }]);
  });

  it("so does the mentor/judge form", async () => {
    saveDraft(staffDraft, "staff");
    await mountWithSession("staff");
    fireEvent.submit(screen.getByRole("button", { name: /Submit Application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts[0]).toMatchObject({ applicant_type: "judge", heard_about: ["DataHacks Industry Sponsor"] });
    expect(db.invokes).toEqual([{ name: "send-received-email", body: {} }]);
  });

  it("isn't asked for when the submit fails", async () => {
    saveDraft(valid);
    db.insertError = { code: "23505", message: "duplicate key value violates unique constraint" };
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    await screen.findByRole("alert");
    expect(db.invokes).toEqual([]);
  });
});

describe("the mentor/judge form's \"How did you hear about DataHacks?\"", () => {
  const submit = () => fireEvent.submit(screen.getByRole("button", { name: /Submit Application/ }).closest("form")!);
  const question = () => screen.getByRole("button", { name: /How did you hear about DataHacks/ });

  it("offers the mentor/judge list, in order, not the hacker one", async () => {
    await mountWithSession("staff");
    fireEvent.click(question());
    const menu = question().closest(".sp-multiselect")!.querySelector(".sp-multiselect-menu")!;
    expect([...menu.querySelectorAll("label")].map(option => option.textContent)).toEqual(STAFF_HEARD_ABOUT);
    expect(screen.queryByLabelText("Instagram")).toBeNull();
  });

  it("is required, and every answer picked goes in with the application", async () => {
    saveDraft({ ...staffDraft, heard_about: [] }, "staff");
    await mountWithSession("staff");
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Tell us how you heard about DataHacks.");
    expect(question()).toHaveAttribute("aria-invalid", "true");
    expect(db.inserts).toEqual([]);

    fireEvent.click(question());
    fireEvent.click(screen.getByLabelText("DataHacks Industry Sponsor"));
    fireEvent.click(screen.getByLabelText("MLH email"));
    submit();
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts[0]).toMatchObject({ heard_about: ["MLH email", "DataHacks Industry Sponsor"] });
  });

  it("is kept in the draft and restored", async () => {
    const view = await mountWithSession("staff");
    fireEvent.click(question());
    fireEvent.click(screen.getByLabelText("IEEE Member"));
    await waitFor(() => expect(savedForm("staff")?.heard_about).toEqual(["IEEE Member"]), { timeout: 2000 });
    view.unmount();
    await mountWithSession("staff");
    expect(question()).toHaveTextContent("IEEE Member");
  });
});

describe("the mentor/judge form's note for judges", () => {
  const note = /Judging for a DataHacks sponsor\? Pick Sponsor challenge and you'll judge only that sponsor's challenge\. Everyone else judges one of the five tracks\./;

  it("shows with the judging-track question for judges and for both, not for mentors", async () => {
    await mountWithSession("staff");
    expect(screen.queryByText(note)).toBeNull();
    fireEvent.click(screen.getByLabelText("Mentor"));
    expect(screen.queryByText(note)).toBeNull();
    fireEvent.click(screen.getByLabelText("Judge"));
    expect(screen.getByText(note).closest("fieldset")).toHaveAttribute("id", "field-judging_track");
    fireEvent.click(screen.getByLabelText("Both"));
    expect(screen.getByText(note)).toBeInTheDocument();
  });
});

describe("a sponsor's judge link (/apply/mentor-judge/?sponsor=Name)", () => {
  const TRACKS = ["Social Good", "Biotech & Life Sciences", "Defense & Cybersecurity", "Finance", "Entertainment"];
  const submit = () => fireEvent.submit(screen.getByRole("button", { name: /Submit Application/ }).closest("form")!);
  const company = () => screen.getByLabelText(/Company \/ lab you work for/) as HTMLInputElement;
  const heardAbout = () => screen.getByRole("button", { name: /How did you hear about DataHacks/ });

  it("starts the form with Sponsor challenge picked, the sponsor ticked and the company filled in", async () => {
    rememberSponsorJudge(new URLSearchParams("sponsor=Pax Historia"));
    await mountWithSession("staff");
    expect(company().value).toBe("Pax Historia");
    expect(heardAbout()).toHaveTextContent("DataHacks Industry Sponsor");
    fireEvent.click(screen.getByLabelText("Judge"));
    expect(screen.getByLabelText("Sponsor challenge")).toBeChecked();
  });

  it("hides nothing: the five tracks stay, and any answer can be changed", async () => {
    rememberSponsorJudge(new URLSearchParams("sponsor=Pax Historia"));
    await mountWithSession("staff");
    fireEvent.click(screen.getByLabelText("Both"));
    for (const track of TRACKS) expect(screen.getByLabelText(track)).not.toBeChecked();
    fireEvent.click(screen.getByLabelText("Entertainment"));
    expect(screen.getByLabelText("Entertainment")).toBeChecked();
    expect(screen.getByLabelText("Sponsor challenge")).not.toBeChecked();
    fireEvent.change(company(), { target: { value: "Pax Historia Inc." } });
    expect(company().value).toBe("Pax Historia Inc.");
  });

  it("goes in with the application, and the device forgets the link once it's sent", async () => {
    const rest = Object.fromEntries(Object.entries(staffDraft).filter(([k]) => !["judging_track", "heard_about", "organization"].includes(k)));
    saveDraft(rest, "staff");
    rememberSponsorJudge(new URLSearchParams("sponsor=Pax Historia"));
    await mountWithSession("staff");
    submit();
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts[0]).toMatchObject({
      applicant_type: "judge", judging_track: "sponsor_challenge", organization: "Pax Historia", heard_about: ["DataHacks Industry Sponsor"],
    });
    expect(sponsorJudge()).toBeNull();
  });

  it("works without a name (?sponsor alone), leaving the company to them", async () => {
    rememberSponsorJudge(new URLSearchParams("sponsor"));
    await mountWithSession("staff");
    expect(company().value).toBe("");
    fireEvent.click(screen.getByLabelText("Judge"));
    expect(screen.getByLabelText("Sponsor challenge")).toBeChecked();
  });

  it("doesn't touch the form without one", async () => {
    await mountWithSession("staff");
    expect(company().value).toBe("");
    fireEvent.click(screen.getByLabelText("Judge"));
    for (const track of [...TRACKS, "Sponsor challenge"]) expect(screen.getByLabelText(track)).not.toBeChecked();
  });

  it("anyone can pick Sponsor challenge themselves", async () => {
    saveDraft({ ...staffDraft, judging_track: "" }, "staff");
    await mountWithSession("staff");
    fireEvent.click(screen.getByLabelText("Sponsor challenge"));
    submit();
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts[0]).toMatchObject({ judging_track: "sponsor_challenge", organization: "Navy" });
  });
});

describe("signed out mid-form", () => {
  it("keeps the answers on screen and in this tab, says so, and saves them to the account once it's back", async () => {
    saveDraft(valid);
    await mountWithSession();
    // Another tab signed out, then this tab heard about it.
    signInEvent("SIGNED_OUT", null);
    expect(await screen.findByText(/You were signed out\./)).toBeInTheDocument();
    expect(screen.getByText("Sign in again to continue. Your answers are kept in this tab until you do.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeInTheDocument();
    expect(screen.getByLabelText(/First name/)).toHaveValue("Ada");
    expect(screen.getByRole("button", { name: /Submit application/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada B." } });
    await waitFor(() => expect(copyOf(sessionStorage)?.first_name).toBe("Ada B."), { timeout: 2000 });
    expect(savedForm()?.first_name).toBe("Ada");

    signInEvent("SIGNED_IN", { user: { id: "u1", email: "ada@example.com" } });
    await waitFor(() => expect(savedForm()?.first_name).toBe("Ada B."));
    await waitFor(() => expect(draftKeys(sessionStorage)).toEqual([]));
  });

  it("\"Sign in again\" comes back to the form with the answers from this tab, and saves them to the account", async () => {
    saveDraft(valid);
    const view = await mountWithSession();
    signInEvent("SIGNED_OUT", null);
    fireEvent.change(await screen.findByLabelText(/First name/), { target: { value: "Ada B." } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(copyOf(sessionStorage)?.first_name).toBe("Ada B.");
    // Google sends this tab back signed in, and the form opens again.
    view.unmount();
    db.session = { user: { id: "u1", email: "ada@example.com" } };
    await mountWithSession();
    expect(screen.getByLabelText(/First name/)).toHaveValue("Ada B.");
    await waitFor(() => expect(savedForm()?.first_name).toBe("Ada B."), { timeout: 2000 });
    await waitFor(() => expect(draftKeys(sessionStorage)).toEqual([]));
  });

  it("never saves one account's answers to another: another tab's account gets nothing", async () => {
    saveDraft(valid);
    const view = await mountWithSession();
    signInEvent("SIGNED_IN", { user: { id: "u2", email: "bea@example.com" } });
    expect(await screen.findByText("This browser is now signed in as bea@example.com.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada B." } });
    await waitFor(() => expect(copyOf(sessionStorage)?.first_name).toBe("Ada B."), { timeout: 2000 });
    expect(savedForm("hacker", "u2")).toBeNull();
    expect(savedForm()?.first_name).toBe("Ada");
    expect(db.writes).toEqual([]);
    // And the form for that other account doesn't pick up the first one's answers.
    view.unmount();
    await mountWithSession();
    expect(screen.getByLabelText(/First name/)).toHaveValue("");
  });

  it("an expired sign-in found on submit shows the same notice, not the raw error", async () => {
    saveDraft(valid);
    db.insertError = { code: "PGRST301", message: "JWT expired" };
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText(/You were signed out\./)).toBeInTheDocument();
    expect(screen.queryByText(/JWT/)).toBeNull();
    expect(savedForm()?.first_name).toBe("Ada");
  });
});

describe("the account's profile row (applications.user_id references profiles)", () => {
  it("the hacker form makes sure it exists, without overwriting one, before saving the application", async () => {
    saveDraft(valid);
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.writes).toEqual(["profiles upsert", "applications insert"]);
    expect(db.upserts).toEqual([{ row: { id: "u1", email: "ada@example.com" }, options: { onConflict: "id", ignoreDuplicates: true } }]);
  });

  it("so does the mentor/judge form", async () => {
    saveDraft(staffDraft, "staff");
    await mountWithSession("staff");
    fireEvent.submit(screen.getByRole("button", { name: /Submit Application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.writes).toEqual(["profiles upsert", "applications insert"]);
  });

  it("if that fails, the application still goes in", async () => {
    saveDraft(valid);
    db.profileError = { code: "", message: "TypeError: Load failed" };
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts).toHaveLength(1);
  });

  it("a missing profile the database still refuses (23503) says so, not \"something went wrong\"", async () => {
    saveDraft(valid);
    db.profileError = { code: "", message: "TypeError: Load failed" };
    db.insertError = { code: "23503", message: 'insert or update on table "applications" violates foreign key constraint "applications_user_id_fkey"' };
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    const alert = await screen.findByText(/couldn't finish setting up your DataHacks account/);
    expect(alert).toHaveTextContent("Your answers are still saved.");
    expect(screen.queryByText(/Something went wrong on our side/)).toBeNull();
    expect(screen.getByLabelText(/First name/)).toHaveValue("Ada");
  });
});

describe("submit errors", () => {
  it("says applications are closed, not that answers are missing", async () => {
    saveDraft(valid);
    db.insertError = { code: "23514", message: "Applications for DataHacks 2027 aren't open right now." };
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    const alert = await screen.findByText(/Applications for DataHacks 2027 aren't open right now\./);
    expect(alert).toHaveTextContent("Your answers are still saved.");
    expect(screen.queryByText(/missing or in a format/)).toBeNull();
    // A draft can't get around it: the submit is the same insert, and the draft stays for later.
    expect(savedForm()?.first_name).toBe("Ada");
  });

  it("a network failure is plain English, and the answers stay", async () => {
    saveDraft(valid);
    db.insertError = { code: "", message: "TypeError: Failed to fetch" };
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText(/couldn't reach DataHacks/)).toBeInTheDocument();
    expect(screen.queryByText(/TypeError/)).toBeNull();
    expect(screen.getByLabelText(/First name/)).toHaveValue("Ada");
    expect(savedForm()?.first_name).toBe("Ada");
  });

  it("focuses and marks the field a form-level problem is about", async () => {
    saveDraft({ ...valid, linkedin_url: "http://linkedin.com/in/ada" });
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    const field = screen.getByLabelText(/LinkedIn profile/);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field.closest("label")).toHaveClass("sp-field-error");
    expect(screen.getByRole("alert")).toHaveTextContent(/starting with https/);
    await waitFor(() => expect(document.activeElement).toBe(field));
    // Fixing it clears the mark.
    fireEvent.change(field, { target: { value: "https://linkedin.com/in/ada" } });
    expect(field).not.toHaveAttribute("aria-invalid");
  });

  it("needs a suggested food and activity: only spaces is pointed at, not sent", async () => {
    saveDraft({ ...valid, suggested_food: "   ", suggested_activity: "" });
    await mountWithSession();
    const form = screen.getByRole("button", { name: /Submit application/ }).closest("form")!;
    fireEvent.submit(form);
    const food = screen.getByLabelText(/Suggest a food item we should have/);
    expect(food).toHaveAttribute("aria-invalid", "true");
    expect(food.closest("label")).toHaveClass("sp-field-error");
    expect(screen.getByRole("alert")).toHaveTextContent("Suggest a food item we should have at DataHacks.");
    await waitFor(() => expect(document.activeElement).toBe(food));
    expect(db.inserts).toHaveLength(0);

    fireEvent.change(food, { target: { value: "Tacos" } });
    expect(food).not.toHaveAttribute("aria-invalid");
    fireEvent.submit(form);
    const activity = screen.getByLabelText(/Suggest an activity we should run/);
    expect(activity).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Suggest an activity we should run at DataHacks.");
    await waitFor(() => expect(document.activeElement).toBe(activity));
    expect(db.inserts).toHaveLength(0);
  });

  it("keeps the suggestions in the draft and saves them on one line", async () => {
    saveDraft({ ...valid, suggested_food: "Poke bowls" });
    await mountWithSession();
    const food = screen.getByLabelText(/Suggest a food item we should have/);
    expect(food).toHaveValue("Poke bowls");
    expect(food).toHaveAttribute("maxLength", "150");
    expect(food).toBeRequired();
    const activity = screen.getByLabelText(/Suggest an activity we should run/);
    expect(activity).toHaveValue("Smash tournament");
    fireEvent.change(activity, { target: { value: "  Karaoke\tnight " } });
    await waitFor(() => expect(savedForm()?.suggested_activity).toBe("  Karaoke\tnight "), { timeout: 2000 });
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts[0]).toMatchObject({ suggested_food: "Poke bowls", suggested_activity: "Karaoke night" });
  });

  it("saves the event details as the database's codes, marked as the applicant's own answers", async () => {
    saveDraft({ ...valid, emergency_contact_name: "  Anne\tByron ", dietary_restrictions: "  Peanuts\nShellfish  " });
    await mountWithSession();
    expect(screen.getByLabelText(/Emergency contact's name/)).toBeRequired();
    expect(screen.getByLabelText(/T-shirt size/)).toHaveValue("M");
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts[0]).toMatchObject({
      emergency_contact_name: "Anne Byron", emergency_contact_phone: "(858) 555-0199", emergency_contact_relation: "Mother",
      dietary_restrictions: "Peanuts\nShellfish", shirt_size: "M", overnight_stay: "maybe", team_matching: "looking_for_team",
      logistics_source: "applicant",
    });
  });

  it("takes phone numbers from abroad, saved as + and the digits", async () => {
    saveDraft({ ...valid, phone: "+90 507 101 36 40", emergency_contact_phone: "+44 20 7946 0958" });
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts[0]).toMatchObject({ phone: "+905071013640", emergency_contact_phone: "+442079460958" });
  });

  it("leaves dietary restrictions out when blank", async () => {
    saveDraft(valid);
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts[0]).toMatchObject({ dietary_restrictions: null });
  });

  it("needs an emergency contact: a name of only spaces or a short phone is pointed at, not sent", async () => {
    saveDraft({ ...valid, emergency_contact_name: "   " });
    await mountWithSession();
    const form = screen.getByRole("button", { name: /Submit application/ }).closest("form")!;
    fireEvent.submit(form);
    const name = screen.getByLabelText(/Emergency contact's name/);
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Tell us who to contact in an emergency.");
    expect(db.inserts).toHaveLength(0);

    fireEvent.change(name, { target: { value: "Anne Byron" } });
    fireEvent.change(screen.getByLabelText(/Emergency contact's phone/), { target: { value: "858555" } });
    fireEvent.submit(form);
    expect(screen.getByLabelText(/Emergency contact's phone/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent(/emergency contact's phone: Enter a 10-digit phone number/);
    expect(db.inserts).toHaveLength(0);
  });
});
