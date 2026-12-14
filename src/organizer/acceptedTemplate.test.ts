import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATES, fillTemplate } from "./templates";

// The acceptance email has to match what the portal offers an accepted hacker.
describe("the hacker acceptance email", () => {
  const { body } = DEFAULT_TEMPLATES["accepted:hacker"];

  it("asks for the portal's two steps, with the RSVP deadline the portal shows", () => {
    expect(body).toContain("tell us whether you're coming, by Sunday, January 3");
    expect(body).toContain("sign the liability waiver (required to attend)");
    expect(body).toContain("https://datahacks.ds3ucsd.com/portal");
  });

  it("says the pass comes later and sends declines to the portal, not to a reply", () => {
    expect(body).toContain("Your check-in code is {{code}}. Your check-in pass will arrive in a separate email closer to the event");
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
