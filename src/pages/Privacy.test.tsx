import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import Privacy from "./Privacy";

// Unsent answers are saved to the account. Organizers can't see them, but the
// page doesn't claim nobody else can: DS3's database admins and the encrypted
// backups technically can.
describe("privacy policy: unsent answers", () => {
  it("says they're saved to the account and organizers can't see them", () => {
    render(<Privacy />);
    const text = screen.getByRole("main").textContent!.replace(/\s+/g, " ");
    expect(text).toContain("Answers you haven't sent yet: while you fill in an application, your answers are saved to your DataHacks account as you type, so you can finish on any device. Organizers can't see them.");
    expect(text).toContain("organizers can't see answers you haven't sent yet.");
    expect(text).not.toMatch(/only you can see|only by you\./i);
  });
});
