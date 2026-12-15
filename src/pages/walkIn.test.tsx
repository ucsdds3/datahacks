import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import WalkIn from "./WalkIn";
import { EMPTY_FORM, submitArgs, tokenFrom, validate, walkInLink, type WalkInForm } from "./walkInData";
import { DOCUSIGN } from "@/staff-portal/config";

// Everyone here is made up.
const TOKEN = "0123456789abcdef".repeat(4);
const GOOD: WalkInForm = {
  first_name: " Wren ", last_name: "Walker", email: " Wren@Example.com ", school: "Example State University", is_18_plus: true,
  emergency_contact_name: "Pat Walker", emergency_contact_phone: "(858) 555-0142", dietary_restrictions: "",
};

describe("the walk-in form's rules", () => {
  it("accepts a complete form", () => {
    expect(validate(GOOD)).toBeNull();
  });

  it("points at the first thing wrong, top to bottom", () => {
    expect(validate(EMPTY_FORM)?.field).toBe("first_name");
    expect(validate({ ...GOOD, last_name: "  " })?.field).toBe("last_name");
    expect(validate({ ...GOOD, email: "wren" })?.field).toBe("email");
    expect(validate({ ...GOOD, email: "wren@example.com,other@example.com" })?.field).toBe("email");
    expect(validate({ ...GOOD, school: "" })?.field).toBe("school");
    expect(validate({ ...GOOD, emergency_contact_name: "" })?.field).toBe("emergency_contact_name");
    expect(validate({ ...GOOD, emergency_contact_phone: "555-0142" })?.field).toBe("emergency_contact_phone");
    expect(validate({ ...GOOD, dietary_restrictions: "x".repeat(301) })?.field).toBe("dietary_restrictions");
    expect(validate({ ...GOOD, is_18_plus: false })).toEqual({ field: "is_18_plus", message: "You must be 18 or older to take part." });
  });

  it("refuses names over the database's limit and control characters", () => {
    expect(validate({ ...GOOD, first_name: "a".repeat(101) })?.field).toBe("first_name");
    expect(validate({ ...GOOD, school: "Example\tUniversity" })?.field).toBe("school");
  });

  it("takes an international emergency number and stores it without spaces", () => {
    const form = { ...GOOD, emergency_contact_phone: "+44 20 7946 0958" };
    expect(validate(form)).toBeNull();
    expect(submitArgs(TOKEN, form).p_emergency_contact_phone).toBe("+442079460958");
  });

  it("sends trimmed values, a lower-case email, and null for no dietary answer", () => {
    expect(submitArgs(TOKEN, GOOD)).toEqual({
      p_token: TOKEN, p_first_name: "Wren", p_last_name: "Walker", p_email: "wren@example.com", p_school: "Example State University",
      p_is_18_plus: true, p_emergency_contact_name: "Pat Walker", p_emergency_contact_phone: "(858) 555-0142", p_dietary_restrictions: null,
    });
  });

  it("reads the secret from the address, and only a real one", () => {
    expect(tokenFrom(`?k=${TOKEN}`)).toBe(TOKEN);
    expect(tokenFrom("?k=short")).toBeNull();
    expect(tokenFrom(`?k=${TOKEN.toUpperCase()}`)).toBeNull();
    expect(tokenFrom("")).toBeNull();
    expect(walkInLink("https://example.com/", TOKEN)).toBe(`https://example.com/walkin?k=${TOKEN}`);
  });
});

