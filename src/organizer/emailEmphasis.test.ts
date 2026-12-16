import { describe, expect, it } from "vitest";
import { plainText, renderEmail } from "../../supabase/functions/_shared/emailLayout";
import { buildMessage, type MessageRecipient } from "../../supabase/functions/_shared/emailMessage";
import { TEST_SAMPLES, testMessage } from "../../supabase/functions/_shared/testEmail";
import { previewDecisionEmail, previewEmail } from "./emailPreviews";
import { DEFAULT_TEMPLATES, SPOT_OFFER_TEMPLATE, templateProblem } from "./templates";
import { BLASTS } from "./blasts";
import type { Row } from "./types";

// **words** in an email's text: bold in the designed HTML, the same words without the asterisks in
// the plain-text part (supabase/functions/_shared/emailLayout.ts). The only emphasis there is.

const alex = (over: Partial<MessageRecipient> = {}): MessageRecipient =>
  ({ first_name: "Alex", last_name: "Example", applicant_type: "hacker", status: "accepted", code: "DH27-H000", travel: null, ...over });
const body = (text: string) => renderEmail(`Hi Alex,\n\n${text}\n\nMore.`, { subject: "s" });
const strongs = (html: string) => [...html.matchAll(/<strong[^>]*>(.*?)<\/strong>/g)].map(m => m[1]);

describe("**bold** in an email's text", () => {
  it("becomes <strong> in the HTML and loses its asterisks in the plain text", () => {
    const html = body("Come along. **Do that by Wednesday, December 23**, and sign.");
    expect(html).toContain('Come along. <strong style="font-weight:bold">Do that by Wednesday, December 23</strong>, and sign.');
    expect(html).not.toContain("**");
    expect(plainText("Come along. **Do that by Wednesday, December 23**, and sign.")).toBe("Come along. Do that by Wednesday, December 23, and sign.");
  });

  it("works more than once on a line, in a list item and in the sign-off, and never across lines", () => {
    expect(strongs(body("**One** and **two**."))).toEqual(["One", "two"]);
    expect(strongs(body("Things:\n- **first** thing\n- second"))).toEqual(["first"]);
    expect(strongs(renderEmail("Hi,\n\nText.\n\nThe **team**\nDS3", { subject: "s" }))).toEqual(["team"]);
    const split = body("**starts here\nends here**");
    expect(strongs(split)).toEqual([]);
    expect(split).toContain("**starts here<br>ends here**");
    expect(plainText("**starts here\nends here**")).toBe("**starts here\nends here**");
  });

  it("escapes first: nothing inside the asterisks becomes markup", () => {
    const html = body(`**<img src=x onerror=alert(1)> & "q" </strong><script>x</script>**`);
    expect(strongs(html)).toEqual(["&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot; &lt;/strong&gt;&lt;script&gt;x&lt;/script&gt;"]);
    expect(html).not.toMatch(/<script|<img src=x/);
    expect(html.match(/<img /g)).toHaveLength(1);
  });

  it("doesn't nest, and nothing else with asterisks means anything", () => {
    for (const text of ["2 * 3 * 4", "a ** b", "** spaced **", "****", "***", "**", "*single*", "**unclosed", "trailing**", "_under_ __score__ `code` # heading [link](https://x.example)"]) {
      expect([text, strongs(body(text))]).toEqual([text, []]);
      expect(plainText(text)).toBe(text);
    }
    // The innermost pair is the only one made bold; leftover asterisks stay as written.
    expect(strongs(body("****deep****"))).toEqual(["deep"]);
    expect(body("****deep****")).toContain('**<strong style="font-weight:bold">deep</strong>**');
    expect(strongs(body("**a *b* c**"))).toEqual([]);
    expect(body("# heading")).not.toMatch(/<h2|<h3|<em|<code/);
  });

  it("keeps a link inside it a link, and the hidden inbox preview has no asterisks", () => {
    const html = body("**Write to info@ds3.club** today.");
    expect(html).toMatch(/<strong [^>]*><a href="mailto:info@ds3\.club"[^>]*>info@ds3\.club<\/a><\/strong>|<strong [^>]*>Write to <a href="mailto:info@ds3\.club"[^>]*>info@ds3\.club<\/a><\/strong>/);
    const first = renderEmail("Hi Alex,\n\n**Read this.** Then that.", { subject: "s" });
    expect(first).toMatch(/<div style="display:none;[^"]*">Read this\.<\/div>/);
  });
});

