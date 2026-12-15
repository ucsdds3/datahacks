import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { EMAIL_ASSET_BASE, PORTAL_BUTTON_LABEL, QR_MARK, renderEmail } from "../../supabase/functions/_shared/emailLayout";
import { buildMessage, fillFor, needsCode, toneFor, type MessageRecipient } from "../../supabase/functions/_shared/emailMessage";
import { TRAVEL_NONE_SENTENCE, travelSentence } from "../../supabase/functions/_shared/travel";
import { BLASTS } from "./blasts";
import { DEFAULT_TEMPLATES, SPOT_OFFER_TEMPLATE } from "./templates";

// The designed HTML of every email (supabase/functions/_shared/emailLayout.ts)
// and the message send-email builds with it (emailMessage.ts).

const alex = (over: Partial<MessageRecipient> = {}): MessageRecipient =>
  ({ first_name: "Alex", last_name: "Example", applicant_type: "hacker", status: "accepted", code: "DH27-H000", travel: null, ...over });

/** What a reader sees: the HTML without its tags. */
const visible = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&middot;/g, "·").replace(/\s+/g, " ");
const BAND = "#e6efd6";

describe("the layout", () => {
  it("is a whole document for email clients: tables, inline styles, nothing to load but the header image", () => {
    const html = renderEmail("Hi Alex,\n\nHello.", { subject: "A subject" });
    expect(html).toMatch(/^<!DOCTYPE html><html lang="en">/);
    expect(html).toContain('role="presentation"');
    expect(html).not.toMatch(/<style|<script|<link|@import|@font-face|fonts\.googleapis|javascript:|onerror=|onload=/i);
    // One image, from the site, with its size and alt text, so it reads with images blocked.
    const images = html.match(/<img [^>]+>/g) ?? [];
    expect(images).toHaveLength(1);
    expect(images[0]).toContain(`src="${EMAIL_ASSET_BASE}/email/datahacks-2027-header.jpg"`);
    expect(images[0]).toMatch(/alt="DataHacks 2027" width="600" height="250"/);
    expect(existsSync("public/email/datahacks-2027-header.jpg")).toBe(true);
    // Every http link is https and on a known host.
    for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) expect(href).toMatch(/^(https:\/\/datahacks\.ds3ucsd\.com|mailto:info@ds3\.club)/);
    expect(html).toContain("max-width:600px");
    expect(visible(html)).toContain("DataHacks 2027 · Data Science Student Society (DS3) at UC San Diego");
  });

  it("escapes everything: text from organizers and applicants never becomes markup", () => {
    const evil = `<script>alert(1)</script> <img src=x onerror=alert(1)> "quoted" 'single' & </td></table><a href="https://evil.example">x</a>`;
    const html = renderEmail(`Hi ${evil},\n\n- ${evil}\n\n${evil}\nsecond line`, { subject: evil, note: evil });
    expect(html).not.toMatch(/<script|<img src=x|onerror=alert\(1\)>/);
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&quot;quoted&quot; &#39;single&#39; &amp;");
    // The address inside the text still becomes a link, but only as an address: the quote can't end the attribute.
    expect(html).toContain('<a href="https://evil.example"');
    expect(html).not.toContain('href="https://evil.example">x</a>');
    expect(html.match(/<h1 /g)).toHaveLength(1);
    expect(html.match(/<title>/g)).toHaveLength(1);
  });

  it("only ever links http(s) addresses and plain email addresses", () => {
    const html = renderEmail("javascript:alert(1) data:text/html,x ftp://x.example file:///etc/passwd\n\nSee https://example.com/a?b=1&c=2. Or (http://example.org/x), or write to someone@example.com.", { subject: "s" });
    const hrefs = [...html.matchAll(/<a href="([^"]+)"/g)].map(m => m[1]);
    expect(hrefs).toEqual([
      "https://example.com/a?b=1&amp;c=2", "http://example.org/x", "mailto:someone@example.com",
      "mailto:info@ds3.club", "https://datahacks.ds3ucsd.com",
    ]);
    // The sentence's punctuation stays outside the link.
    expect(html).toContain(">https://example.com/a?b=1&amp;c=2</a>. Or (");
    expect(html).toContain(">http://example.org/x</a>), or");
  });

  it("makes paragraphs from blank lines, keeps single line breaks, and lists from \"- \" lines", () => {
    const html = renderEmail("First.\n\nTwo things:\n- one\n- two & three\n\nLine a\nLine b\n\n\n\nLast.", { subject: "s" });
    expect(html.match(/<p /g)).toHaveLength(4);
    expect(html).toMatch(/<p [^>]*>Two things:<\/p><ul [^>]*><li [^>]*>one<\/li><li [^>]*>two &amp; three<\/li><\/ul>/);
    expect(html).toMatch(/<p [^>]*>Line a<br>Line b<\/p>/);
    expect(html).not.toContain("- one");
  });

  it("turns a bare portal line into the one button, with the address still there as a plain link", () => {
    const html = renderEmail("Go here:\nhttps://datahacks.ds3ucsd.com/portal\n\nAgain:\n\nhttps://datahacks.ds3ucsd.com/portal/\n\nInline https://datahacks.ds3ucsd.com/portal stays a link.", { subject: "s" });
    expect(html.match(new RegExp(`>${PORTAL_BUTTON_LABEL}</a>`, "g"))).toHaveLength(1);
    expect(html).toMatch(/<a href="https:\/\/datahacks\.ds3ucsd\.com\/portal" target="_blank"[^>]*>Open your portal<\/a>/);
    expect(html).toMatch(/Or use this link: <a href="https:\/\/datahacks\.ds3ucsd\.com\/portal"[^>]*>https:\/\/datahacks\.ds3ucsd\.com\/portal<\/a>/);
    // The second bare line and the inline one are ordinary links.
    expect(html).toMatch(/<p [^>]*><a href="https:\/\/datahacks\.ds3ucsd\.com\/portal\/"[^>]*>https:\/\/datahacks\.ds3ucsd\.com\/portal\/<\/a><\/p>/);
    expect(html).toMatch(/Inline <a href="https:\/\/datahacks\.ds3ucsd\.com\/portal"/);
    // Some other site's address on a line of its own is never the button.
    const other = renderEmail("https://datahacks.ds3ucsd.com.evil.example/portal\n\nhttps://evil.example/portal", { subject: "s" });
    expect(other).not.toContain(PORTAL_BUTTON_LABEL);
  });

  it("puts the QR code where {{qr}} was: the image in an email, a box in the console's preview", () => {
    const text = `Show this:\n\n${QR_MARK}\n\nYour code is DH27-H000.`;
    const sent = renderEmail(text, { subject: "s", qr: { code: "DH27-H000", src: "cid:checkin-qr" } });
    expect(sent).toContain('<img src="cid:checkin-qr" alt="Check-in QR code DH27-H000" width="200" height="200"');
    expect(sent).not.toContain("\u0000");
    const preview = renderEmail(text, { subject: "s", qr: { code: "DH27-H000" } });
    expect(preview.match(/<img /g)).toHaveLength(1);
    expect(visible(preview)).toContain("QR code for DH27-H000");
    // In the middle of a line it still stands alone, and a code can't break out of the alt text.
    const inline = renderEmail(`Before ${QR_MARK} after`, { subject: "s", qr: { code: `"><script>`, src: "cid:checkin-qr" } });
    expect(inline).toMatch(/<p [^>]*>Before<\/p>/);
    expect(inline).not.toContain("<script>");
  });

  it("sets the sign-off apart without changing its words", () => {
    const html = renderEmail("Hi Alex,\n\nBody.\n\nThe DataHacks team\nData Science Student Society at UC San Diego\ninfo@ds3.club", { subject: "s" });
    expect(html).toMatch(/border-top:1px solid[^>]*>The DataHacks team<br>Data Science Student Society at UC San Diego<br><a href="mailto:info@ds3\.club"/);
    // A long closing paragraph is just a paragraph.
    const long = renderEmail(`Hi,\n\nBody.\n\n${"word ".repeat(30)}\nsecond`, { subject: "s" });
    expect(long).not.toContain("border-top:1px solid");
  });

  it("shows the subject as the heading; only an acceptance gets the green band", () => {
    const accepted = renderEmail("Hi", { subject: "You're in! Welcome to DataHacks 2027", tone: "accepted" });
    expect(accepted).toMatch(/<h1 [^>]*>You&#39;re in! Welcome to DataHacks 2027<\/h1>/);
    expect(accepted).toContain(BAND);
    for (const tone of ["waitlisted", "rejected", "neutral"] as const) {
      const html = renderEmail("Hi", { subject: "Your DataHacks 2027 application", tone });
      expect(html).not.toContain(BAND);
      expect(html).toMatch(/<h1 [^>]*>Your DataHacks 2027 application<\/h1>/);
    }
    expect(renderEmail("Hi", { subject: "  " })).not.toContain("<h1");
  });

  it("adds no words of its own beyond the button, its fallback line and the footer", () => {
    const body = "Hi Alex,\n\nPlain words only.";
    const added = visible(renderEmail(body, { subject: "Subject" })).replace(/Subject/g, "").replace("Hi Alex,", "").replace(/Plain words only\./g, "").trim();
    expect(added.replace(/\s+/g, " ")).toBe("DataHacks 2027 · Data Science Student Society (DS3) at UC San Diego info@ds3.club · datahacks.ds3ucsd.com");
  });

  it("repeats the first sentence after the greeting as the hidden inbox preview, escaped", () => {
    const html = renderEmail("Hi Alex,\n\nYou <b>are</b> in. More later.\n\nThe team\nDS3", { subject: "s" });
    expect(html).toMatch(/<div style="display:none;[^"]*">You &lt;b&gt;are&lt;\/b&gt; in\.<\/div>/);
    expect(renderEmail("", { subject: "s" })).not.toContain("display:none");
  });

  it("marks a test copy above the email", () => {
    const html = renderEmail("Hi", { subject: "s", note: "Test copy, sent to you as an organizer." });
    expect(html.indexOf("Test copy, sent to you as an organizer.")).toBeLessThan(html.indexOf("<h1"));
    expect(renderEmail("Hi", { subject: "s" })).not.toContain("dashed");
  });
});

