// The look of every email DataHacks sends: turns the plain text of an email
// (placeholders already filled in) into the branded HTML version. The plain
// text stays the email's text alternative, exactly as written; this only
// decides how the same words look.
//
// Used by send-email (decisions, day-of offers, blasts and test copies), the
// "We've received your application" email (receivedEmail.ts) and the
// organizer console's previews (src/organizer/EmailPreview.tsx), so what an
// organizer sees is what goes out. No imports: it runs in Deno and in the
// browser.
//
// What it makes of the text, and nothing more:
//   - a blank line starts a new paragraph; single line breaks are kept
//   - lines starting with "- " become a bulleted list
//   - a line that is only the portal's address becomes the one button
//     ("Open your portal"), with the address still under it as a plain link
//   - other web addresses and email addresses become links
//   - **words** on one line are shown bold (and without the asterisks in the
//     plain-text email, plainText below); no other markup means anything
//   - where {{qr}} was (QR_MARK), the check-in QR code image
//   - the last short block (the sign-off) is set apart, words unchanged
//   - the first sentence after the greeting is repeated, hidden, as the line
//     an inbox shows next to the subject
// The heading above the text is the email's own subject. Nothing is added to
// what the email says except the footer (who sent it and how to reach us).
//
// Everything is escaped first: the text comes from organizers and, through the
// placeholders, from applicants (docs/untrusted-input.md), and none of it can
// become markup. Links are only ever made from http(s) addresses and plain
// email addresses found in the text.
//
// Email clients, not browsers, show this: tables for layout, inline styles
// only (no <style>, no web fonts, no scripts), images by absolute https URL
// with their size and alt text set, so it reads fine with images blocked.

/** Where {{qr}} was in the filled text: an image in the HTML, the code in plain text. */
export const QR_MARK = "\u0000qr\u0000";

/** Where the header image lives (public/email/ in this repo, served by the site). */
export const EMAIL_ASSET_BASE = "https://datahacks.ds3ucsd.com";
export const PORTAL_BUTTON_LABEL = "Open your portal";

/**
 * A subtle accent, never different words: "accepted" tints the heading band
 * green; the others (waitlisted and rejected included) stay neutral.
 */
export type EmailTone = "accepted" | "waitlisted" | "rejected" | "neutral";

export type EmailLayoutOptions = {
  /** The email's subject, placeholders filled: shown as the heading. */
  subject: string;
  tone?: EmailTone;
  /**
   * The check-in QR code for QR_MARK. `src` is the image (cid:... in a real
   * email); without it a placeholder box is drawn (the console's preview).
   */
  qr?: { code: string; src?: string } | null;
  /** A line above the email, for test copies ("Test copy, sent to you as an organizer..."). */
  note?: string;
  /** Overrides EMAIL_ASSET_BASE (for looking at the email before the site has the image). */
  assetBase?: string;
};

// Colours and type, from the DataHacks 2027 site (the homepage's parchment and
// wood browns; its title is a Roman serif, so headings fall back to Georgia).
const C = {
  // Dirt and grass, as on the site's FAQ section; the card stays parchment so the text reads.
  page: "#6b3a1a",
  onPage: "#f3dfc0",
  banner: "#f7e6c4",
  card: "#fffaf1",
  edge: "#3f210d",
  ink: "#2f2115",
  heading: "#3f2a17",
  muted: "#6e5a46",
  link: "#7a4a1e",
  button: "#4a7a14",
  buttonText: "#ffffff",
  acceptedBand: "#e6efd6",
  acceptedInk: "#2d4a12",
};
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const SERIF = "Georgia, 'Times New Roman', Times, serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Courier New', monospace";

const WIDTH = 600;
const PAD = 32;
/**
 * The header image, and the only one: public/email/datahacks-2027-header.jpg,
 * 1200 x 500, shown at half size (the site's wordmark, datasaur, bee and grass).
 * Sent emails keep pointing at a header's path, so a new design gets a new file
 * name: datahacks-2027.png stays for the emails sent with it.
 */
