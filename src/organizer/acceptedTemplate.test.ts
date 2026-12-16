import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATES, fillTemplate, templateProblem } from "./templates";

// The acceptance email has to match what the portal offers an accepted hacker.
describe("the hacker acceptance email", () => {
  const { body } = DEFAULT_TEMPLATES["accepted:hacker"];

  it("asks for the portal's two steps, with the RSVP deadline the portal shows", () => {
    expect(body).toContain("Your spot isn't confirmed until you tell us you're coming. **Do that by Wednesday, December 23**, and sign the liability waiver (required to attend), both in the portal.");
    expect(body).toContain("We'll email you again before the event with the schedule, parking, what to bring and everything else.");
    expect(body).toContain("https://datahacks.ds3ucsd.com/portal");
    expect(body).not.toMatch(/January 3|Two things to do/);
  });

  it("says the pass comes later and sends declines to the portal, not to a reply", () => {
    expect(body).toContain("Your check-in pass will arrive in a separate email closer to the event");
    expect(body).not.toContain("{{code}}");
    expect(body).toContain("Press \"I can't make it\" in the portal");
    expect(body).not.toMatch(/reply to this email/i);
  });

  it("doesn't point at the handbook, which still holds 2026 content", () => {
    expect(body).not.toMatch(/handbook/i);
  });

  it("drops the travel paragraph cleanly when there's nothing to reimburse", () => {
    const text = fillTemplate(body, { first_name: "Sam", travel: "" });
    expect(text).not.toContain("{{");
    expect(text).not.toMatch(/\n\n\n/);
    expect(fillTemplate(body, { first_name: "Sam", travel: "You're eligible for up to $100." })).toContain("\n\nYou're eligible for up to $100.\n\n");
  });
});

// Checked in the release dialog before anything is released (templates.ts templateProblem).
describe("templateProblem", () => {
  it("passes every default decision email", () => {
    for (const [group, template] of Object.entries(DEFAULT_TEMPLATES)) expect([group, templateProblem(template)]).toEqual([group, null]);
  });

  it("allows the placeholders the send-email function fills, spaces inside the braces included", () => {
    expect(templateProblem({ subject: "{{type}} {{status}}", body: "{{ first_name }} {{last_name}} {{code}} {{qr}} {{travel}}" })).toBeNull();
  });

  it("names anything else in double braces, which the function would send as written", () => {
    expect(templateProblem({ subject: "Hi {{firstname}}", body: "x" })).toBe("has {{firstname}}, which isn't a placeholder and would be sent exactly as written");
    expect(templateProblem({ subject: "s", body: "{{First_Name}} {{deadline}} {{first name}} {{deadline}}" }))
      .toBe("has {{First_Name}}, {{deadline}}, {{first name}}, which aren't placeholders and would be sent exactly as written");
  });

  it("names half a placeholder, which the function would leave or half fill", () => {
    // Found by the post-merge review: "{{first_name}" went out as written, and "{{code}}}}" as "DH27-H001}}".
    expect(templateProblem({ subject: "s", body: "Hi {{first_name}," })).toBe("has a stray {{, which would be sent exactly as written");
    expect(templateProblem({ subject: "Code {{code}}}}", body: "b" })).toBe("has a stray }}, which would be sent exactly as written");
    expect(templateProblem({ subject: "s", body: "Hi {{first_name}} {{" })).toBe("has a stray {{, which would be sent exactly as written");
    // Single braces are just text.
    expect(templateProblem({ subject: "s", body: "Sets like {a, b} and {{first_name}} are fine" })).toBeNull();
  });

  it("refuses an empty subject or message, as the function does", () => {
    expect(templateProblem({ subject: "  ", body: "x" })).toBe("has no subject");
    expect(templateProblem({ subject: "s", body: "\n " })).toBe("has no message");
  });
});
