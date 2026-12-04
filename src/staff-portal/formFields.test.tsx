import { useState } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { LimitedTextarea, formatPhone, isInternationalPhone, isValidPhone, phoneProblem, storedPhone } from "./formFields";

describe("phone numbers", () => {
  it("formats 10 digits as (858) 370-2478", () => {
    expect(formatPhone("8583702478")).toBe("(858) 370-2478");
  });

  it("formats as you type", () => {
    expect(formatPhone("858")).toBe("(858");
    expect(formatPhone("858370")).toBe("(858) 370");
    expect(formatPhone("8583702")).toBe("(858) 370-2");
  });

  it("drops anything that isn't a digit, and stops at 10", () => {
    expect(formatPhone("858-370-2478")).toBe("(858) 370-2478");
    expect(formatPhone("(858) 370 2478 99")).toBe("(858) 370-2478");
    expect(formatPhone("abc")).toBe("");
  });

  it("drops a pasted +1 country code instead of shifting the number", () => {
    expect(formatPhone("+1 858 370 2478")).toBe("(858) 370-2478");
    expect(formatPhone("1-858-370-2478")).toBe("(858) 370-2478");
    // Typed digit by digit with the 1 first, it still ends up right.
    expect(formatPhone(formatPhone("1858370247") + "8")).toBe("(858) 370-2478");
  });

  it("only accepts all 10 digits", () => {
    expect(isValidPhone("(858) 370-2478")).toBe(true);
    expect(isValidPhone("(858) 370-247")).toBe(false);
    expect(isValidPhone("858-370-2478")).toBe(false);
  });

  it("refuses an area code starting with 0 or 1 (a number from abroad typed without its +)", () => {
    expect(formatPhone("0507 101 36 40")).toBe("(050) 710-1364");
    expect(isValidPhone("(050) 710-1364")).toBe(false);
    expect(isValidPhone("(158) 370-2478")).toBe(false);
    expect(phoneProblem("(050) 710-1364")).toMatch(/\+ and the country code/);
  });
});

describe("international phone numbers", () => {
  it("keeps a +44 or +91 number as typed instead of turning it into a fake US one", () => {
    expect(formatPhone("+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(formatPhone("+91 98765 43210")).toBe("+91 98765 43210");
    expect(formatPhone("+52 (664) 123-4567")).toBe("+52 664 123 4567");
    // Typing it: the + survives, and spaces can be typed.
    expect(formatPhone("+")).toBe("+");
    expect(formatPhone("+4")).toBe("+4");
    expect(formatPhone("+44 ")).toBe("+44 ");
    // At most 15 digits (E.164).
    expect(formatPhone("+44 1234 5678 9012 3456").replace(/\D/g, "")).toHaveLength(15);
  });

  it("still formats +1 and 10-digit numbers the US way", () => {
    expect(formatPhone("+1 858 555 0123")).toBe("(858) 555-0123");
    expect(formatPhone("8585550123")).toBe("(858) 555-0123");
  });

  it("checks an international number is + and 8 to 15 digits", () => {
    expect(isInternationalPhone("+44 20 7946 0958")).toBe(true);
    expect(isInternationalPhone("+91 98765 43210")).toBe(true);
    expect(isInternationalPhone("+44 1234")).toBe(false);
    expect(isInternationalPhone("+44 1234 5678 9012 3456")).toBe(false);
    expect(isInternationalPhone("+1 858 555 0123")).toBe(false);
  });

  it("accepts a number from abroad", () => {
    expect(isValidPhone("+44 20 7946 0958")).toBe(true);
    expect(isValidPhone(formatPhone("+90 507 101 36 40"))).toBe(true);
    expect(phoneProblem("+90 507 101 36 40")).toBeNull();
  });

  it("explains what's wrong instead of accepting a mangled number", () => {
    expect(phoneProblem("(858) 555-0123")).toBeNull();
    expect(phoneProblem("(858) 555")).toMatch(/^Enter a 10-digit phone number, or \+ and the country code/);
    expect(phoneProblem("+44 1234")).toMatch(/full international number/);
  });

  it("stores a number from abroad as + and its digits, and a US one as shown", () => {
    expect(storedPhone("+90 507 101 36 40")).toBe("+905071013640");
    expect(storedPhone("+44 20 7946 0958")).toBe("+442079460958");
    expect(storedPhone("(858) 370-2478")).toBe("(858) 370-2478");
  });
});

describe("LimitedTextarea", () => {
  const Harness = ({ max = 20, initial = "" }) => {
    const [value, setValue] = useState(initial);
    return <label>Essay <LimitedTextarea maxLength={max} value={value} onChange={e => setValue(e.target.value)} /></label>;
  };

  it("shows a live character count", () => {
    render(<Harness initial="hello" />);
    expect(screen.getByText("5 / 20 characters")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello there" } });
    expect(screen.getByText("11 / 20 characters")).toBeInTheDocument();
    // Screen readers get the count as the field's description, not its name.
    expect(screen.getByRole("textbox")).toHaveAccessibleDescription("11 / 20 characters");
  });

  it("refuses a paste that would go over the limit, saying so, instead of cutting it off", () => {
    render(<Harness initial="0123456789" />);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    box.setSelectionRange(10, 10);
    const allowed = fireEvent.paste(box, { clipboardData: { getData: () => "x".repeat(25) } });
    expect(allowed).toBe(false); // default prevented: nothing pasted
    expect(screen.getByRole("alert")).toHaveTextContent("35 characters, over the 20 limit");
    expect(box.value).toBe("0123456789");
  });

  it("lets a paste that fits through", () => {
    render(<Harness initial="0123456789" />);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    box.setSelectionRange(0, 10); // replacing the whole answer
    expect(fireEvent.paste(box, { clipboardData: { getData: () => "y".repeat(20) } })).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