const BANNER = { path: "/email/datahacks-2027-header.jpg", width: WIDTH, height: 250, alt: "DataHacks 2027" };

export const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const PORTAL_LINE = /^https:\/\/datahacks\.ds3ucsd\.com\/portal(?:[/?#][^\s<>"']*)?$/;
/** A web address, or a plain email address. */
const LINKABLE = /(https?:\/\/[^\s<>"']+)|([A-Za-z0-9._+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;

const linkStyle = `color:${C.link};text-decoration:underline`;

/**
 * **words**: the one piece of emphasis an email's text can ask for. Both pairs
 * of asterisks on the same line, with no asterisk between them, around text
 * that doesn't start or end with a space. Anything else with asterisks in it
 * is just text.
 */
const BOLD = /\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*/g;

/** The email's plain-text alternative: the same words, without the asterisks of **bold**. */
export const plainText = (text: string) => text.replace(BOLD, "$1");

/** One line of text as HTML: escaped, with addresses made into links and **words** bold. */
function inline(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(BOLD)) {
    const at = match.index ?? 0;
    out += linked(text.slice(last, at)) + `<strong style="font-weight:bold">${linked(match[1])}</strong>`;
    last = at + match[0].length;
  }
  return out + linked(text.slice(last));
}

/** Text as HTML: escaped (always, before anything else is made of it), with addresses made into links. */
function linked(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(LINKABLE)) {
    const at = match.index ?? 0;
    let found = match[0];
    if (match[1]) {
      // Punctuation that ends the sentence isn't part of the address.
      found = found.replace(/[.,;:!?)\]]+$/, "");
      if (!/^https?:\/\/[^/]/.test(found)) continue;
    }
    out += escapeHtml(text.slice(last, at));
    const href = match[1] ? found : `mailto:${found}`;
    out += `<a href="${escapeHtml(href)}" style="${linkStyle}">${escapeHtml(found)}</a>`;
    last = at + found.length;
  }
  return out + escapeHtml(text.slice(last));
}

type Block =
  | { kind: "text"; lines: string[] }
  | { kind: "list"; items: string[] }
  | { kind: "button"; url: string }
  | { kind: "qr" };

/** The text as blocks, in order. */
function blocksOf(text: string): Block[][] {
  // {{qr}} always stands alone: the image is a block wherever it was written.
  const clean = text
    .replace(/\r\n?/g, "\n")
    .split(QR_MARK).join(`\n\n${QR_MARK}\n\n`)
    // deno-lint-ignore no-control-regex
    // eslint-disable-next-line no-control-regex
    .replace(/[\x01-\x08\x0b-\x1f\x7f]/g, " ");
  const groups: Block[][] = [];
  for (const chunk of clean.split(/\n[ \t]*(?:\n[ \t]*)+/)) {
    const lines = chunk.split("\n").map(l => l.replace(/\s+$/, "")).filter(l => l.trim() !== "");
    if (lines.length === 0) continue;
    const group: Block[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      const previous = group[group.length - 1];
      if (trimmed === QR_MARK) group.push({ kind: "qr" });
      else if (PORTAL_LINE.test(trimmed)) group.push({ kind: "button", url: trimmed });
      else if (/^- \S/.test(trimmed)) {
        if (previous?.kind === "list") previous.items.push(trimmed.slice(2).trim());
        else group.push({ kind: "list", items: [trimmed.slice(2).trim()] });
      } else if (previous?.kind === "text") previous.lines.push(trimmed);
      else group.push({ kind: "text", lines: [trimmed] });
    }
    groups.push(group);
  }
  return groups;
}

/** The sign-off: the last block, when it's a few short lines of plain text. */
const isSignOff = (group: Block[]) =>
  group.length === 1 && group[0].kind === "text" && group[0].lines.length >= 2 && group[0].lines.length <= 5 &&
  group[0].lines.every(l => l.length <= 70);

/**
 * A long word (a web address, a long name) breaks onto the next line instead of
 * pushing the email wider than the screen: without it a 90-character link made
 * the 600px card 1,200px wide.
 */