describe("the message send-email builds", () => {
  const accepted = DEFAULT_TEMPLATES["accepted:hacker"];

  it("accepted hacker with travel money: amount sentence, bold deadline, button, band, nothing unfilled", () => {
    const m = buildMessage(accepted, alex({ travel: 100 }), "decision");
    expect(m.subject).toBe("You're in! Welcome to DataHacks 2027");
    expect(m.text).toContain(travelSentence(100));
    expect(m.text).toContain("Do that by Sunday, December 20, and sign the liability waiver (required to attend), both in the portal.");
    expect(visible(m.html)).toContain("You're eligible for up to $100 in travel reimbursement.".replace("'", "&#39;"));
    expect(m.html).toMatch(/<strong [^>]*>Do that by Sunday, December 20<\/strong>, and sign the liability waiver \(required to attend\), both in the portal\./);
    expect(m.html).toContain(`>${PORTAL_BUTTON_LABEL}</a>`);
    expect(m.html).toContain(BAND);
    expect(m.html).toContain("DH27-H000");
    expect(m.text + m.html + m.subject).not.toMatch(/\{\{|\}\}/);
  });

  it("accepted hacker who asked and gets none: the \"none this year\" sentence", () => {
    const m = buildMessage(accepted, alex({ travel: 0 }), "decision");
    expect(m.text).toContain(TRAVEL_NONE_SENTENCE);
    expect(visible(m.html)).toContain("unfortunately we aren&#39;t able to offer you travel reimbursement. We&#39;d still love to see you at DataHacks.");
    expect(m.html).not.toContain("eligible for up to");
  });

  it("accepted hacker who never asked: no travel line and no empty paragraph where it was", () => {
    const m = buildMessage(accepted, alex({ travel: null }), "decision");
    expect(m.text).not.toMatch(/travel reimbursement/i);
    expect(m.html).not.toMatch(/travel reimbursement/i);
    expect(m.text).not.toContain("\n\n\n");
    expect(m.html).not.toMatch(/<p [^>]*><\/p>/);
  });

  it("waitlisted and rejected: neutral, no band, no button unless the template has a bare portal line", () => {
    for (const status of ["waitlisted", "rejected"] as const) {
      const m = buildMessage(DEFAULT_TEMPLATES[`${status}:hacker`], alex({ status, code: null }), "decision");
      expect(m.html).not.toContain(BAND);
      expect(m.html).not.toContain(PORTAL_BUTTON_LABEL);
      expect(m.html).toMatch(/<p [^>]*>Hi Alex,<\/p>/);
      expect(m.text + m.html).not.toMatch(/\{\{|\}\}/);
    }
    // The waitlist email names the portal inside a sentence: a link, not a button.
    expect(buildMessage(DEFAULT_TEMPLATES["waitlisted:hacker"], alex({ status: "waitlisted" }), "decision").html)
      .toMatch(/anytime at <a href="https:\/\/datahacks\.ds3ucsd\.com\/portal"[^>]*>https:\/\/datahacks\.ds3ucsd\.com\/portal<\/a>\./);
  });

  it("every default template, offer and blast: filled, small, and free of anything to load", () => {
    const cases: [{ subject: string; body: string }, MessageRecipient, "decision" | "offer" | "blast"][] = [
      ...(["accepted", "waitlisted", "rejected"] as const).flatMap(status => [
        [DEFAULT_TEMPLATES[`${status}:hacker`], alex({ status, travel: 100 }), "decision"],
        [DEFAULT_TEMPLATES[`${status}:staff`], alex({ status, applicant_type: "mentor", code: "DH27-M000" }), "decision"],
        [DEFAULT_TEMPLATES[`${status}:staff`], alex({ status, applicant_type: "hybrid", code: "DH27-J000" }), "decision"],
      ] as [{ subject: string; body: string }, MessageRecipient, "decision"][]),
      [{ subject: SPOT_OFFER_TEMPLATE.subject.replace("{{deadline}}", "2:30 PM"), body: SPOT_OFFER_TEMPLATE.body.replace("{{deadline}}", "2:30 PM") }, alex(), "offer"],
      ...BLASTS.map(b => [b, alex(), "blast"] as [{ subject: string; body: string }, MessageRecipient, "blast"]),
    ];
    for (const [template, r, kind] of cases) {
      const m = buildMessage(template, r, kind);
      expect(m.text + m.html + m.subject).not.toMatch(/\{\{|\}\}/);
      expect(new TextEncoder().encode(m.html).length).toBeLessThan(102_000);
      expect(new TextEncoder().encode(m.html).length).toBeLessThan(20_000);
      expect(m.html).not.toMatch(/<style|<script|<link|@font-face|fonts\.googleapis/i);
      expect(m.html.includes(BAND)).toBe(kind !== "blast" && r.status === "accepted");
      // The plain text is the template as written, filled: the HTML says the same words.
      expect(m.text.split("\n")[0]).toBe("Hi Alex,");
    }
  });

  it("a blast is neutral whoever it goes to, and {{qr}} becomes the attached image", () => {
    expect(toneFor("blast", "accepted")).toBe("neutral");
    expect(toneFor("decision", "accepted")).toBe("accepted");
    expect(toneFor("offer", "accepted")).toBe("accepted");
    expect(toneFor("decision", "submitted")).toBe("neutral");
    const qr = BLASTS.find(b => b.id === "qr")!;
    const m = buildMessage(qr, alex(), "blast");
    expect(m.html).toContain('<img src="cid:checkin-qr" alt="Check-in QR code DH27-H000"');
    expect(m.text).toContain("Check-in code: DH27-H000");
    expect(m.text).not.toContain("\u0000");
  });

  it("an applicant's name can't add a header, plant a QR image or inject markup", () => {
    const r = alex({ first_name: `Eve\r\nBcc: x@example.com ${QR_MARK} <b>bold</b>`, last_name: "{{qr}}" });
    const m = buildMessage({ subject: "Hello {{first_name}}", body: "Hi {{first_name}} {{last_name}},\n\nText." }, r, "blast");
    for (const ch of ["\r", "\n", QR_MARK[0]]) expect(m.subject).not.toContain(ch);
    expect(m.html.match(/<img /g)).toHaveLength(1);
    expect(m.html).not.toContain("<b>bold</b>");
    expect(m.html).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(fillFor("{{ first_name }}", alex({ first_name: " " }))).toBe("there");
  });
});

