// The {{travel}} placeholder of the decision emails: what it says and how it's
// filled. Shared by the send-email function (which reads each person's amount
// from the database) and the organizer console's preview (src/organizer/templates.ts),
// so both show the same words. No imports: it runs in Deno and in the browser.

/** What an accepted hacker is told about their travel reimbursement; nothing when the amount is 0. */
export const travelSentence = (amount: number): string =>
  Number.isInteger(amount) && amount > 0
    ? `You're eligible for up to $${amount} in travel reimbursement. To receive it, you need to submit a project at DataHacks. Please keep your travel receipts, and we'll follow up with how to claim it.`
    : "";

/** What an accepted hacker who asked for travel reimbursement is told when they aren't getting any. */
export const TRAVEL_NONE_SENTENCE =
  "We received many competitive applications this year, and unfortunately we aren't able to offer you travel reimbursement. We'd still love to see you at DataHacks.";

/**
 * The {{travel}} text for an accepted hacker. `amount` is null for someone who
 * can't get one and never asked (UC San Diego, or didn't tick the box): they're
 * told nothing. Someone who asked is told their amount, or that there is none.
 */
export const travelLine = (amount: number | null | undefined): string =>
  amount === null || amount === undefined ? "" : travelSentence(amount) || TRAVEL_NONE_SENTENCE;

const MARK = /\{\{\s*travel\s*\}\}/;

/** Whether a template uses {{travel}}. */
export const usesTravel = (text: string) => MARK.test(text);

/**
 * Puts `sentence` where {{travel}} is. With no sentence (nothing to
 * reimburse), a {{travel}} on a line of its own goes along with one of the
 * blank lines around it, so no empty paragraph is left; inside a line, it goes
 * with the space before it.
 */
export function fillTravel(text: string, sentence: string): string {
  if (!MARK.test(text)) return text;
  if (sentence) return text.replace(new RegExp(MARK.source, "g"), sentence);
  const blank = (line: string | undefined) => line === undefined || line.trim() === "";
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const rest = line.replace(new RegExp(` ?${MARK.source}`, "g"), "");
    if (MARK.test(line) && rest.trim() === "") {
      // Its own paragraph: drop the line, and one blank line next to it when it had one on both sides.
      if (blank(out[out.length - 1])) {
        if (i + 1 >= lines.length) { if (out.length) out.pop(); }
        else if (blank(lines[i + 1])) i++;
      }
      continue;
    }
    out.push(rest);
  }
  return out.join("\n");
}