const WRAP = "word-break:break-word;overflow-wrap:anywhere";

const P = `margin:0 0 16px;font-family:${SANS};font-size:16px;line-height:1.6;color:${C.ink};${WRAP}`;

function button(url: string, large: boolean): string {
  const href = escapeHtml(url);
  const size = large ? "padding:15px 34px;font-size:17px" : "padding:13px 28px;font-size:16px";
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 10px"><tr>` +
    `<td align="center" bgcolor="${C.button}" style="background-color:${C.button};border-radius:6px">` +
    `<a href="${href}" target="_blank" style="display:inline-block;${size};font-family:${SANS};font-weight:bold;line-height:1.25;color:${C.buttonText};text-decoration:none;border-radius:6px">${PORTAL_BUTTON_LABEL}</a>` +
    `</td></tr></table>` +
    `<p style="margin:0 0 16px;font-family:${SANS};font-size:13px;line-height:1.5;color:${C.muted};${WRAP}">Or use this link: <a href="${href}" style="${linkStyle};color:${C.muted}">${href}</a></p>`
  );
}

function qrImage(qr: EmailLayoutOptions["qr"]): string {
  const code = escapeHtml(qr?.code ?? "");
  const picture = qr?.src
    ? `<img src="${escapeHtml(qr.src)}" alt="Check-in QR code ${code}" width="200" height="200" style="display:block;border:0;width:200px;height:200px">`
    : `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="200" height="200" style="width:200px;height:200px;border:1px dashed ${C.muted};font-family:${SANS};font-size:13px;line-height:1.4;color:${C.muted}">QR code${code ? `<br>for ${code}` : ""}</td></tr></table>`;
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 18px"><tr>` +
    `<td align="center" bgcolor="#ffffff" style="background-color:#ffffff;border:1px solid ${C.edge};border-radius:6px;padding:14px 14px 10px">${picture}` +
    (code ? `<div style="padding-top:8px;font-family:${MONO};font-size:14px;line-height:1.3;letter-spacing:1px;color:#2f2115">${code}</div>` : "") +
    `</td></tr></table>`
  );
}

/**
 * The HTML email for `text` (the plain-text email, placeholders filled, with
 * QR_MARK where {{qr}} was). A whole document: pass it to the mailer as `html`,
 * or to a sandboxed iframe to preview it.
 */
