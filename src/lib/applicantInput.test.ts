import { describe, expect, it, vi } from "vitest";
import {
  UNDER_18_MESSAGE, applicationErrorMessage, birthdateBounds, cleanLine, cleanText, isHttpsLink, isValidEmail, safeHref, safeMailto,
} from "./applicantInput";

describe("isHttpsLink (mirrors the database's link rule)", () => {
  it("accepts ordinary https profile and file links", () => {
    expect(isHttpsLink("https://www.linkedin.com/in/jane-doe/")).toBe(true);
    expect(isHttpsLink("https://github.com/jane")).toBe(true);
    expect(isHttpsLink("https://drive.google.com/file/d/1AbC_-x/view?usp=sharing")).toBe(true);
    expect(isHttpsLink("https://a.com:8443/r.pdf#page=2")).toBe(true);
    expect(isHttpsLink("HTTPS://LinkedIn.com/in/x")).toBe(true);
  });

  it("rejects other schemes, including http", () => {
    expect(isHttpsLink("http://linkedin.com/in/x")).toBe(false);
    expect(isHttpsLink("javascript:alert(1)")).toBe(false);
    expect(isHttpsLink("JaVaScRiPt:alert(1)//https://x.com")).toBe(false);
    expect(isHttpsLink("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isHttpsLink("linkedin.com/in/x")).toBe(false);
  });

  it("rejects a user@ part, whitespace, quotes, brackets and control characters", () => {
    expect(isHttpsLink("https://linkedin.com@evil.com/")).toBe(false);
    expect(isHttpsLink("https://a.com/x y")).toBe(false);
    expect(isHttpsLink(" https://a.com")).toBe(false);
    expect(isHttpsLink('https://a.com/"onmouseover=alert(1)')).toBe(false);
    expect(isHttpsLink("https://a.com/<b>")).toBe(false);
    expect(isHttpsLink("https://a.com/x\\y")).toBe(false);
    expect(isHttpsLink("https://a.com/x\u0007")).toBe(false);
    expect(isHttpsLink("https://")).toBe(false);
  });

  it("caps links at 500 characters", () => {
    expect(isHttpsLink(`https://a.com/${"x".repeat(486)}`)).toBe(true);
    expect(isHttpsLink(`https://a.com/${"x".repeat(487)}`)).toBe(false);
  });
});

describe("isValidEmail (mirrors the database's email rule)", () => {
  it("accepts plain addresses", () => {
    expect(isValidEmail("a.b+c@ucsd.edu")).toBe(true);
    expect(isValidEmail("o'brien@example.com")).toBe(true);
  });

  it("rejects anything that could add recipients, headers or mailto parameters", () => {
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("a@b.com, c@d.com")).toBe(false);
    expect(isValidEmail("a@b.com\r\nBcc: c@d.com")).toBe(false);
    expect(isValidEmail("<a@b.com>")).toBe(false);
    expect(isValidEmail('"x"@b.com')).toBe(false);
    expect(isValidEmail("a?cc=x@b.com")).toBe(false);
    expect(isValidEmail(`${"a".repeat(250)}@b.com`)).toBe(false);
  });
});

describe("safeHref (links shown in the organizer console)", () => {
  it("keeps http and https links", () => {
    expect(safeHref("https://github.com/jane")).toBe("https://github.com/jane");
    expect(safeHref("http://example.com/x")).toBe("http://example.com/x");
    expect(safeHref("  https://example.com  ")).toBe("https://example.com/");
  });

  it("refuses script and data links, however they're written", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref(" JavaScript:alert(document.cookie)")).toBeNull();
    expect(safeHref("java\tscript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeHref("vbscript:msgbox(1)")).toBeNull();
    expect(safeHref("/relative/path")).toBeNull();
    expect(safeHref("not a link")).toBeNull();
    expect(safeHref(null)).toBeNull();
    expect(safeHref("")).toBeNull();
  });
});

describe("safeMailto", () => {
  it("links a plain address", () => {
    expect(safeMailto("jane@ucsd.edu")).toBe("mailto:jane@ucsd.edu");
  });

  it("doesn't link an address that would prefill other fields", () => {
    expect(safeMailto("jane@ucsd.edu?bcc=x@y.com")).toBeNull();
    expect(safeMailto(null)).toBeNull();
  });
});

describe("cleanLine and cleanText", () => {
  it("turns pasted tabs and line breaks in one-line answers into spaces", () => {
    expect(cleanLine("  Ann\r\nBcc: x@y.com\t ")).toBe("Ann  Bcc: x@y.com");
    expect(cleanLine("José María")).toBe("José María");
  });

  it("keeps line breaks in long answers but drops other control characters", () => {
    expect(cleanText(" Line one\nLine two\r\n\tindented\u0007\u001b ")).toBe("Line one\nLine two\r\n\tindented");
  });
});

describe("birthdateBounds", () => {
  it("is 1900-01-01 to 18 years before the event's first day (January 16, 2027)", () => {
    expect(birthdateBounds()).toEqual({ min: "1900-01-01", max: "2009-01-16" });
  });

  it("takes someone who turns 18 on January 16, 2027, not January 17", () => {
    const { min, max } = birthdateBounds();
    const allowed = (birthdate: string) => birthdate >= min && birthdate <= max;
    expect(allowed("2009-01-16")).toBe(true);
    expect(allowed("2009-01-17")).toBe(false);
  });

  it("uses the first day in Pacific time, not UTC's or the device's", () => {
    // 5:00 PM Pacific on January 15 is already January 16 in UTC.
    expect(birthdateBounds(new Date("2027-01-16T01:00:00Z")).max).toBe("2009-01-15");
    expect(birthdateBounds(new Date("2027-01-16T23:30:00-08:00")).max).toBe("2009-01-16");
  });

  it("counts a Feb 29 birthday as Postgres and the check-in desk do: 18 on Feb 28", () => {
    expect(birthdateBounds(new Date("2026-02-28T09:00:00-08:00")).max).toBe("2008-02-29");
    expect(birthdateBounds(new Date("2026-02-27T09:00:00-08:00")).max).toBe("2008-02-27");
    expect(birthdateBounds(new Date("2026-03-01T09:00:00-08:00")).max).toBe("2008-03-01");
    expect(birthdateBounds(new Date("2028-02-29T09:00:00-08:00")).max).toBe("2010-02-28");
    expect("2008-02-29" <= birthdateBounds().max).toBe(true);
  });

  it("says why with the event's date", () => {
    expect(UNDER_18_MESSAGE).toBe("You need to be 18 or older by January 16, 2027.");
  });
});

describe("applicationErrorMessage", () => {
  it("explains a duplicate application", () => {
    expect(applicationErrorMessage({ code: "23505", message: "duplicate key" })).toMatch(/already applied/);
  });

  it("passes the age trigger's words through", () => {
    expect(applicationErrorMessage({ code: "23514", message: "You need to be 18 or older by January 16, 2027." }))
      .toBe("You need to be 18 or older by January 16, 2027.");
  });

  it("names the field a database check rejected", () => {
    const message = applicationErrorMessage({
      code: "23514",
      message: 'new row for relation "applications" violates check constraint "application_linkedin_url_check"',
    });
    expect(message).toMatch(/LinkedIn link/);
  });

  it("falls back to a general message for other checks", () => {
    const message = applicationErrorMessage({
      code: "23514",
      message: 'new row for relation "applications" violates check constraint "applications_staff_fields_check"',
    });
    expect(message).toMatch(/format we can't accept/);
  });

  it("never shows developer text: network, sign-in and unknown failures get plain English", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(applicationErrorMessage({ code: "", message: "TypeError: Failed to fetch" })).toMatch(/couldn't reach DataHacks/);
    expect(applicationErrorMessage({ code: "", message: "TypeError: Load failed" })).toMatch(/couldn't reach DataHacks/);
    expect(applicationErrorMessage({ code: "PGRST301", message: "JWT expired" })).toMatch(/sign-in has expired/);
    expect(applicationErrorMessage({ code: "42501", message: 'new row violates row-level security policy for table "applications"' }))
      .toMatch(/sign-in has expired/);
    expect(applicationErrorMessage({ code: "XX000", message: "internal error" })).toMatch(/Something went wrong on our side/);
  });

  it("says the account isn't set up when its profile row is missing (23503), not the catch-all", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const message = applicationErrorMessage({
      code: "23503",
      message: 'insert or update on table "applications" violates foreign key constraint "applications_user_id_fkey"',
    });
    expect(message).toMatch(/couldn't finish setting up your DataHacks account/);
    expect(message).toMatch(/Submit again/);
    expect(message).not.toMatch(/Something went wrong on our side/);
  });

  it("says applications are closed, in the database's words, like the MCP server", () => {
    const closed = { code: "23514", message: "Applications for DataHacks 2027 aren't open right now." };
    expect(applicationErrorMessage(closed)).toBe("Applications for DataHacks 2027 aren't open right now.");
    expect(applicationErrorMessage({ code: "23514", message: "Applications for DataHacks 2027 aren't open yet. They open on November 20, 2026." }))
      .toBe("Applications for DataHacks 2027 aren't open yet. They open on November 20, 2026.");
    expect(applicationErrorMessage(closed)).not.toMatch(/missing/);
    // A field's own check still names the field.
    expect(applicationErrorMessage({ code: "23514", message: 'new row violates check constraint "application_phone_check"' })).toMatch(/phone number/);
  });
});