describe("the walk-in page", () => {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  let answers: Record<string, unknown>;

  beforeEach(() => {
    calls.length = 0;
    answers = { walk_in_link_open: { open: true, event_name: "DataHacks 2027" }, submit_walk_in: { status: "ok", code: "DH27-H412" } };
    vi.stubEnv("VITE_SUPABASE_URL", "https://db.example.com");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "sb_publishable_test");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => {
      const name = url.split("/rpc/")[1];
      calls.push({ name, body: JSON.parse(init.body) });
      return { ok: true, status: 200, json: async () => answers[name] };
    }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const open = (search = `?k=${TOKEN}`) => render(<MemoryRouter initialEntries={[`/walkin${search}`]}><WalkIn /></MemoryRouter>);
  const fill = async () => {
    await screen.findByRole("heading", { name: "Walk-in registration" });
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Wren" } });
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: "Walker" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "Wren@Example.com" } });
    fireEvent.change(screen.getByLabelText("School"), { target: { value: "Example State University" } });
    fireEvent.change(screen.getByLabelText("Emergency contact's name"), { target: { value: "Pat Walker" } });
    fireEvent.change(screen.getByLabelText("Emergency contact's phone number"), { target: { value: "8585550142" } });
  };
  const submits = () => calls.filter(c => c.name === "submit_walk_in");

  it("without a secret in the address, says the link isn't active and asks nothing", () => {
    open("");
    expect(screen.getByRole("heading", { name: "This link isn't active" })).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it("says so when the link is switched off", async () => {
    answers.walk_in_link_open = { open: false };
    open();
    expect(await screen.findByRole("heading", { name: "This link isn't active" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Register" })).toBeNull();
  });

  it("asks only the short list of questions", async () => {
    open();
    await screen.findByRole("heading", { name: "Walk-in registration" });
    expect(screen.getByText("DataHacks 2027")).toBeInTheDocument();
    expect(screen.getAllByRole("textbox").map(i => i.id)).toEqual(["wk-first", "wk-last", "wk-email", "wk-school", "wk-ec-name", "wk-ec-phone", "wk-diet"]);
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "I am 18 or older" })).not.toBeChecked();
  });

  it("doesn't send until 18+ is ticked, and says why", async () => {
    open();
    await fill();
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You must be 18 or older to take part.");
    expect(submits()).toHaveLength(0);
  });

  it("points at a bad email without sending", async () => {
    open();
    await fill();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "wren" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "I am 18 or older" }));
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a valid email address.");
    expect(screen.getByLabelText(/^Email/)).toHaveAttribute("aria-invalid", "true");
    expect(submits()).toHaveLength(0);
  });

  it("registers, then shows the code, its QR code and the waiver link with their name and email", async () => {
    open();
    await fill();
    fireEvent.click(screen.getByRole("checkbox", { name: "I am 18 or older" }));
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    expect(await screen.findByRole("heading", { name: "You're registered" })).toBeInTheDocument();
    expect(submits()).toHaveLength(1);
    expect(submits()[0].body).toMatchObject({ p_token: TOKEN, p_email: "wren@example.com", p_is_18_plus: true, p_emergency_contact_phone: "(858) 555-0142" });
    expect(screen.getByTestId("walkin-code")).toHaveTextContent("DH27-H412");
    expect(screen.getByRole("img", { name: "Check-in code DH27-H412" })).toBeInTheDocument();
    const waiver = screen.getByRole("link", { name: /Sign the waiver/ });
    const href = waiver.getAttribute("href")!;
    expect(href.startsWith(DOCUSIGN.powerFormUrl)).toBe(true);
    expect(href).toContain(`${DOCUSIGN.roleName}_UserName=Wren%20Walker`);
    expect(href).toContain(`${DOCUSIGN.roleName}_Email=wren%40example.com`);
    expect(waiver).toHaveAttribute("target", "_blank");
  });

  it("keeps nothing in the browser", async () => {
    open();
    await fill();
    fireEvent.click(screen.getByRole("checkbox", { name: "I am 18 or older" }));
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    await screen.findByRole("heading", { name: "You're registered" });
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Register another person" }));
    expect(screen.getByLabelText(/First name/)).toHaveValue("");
  });

  it("sends an existing applicant to the desk, saying nothing more", async () => {
    answers.submit_walk_in = { status: "already_registered" };
    open();
    await fill();
    fireEvent.click(screen.getByRole("checkbox", { name: "I am 18 or older" }));
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    expect(await screen.findByRole("heading", { name: "You're already registered" })).toBeInTheDocument();
    expect(screen.getByText("Go to the check-in desk and an organizer will help you.")).toBeInTheDocument();
    expect(screen.queryByTestId("walkin-code")).toBeNull();
  });

  it("says when walk-in spots are full, when it's busy, and when the link was just switched off", async () => {
    answers.submit_walk_in = { status: "busy" };
    open();
    await fill();
    fireEvent.click(screen.getByRole("checkbox", { name: "I am 18 or older" }));
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wait a minute and try again.");

    answers.submit_walk_in = { status: "full" };
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    expect(await screen.findByRole("heading", { name: "Walk-in spots are full" })).toBeInTheDocument();

    answers.submit_walk_in = { status: "closed" };
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await fill();
    fireEvent.click(screen.getByRole("checkbox", { name: "I am 18 or older" }));
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    expect(await screen.findByRole("heading", { name: "This link isn't active" })).toBeInTheDocument();
  });

  it("shows the field the database refused", async () => {
    answers.submit_walk_in = { status: "invalid", field: "school" };
    open();
    await fill();
    fireEvent.click(screen.getByRole("checkbox", { name: "I am 18 or older" }));
    fireEvent.click(screen.getByRole("button", { name: "Register" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter your school.");
    await waitFor(() => expect(screen.getByLabelText(/^School/)).toHaveAttribute("aria-invalid", "true"));
  });
});
