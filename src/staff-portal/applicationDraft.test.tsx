import { useEffect, useState } from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The hacker and mentor/judge forms keep a draft of what's typed (localStorage, per
// account and event), restore it, delete it after submitting (signing out keeps it),
// and keep the answers on screen when the session ends mid-form. Before saving an
// application they make sure the account's profiles row exists (portal/profile.ts).

const db = vi.hoisted(() => ({
  session: { user: { id: "u1", email: "ada@example.com" } } as null | { user: { id: string; email: string } },
  listeners: [] as ((event: string, session: unknown) => void)[],
  insertError: null as null | { code?: string; message: string },
  inserts: [] as Record<string, unknown>[],
  profileError: null as null | { code?: string; message: string },
  /** Writes in order: "profiles upsert" / "applications insert". */
  writes: [] as string[],
  upserts: [] as { row: Record<string, unknown>; options: unknown }[],
  invokes: [] as { name: string; body: unknown }[],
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

const saveDraft = (form: object, key = HACKER_KEY) =>
  localStorage.setItem(key, JSON.stringify({ v: 1, savedAt: "2026-11-09T18:00:00Z", form }));
const savedForm = (key = HACKER_KEY) => {
  const raw = localStorage.getItem(key);
  return raw ? (JSON.parse(raw).form as Record<string, unknown>) : null;
};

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
  resetLeaving();
  db.session = { user: { id: "u1", email: "ada@example.com" } };
  db.listeners = [];
  db.insertError = null;
  db.inserts = [];
  db.profileError = null;
  db.writes = [];
  db.upserts = [];
  db.invokes = [];
  forgetReceivedEmailRequests();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

async function mountWithSession(form: "hacker" | "staff" = "hacker") {
  const view = renderForm(form);
  await screen.findByRole("button", { name: /Submit/i });
  return view;
}

describe("application drafts", () => {
  it("saves what's typed, per account and event, after a short pause", async () => {
    await mountWithSession();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada" } });
    await waitFor(() => expect(savedForm(draftKey("hacker", EVENT_CODE, "u1"))?.first_name).toBe("Ada"), { timeout: 2000 });
    expect(HACKER_KEY.startsWith("datahacks.draft.")).toBe(true); // signOutEverywhere keeps datahacks.draft.*
  });

  it("restores a saved draft when the form opens again", async () => {
    saveDraft({ ...valid, essay_goal: "Ship something." });
    await mountWithSession();
    expect(screen.getByLabelText(/First name/)).toHaveValue("Ada");
    expect(screen.getByLabelText(/get out of this event/)).toHaveValue("Ship something.");
    expect(screen.getByText(/We restored the answers you saved/)).toBeInTheDocument();
  });

  it("ignores another account's draft and answers of the wrong shape", async () => {
    saveDraft({ ...valid, first_name: "Someone else" }, draftKey("hacker", EVENT_CODE, "u2"));
    saveDraft({ last_name: 42, race_ethnicity: "not a list" });
    await mountWithSession();
    expect(screen.getByLabelText(/First name/)).toHaveValue("");
    expect(screen.getByLabelText(/Last name/)).toHaveValue("");
  });

  it("deletes the draft after a successful submit", async () => {
    saveDraft(valid);
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0]).toMatchObject({ first_name: "Ada", user_id: "u1", email: "ada@example.com" });
    expect(localStorage.getItem(HACKER_KEY)).toBeNull();
  });

  it("signing out with no form open keeps every saved draft, and clears the rest", async () => {
    saveDraft(valid);
    saveDraft(staffDraft, STAFF_KEY);
    localStorage.setItem("datahacks.waiverSigned", "1");
    await signOutEverywhere();
    expect(savedForm()?.first_name).toBe("Ada");
    expect(savedForm(STAFF_KEY)?.first_name).toBe("Grace");
    expect(localStorage.getItem("datahacks.waiverSigned")).toBeNull();
  });

  it("survives signing out, with the latest answers, while the rest of the portal's settings go", async () => {
    saveDraft(valid);
    localStorage.setItem("datahacks.waiverSigned", "1");
    localStorage.setItem("sb-auth-auth-token", "{}");
    await mountWithSession();
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada B." } });
    await act(async () => { await signOutEverywhere(); });
    expect(localStorage.getItem("datahacks.waiverSigned")).toBeNull();
    expect(localStorage.getItem("sb-auth-auth-token")).toBeNull();
    await waitFor(() => expect(savedForm()?.first_name).toBe("Ada B."), { timeout: 2000 });
    expect(savedForm()?.essay_goal).toBe(valid.essay_goal);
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
    // ...and saves first, so even leaving right away keeps the answer.
    expect(savedForm()?.first_name).toBe("Ada");
  });

  it("start over clears the restored answers", async () => {
    saveDraft(valid);
    await mountWithSession();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(screen.getByLabelText(/First name/)).toHaveValue("");
    expect(localStorage.getItem(HACKER_KEY)).toBeNull();
  });

  it("keeps the mentor/judge form's answers too, with the email from the account", async () => {
    saveDraft({ first_name: "Grace", email: "spoof@example.com" }, draftKey("staff", EVENT_CODE, "u1"));
    await mountWithSession("staff");
    expect(screen.getByLabelText(/First name/)).toHaveValue("Grace");
    expect(screen.getByLabelText(/^Email/)).toHaveValue("ada@example.com");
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
    saveDraft(staffDraft, STAFF_KEY);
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
    saveDraft({ ...staffDraft, heard_about: [] }, STAFF_KEY);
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
    await waitFor(() => expect(savedForm(STAFF_KEY)?.heard_about).toEqual(["IEEE Member"]), { timeout: 2000 });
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
    saveDraft(rest, STAFF_KEY);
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
    saveDraft({ ...staffDraft, judging_track: "" }, STAFF_KEY);
    await mountWithSession("staff");
    fireEvent.click(screen.getByLabelText("Sponsor challenge"));
    submit();
    expect(await screen.findByText("portal home")).toBeInTheDocument();
    expect(db.inserts[0]).toMatchObject({ judging_track: "sponsor_challenge", organization: "Navy" });
  });
});

describe("signed out mid-form", () => {
  it("keeps the answers on screen, says so, and saves the draft again", async () => {
    saveDraft(valid);
    await mountWithSession();
    // Another tab's sign-out cleared storage, then this tab heard about it.
    localStorage.removeItem(HACKER_KEY);
    db.session = null;
    act(() => db.listeners.forEach(cb => cb("SIGNED_OUT", null)));
    expect(await screen.findByText(/You were signed out\./)).toBeInTheDocument();
    expect(screen.getByText(/your answers are saved on this device/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeInTheDocument();
    expect(screen.getByLabelText(/First name/)).toHaveValue("Ada");
    expect(screen.getByRole("button", { name: /Submit application/ })).toBeDisabled();
    await waitFor(() => expect(savedForm()?.first_name).toBe("Ada"));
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
    saveDraft(staffDraft, STAFF_KEY);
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
    expect(alert).toHaveTextContent("Your answers are saved on this device.");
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
    expect(alert).toHaveTextContent("Your answers are saved on this device.");
    expect(screen.queryByText(/missing or in a format/)).toBeNull();
  });

  it("a network failure is plain English, and the answers stay", async () => {
    saveDraft(valid);
    db.insertError = { code: "", message: "TypeError: Failed to fetch" };
    await mountWithSession();
    fireEvent.submit(screen.getByRole("button", { name: /Submit application/ }).closest("form")!);
    expect(await screen.findByText(/couldn't reach DataHacks/)).toBeInTheDocument();
    expect(screen.queryByText(/TypeError/)).toBeNull();
    expect(screen.getByLabelText(/First name/)).toHaveValue("Ada");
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