// Found by the post-merge review (2026-12-14), measured in Chrome: a 90-character link in a blast made
// the 600px card 1,220px wide, and the waitlist email was 369px wide on a 320px phone.
describe("long words", () => {
  const WRAP = "word-break:break-word;overflow-wrap:anywhere";
  const stylesOf = (html: string, tag: string) => [...html.matchAll(new RegExp(`<${tag} style="([^"]*)"`, "g"))].map(m => m[1]);

  it("every piece of text may break inside a long word, so a link or a name can't widen the email", () => {
    const link = `https://docs.google.com/forms/d/e/${"X".repeat(70)}/viewform`;
    const m = buildMessage(
      { subject: `Hi {{first_name}}`, body: `Hi {{first_name}},\n\nForm: ${link}\n\n- ${link}\n\nhttps://datahacks.ds3ucsd.com/portal\n\nThe team\n${link.slice(0, 60)}` },
      alex({ first_name: "W".repeat(60) }), "blast", { note: "n".repeat(120) });
    for (const tag of ["p", "ul", "h1"]) {
      const styles = stylesOf(m.html, tag);
      expect(styles.length).toBeGreaterThan(0);
      for (const style of styles) expect([tag, style]).toEqual([tag, expect.stringContaining(WRAP)]);
    }
    // The sign-off and the test note are table cells.
    expect(m.html).toMatch(new RegExp(`<td style="border-top:[^"]*${WRAP}">The team`));
    expect(m.html).toMatch(new RegExp(`<td style="border:1px dashed[^"]*${WRAP}">nnn`));
  });
});