describe("the accepted-hacker email's bold deadline", () => {
  const template = DEFAULT_TEMPLATES["accepted:hacker"];
  const expectBold = (m: { html: string; text: string }) => {
    expect(strongs(m.html)).toEqual(["you&#39;ve been accepted", "Do that by Wednesday, December 23"]);
    expect(m.html).not.toContain("**");
    expect(m.text).not.toContain("**");
    expect(m.text).toContain("Your spot isn't confirmed until you tell us you're coming. Do that by Wednesday, December 23, and sign the liability waiver (required to attend), both in the portal.");
    expect(m.text).toContain("We'll email you again before the event with the schedule, parking, what to bring and everything else.");
  };

  it("is written with the asterisks, once", () => {
    expect(template.body.match(/\*\*[^*]+\*\*/g)).toEqual(["**you've been accepted**", "**Do that by Wednesday, December 23**"]);
  });

  it("is bold in what send-email builds, with a plain-text part that has no asterisks", () => {
    expectBold(buildMessage(template, alex({ travel: 100 }), "decision"));
    expectBold(buildMessage(template, alex({ travel: 0 }), "decision"));
    expectBold(buildMessage(template, alex(), "decision"));
  });

  it("is bold in the console's previews (a real row, and the Release dialog's sample)", () => {
    const row = { id: "a1", first_name: "Alex", last_name: "Example", applicant_type: "hacker", status: "accepted", code: "DH27-H001", travel: null } as unknown as Row;
    expectBold(previewEmail(template, row, "decision"));
    expectBold(previewDecisionEmail("accepted:hacker", template));
  });

  it("is bold in the Testing tab's copies", () => {
    for (const sample of ["accepted-hacker-travel", "accepted-hacker-no-travel", "accepted-hacker"] as const) {
      expect(TEST_SAMPLES[sample]).toBeTruthy();
      const m = testMessage(sample, template)!;
      expectBold(m);
      expect(m.subject).toBe("[Test] You're in! Welcome to DataHacks 2027");
    }
  });

  it("passes the release dialog's template check, as do asterisks an organizer types", () => {
    expect(templateProblem(template)).toBeNull();
    expect(templateProblem({ subject: "s", body: "Hi {{first_name}}, **read this** and 2 * 3 ** 4" })).toBeNull();
  });

  it("every decision email bolds its verdict once, in the body; no subject and no other email uses asterisks", () => {
    for (const [key, t] of Object.entries(DEFAULT_TEMPLATES)) {
      expect(t.subject, key).not.toContain("**");
      expect(t.body.match(/\*\*[^*\n]+\*\*/g)?.length ?? 0, key).toBe(key === "accepted:hacker" ? 2 : 1);
      expect(templateProblem(t), key).toBeNull();
    }
    for (const t of [SPOT_OFFER_TEMPLATE, ...Object.values(BLASTS)]) expect(`${(t as { subject: string }).subject}\n${(t as { body: string }).body}`).not.toContain("**");
  });

  it("the waitlisted hacker email says it up front: subject first, bold in the body", () => {
    const t = DEFAULT_TEMPLATES["waitlisted:hacker"];
    expect(t.subject).toBe("You're on the waitlist for DataHacks 2027");
    expect(t.body).toContain("**you're on our waitlist**");
    expect(templateProblem(t)).toBeNull();
  });
});