export function renderEmail(text: string, options: EmailLayoutOptions): string {
  const tone = options.tone ?? "neutral";
  const base = (options.assetBase ?? EMAIL_ASSET_BASE).replace(/\/+$/, "");
  const groups = blocksOf(text);
  const signOffAt = groups.length > 1 && isSignOff(groups[groups.length - 1]) ? groups.length - 1 : -1;
  let buttonUsed = false;

  const body = groups.map((group, g) => {
    if (g === signOffAt) {
      const lines = (group[0] as { lines: string[] }).lines;
      return (
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:26px 0 0"><tr>` +
        `<td style="border-top:1px solid ${C.edge};padding:18px 0 0;font-family:${SANS};font-size:15px;line-height:1.6;color:${C.muted};${WRAP}">` +
        lines.map(inline).join("<br>") +
        `</td></tr></table>`
      );
    }
    return group.map((block, b) => {
      // A line leading into a list or the button sits closer to it than a paragraph does.
      const leadIn = b < group.length - 1;
      switch (block.kind) {
        case "text":
          return `<p style="${leadIn ? P.replace("0 0 16px", "0 0 8px") : P}">${block.lines.map(inline).join("<br>")}</p>`;
        case "list":
          return (
            `<ul style="margin:0 0 16px;padding:0 0 0 22px;font-family:${SANS};font-size:16px;line-height:1.6;color:${C.ink};${WRAP}">` +
            block.items.map(item => `<li style="margin:0 0 6px;padding:0">${inline(item)}</li>`).join("") +
            `</ul>`
          );
        case "button":
          // One primary button; a second portal line is a plain link.
          if (buttonUsed) return `<p style="${P}">${inline(block.url)}</p>`;
          buttonUsed = true;
          return button(block.url, tone === "accepted");
        case "qr":
          return qrImage(options.qr);
      }
    }).join("");
  }).join("");

  // What an inbox shows after the subject: the email's own first sentence
  // (past the greeting), not shown in the email itself.
  const opening = groups.flat().filter((b): b is { kind: "text"; lines: string[] } => b.kind === "text").map(b => plainText(b.lines.join(" ")));
  const first = (opening.find(t => !/^.{0,40},$/.test(t)) ?? "").match(/^.*?[.!?](?=\s|$)/)?.[0] ?? "";
  const preheader = first
    ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${C.page};mso-hide:all">${escapeHtml(first.slice(0, 160))}</div>`
    : "";

  const subject = options.subject.replace(/\s+/g, " ").trim();
  const accepted = tone === "accepted";
  const heading = subject
    ? `<tr><td bgcolor="${accepted ? C.acceptedBand : C.card}" style="background-color:${accepted ? C.acceptedBand : C.card};padding:${accepted ? `22px ${PAD}px 20px` : `30px ${PAD}px 0`}">` +
      `<h1 style="margin:0;font-family:${SERIF};font-size:24px;line-height:1.3;font-weight:bold;color:${accepted ? C.acceptedInk : C.heading};${WRAP}">${escapeHtml(subject)}</h1>` +
      `</td></tr>`
    : "";

  const note = options.note?.trim()
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:${WIDTH}px;margin:0 auto 12px"><tr>` +
      `<td style="border:1px dashed ${C.onPage};border-radius:6px;padding:10px 14px;font-family:${SANS};font-size:13px;line-height:1.5;color:${C.onPage};${WRAP}">${escapeHtml(options.note.trim())}</td>` +
      `</tr></table>`
    : "";

  const banner =
    `<img src="${escapeHtml(base + BANNER.path)}" alt="${BANNER.alt}" width="${BANNER.width}" height="${BANNER.height}" ` +
    `style="display:block;border:0;outline:none;width:100%;max-width:${BANNER.width}px;height:auto;font-family:${SERIF};font-size:26px;font-weight:bold;line-height:${BANNER.height}px;color:${C.heading};text-align:center">`;

  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">` +
    `<title>${escapeHtml(subject || "DataHacks 2027")}</title></head>` +
    `<body style="margin:0;padding:0;background-color:${C.page};-webkit-text-size-adjust:100%">` +
    preheader +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${C.page}" style="background-color:${C.page}"><tr>` +
    `<td align="center" style="padding:24px 12px 32px">` +
    note +
    `<!--[if mso]><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${WIDTH}" align="center"><tr><td><![endif]-->` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${C.card}" style="max-width:${WIDTH}px;margin:0 auto;background-color:${C.card};border:1px solid ${C.edge}">` +
    `<tr><td align="center" bgcolor="${C.banner}" style="background-color:${C.banner};font-size:0;line-height:0">${banner}</td></tr>` +
    heading +
    `<tr><td align="left" style="padding:${accepted ? 26 : 18}px ${PAD}px 30px">${body}</td></tr>` +
    `</table>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:${WIDTH}px;margin:0 auto"><tr>` +
    `<td align="center" style="padding:18px ${PAD}px 0;font-family:${SANS};font-size:12px;line-height:1.6;color:${C.onPage}">` +
    `DataHacks 2027 &middot; Data Science Student Society (DS3) at UC San Diego<br>` +
    `<a href="mailto:info@ds3.club" style="color:${C.onPage};text-decoration:underline">info@ds3.club</a> &middot; ` +
    `<a href="https://datahacks.ds3ucsd.com" style="color:${C.onPage};text-decoration:underline">datahacks.ds3ucsd.com</a>` +
    `</td></tr></table>` +
    `<!--[if mso]></td></tr></table><![endif]-->` +
    `</td></tr></table></body></html>`
  );
}