// {{code}} used to be filled with nothing for someone without a check-in code ("Your check-in code is .").
describe("needsCode", () => {
  it("is true for {{code}} in the subject or the message, and for {{qr}}", () => {
    expect(needsCode({ subject: "s", body: "Your check-in code is {{code}}." })).toBe(true);
    expect(needsCode({ subject: "Code {{ code }}", body: "b" })).toBe(true);
    expect(needsCode({ subject: "s", body: "{{qr}}" })).toBe(true);
    expect(needsCode({ subject: "s", body: "Hi {{first_name}}, your {{type}} application is {{status}}. {{travel}}" })).toBe(false);
  });

  it("the default acceptance emails need one; the waitlist and rejection emails don't", () => {
    expect(Object.entries(DEFAULT_TEMPLATES).map(([group, t]) => [group, needsCode(t)])).toEqual([
      ["accepted:hacker", true], ["accepted:staff", true],
      ["waitlisted:hacker", false], ["waitlisted:staff", false],
      ["rejected:hacker", false], ["rejected:staff", false],
    ]);
    expect(needsCode(SPOT_OFFER_TEMPLATE)).toBe(true);
  });

  it("this is the sentence that would otherwise go out", () => {
    expect(buildMessage(DEFAULT_TEMPLATES["accepted:hacker"], alex({ code: null }), "decision").text).toContain("Your check-in code is . Your check-in pass");
  });
});
