// The mailbox script (Code.gs) run under Node with Google's services faked.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = readFileSync(resolve(process.cwd(), "scripts/waiver-inbox/Code.gs"), "utf8");

// Headers shaped like a real notice delivered through UC San Diego's mail filter
// (Proofpoint rewrites links, so Gmail's DKIM check is "neutral"; SPF passes).
const GOOD = [
  "Delivered-To: owner@example.com",
  "Received: by 2002:a05:1234 with SMTP id x1; Thu, 5 Nov 2026 14:38:43 -0800 (PST)",
  "ARC-Authentication-Results: i=1; mx.google.com;",
  "       dkim=neutral (body hash did not verify) header.i=@docusign.net header.s=awsses1 header.b=abc;",
  "       spf=pass (google.com: domain of 0101-000000@mail11.docusign.net designates 192.0.2.1 as permitted sender) smtp.mailfrom=0101-000000@mail11.docusign.net",
  "Return-Path: <0101-000000@mail11.docusign.net>",
  "Authentication-Results: mx.google.com;",
  "       dkim=neutral (body hash did not verify) header.i=@docusign.net header.s=awsses1 header.b=abc;",
  "       dkim=neutral (body hash did not verify) header.i=@amazonses.com header.s=k1 header.b=def;",
  "       spf=pass (google.com: domain of 0101-000000@mail11.docusign.net designates 192.0.2.1 as permitted sender) smtp.mailfrom=0101-000000@mail11.docusign.net",
  "Authentication-Results: ppops.net; spf=pass smtp.mailfrom=0101-000000@mail11.docusign.net; dkim=pass header.s=awsses1 header.d=docusign.net; dmarc=pass header.from=docusign.net",
  "From: Docusign via Docusign <dse@docusign.net>",
  "Subject: Completed: x",
].join("\r\n");

const google = line => ["Delivered-To: owner@example.com", "Authentication-Results: mx.google.com;", "       " + line, "From: Docusign via Docusign <dse@docusign.net>"].join("\r\n");

function load({ threads = [], respond = () => ({ code: 200, body: '{"status":"recorded"}' }), props } = {}) {
  const calls = [], labels = {}, logs = [], triggers = [];
  const label = name => (labels[name] ??= { name });
  const env = {
    console: { log: m => logs.push(m) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => props ?? { SUPABASE_URL: "https://db.example.com", SUPABASE_KEY: "public", INBOX_TOKEN: "t".repeat(40), EVENT_CODE: "DH27", SUBJECT_MARK: "DataHacks 2027" } }) },
    GmailApp: {
      getUserLabelByName: n => labels[n] ?? null,
      createLabel: label,
      search: (q, start, max) => { env.query = q; return threads.slice(start, start + max); },
    },
    UrlFetchApp: { fetch: (url, opts) => { calls.push({ url, opts, body: JSON.parse(opts.payload) }); const r = respond(calls.length); return { getResponseCode: () => r.code, getContentText: () => r.body }; } },
    ScriptApp: { getProjectTriggers: () => triggers, deleteTrigger() {}, newTrigger: fn => ({ timeBased: () => ({ everyMinutes: n => ({ create: () => triggers.push({ fn, n, getHandlerFunction: () => fn }) }) }) }) },
  };
  const names = Object.keys(env);
  const api = new Function(...names, SRC + "\nreturn { parseSubject, trustedHeaders, fromDocuSign, scoop, install, selfTest };")(...names.map(n => env[n]));
  return { api, calls, labels, logs, env, triggers };
}

const SUBJECT = "Completed: DataHacks 2027: please sign your liability waiver (Sam Lee, Sam.Lee@Example.com)";
const message = (o = {}) => ({
  getSubject: () => o.subject ?? SUBJECT,
  getFrom: () => o.from ?? "Docusign via Docusign <dse@docusign.net>",
  getRawContent: () => (o.headers ?? GOOD) + "\r\n\r\nbody",
  getDate: () => new Date("2026-12-13T18:00:00Z"),
  getId: () => o.id ?? "m1",
});
const thread = (...messages) => { const t = { labels: [], getMessages: () => messages, addLabel: l => (t.labels.push(l.name), t) }; return t; };

describe("parseSubject", () => {
  const { api } = load();
  it("reads the name and email at the end, lower-casing the email", () => {
    expect(api.parseSubject(SUBJECT)).toEqual({ name: "Sam Lee", email: "sam.lee@example.com" });
  });
  it("reads an email on its own, which is what the template sends", () => {
    expect(api.parseSubject("Completed: DataHacks 2027: sign your liability waiver (Sam.Lee@Example.com)")).toEqual({ name: "", email: "sam.lee@example.com" });
  });
  it("takes the last email when a name contains commas or another email", () => {
    expect(api.parseSubject("Completed: W (a@example.org, Sam, sam@example.com)").email).toBe("sam@example.com");
  });
  it.each([
    ["no Completed prefix", "DataHacks 2027 waiver (Sam Lee, sam@example.com)"],
    ["a reply", "Re: Completed: DataHacks 2027 waiver (Sam Lee, sam@example.com)"],
    ["no signer", "Completed: DataHacks 2027: please sign your liability waiver"],
    ["unfilled merge fields", "Completed: W ([[Participant_UserName]], [[Participant_Email]])"],
    ["an unfilled email field", "Completed: W ([[Participant_Email]])"],
    ["two emails with no comma", "Completed: W (a@example.org sam@example.com)"],
    ["a cut-off subject", "Completed: DataHacks 2027: sign your liability waiver (sam@example.c"],
    ["parentheses inside the name", "Completed: W (Sam (x@example.org) Lee, sam@example.com)"],
    ["text after the signer", "Completed: W (Sam, sam@example.com) and more"],
    ["empty", ""],
  ])("refuses %s", (_, subject) => expect(api.parseSubject(subject)).toBeNull());
  it("the built-in self test passes", () => { const l = load(); l.api.selfTest(); expect(l.logs).toEqual(["parser ok"]); });
});

describe("trustedHeaders", () => {
  const { api } = load();
  it("accepts a real notice that came through the campus mail filter (SPF passes, DKIM neutral)", () => expect(api.trustedHeaders(GOOD)).toBe(true));
  it("accepts DKIM pass for docusign.net", () => expect(api.trustedHeaders(google("dkim=pass header.i=@docusign.net header.s=s1; spf=fail smtp.mailfrom=a@example.com"))).toBe(true));
  it.each([
    ["SPF pass for another domain", "spf=pass (ok) smtp.mailfrom=a@example.com"],
    ["a lookalike domain", "spf=pass (ok) smtp.mailfrom=a@notdocusign.net"],
    ["docusign.net as a prefix", "spf=pass (ok) smtp.mailfrom=a@docusign.net.example.com"],
    ["SPF fail for docusign.net", "spf=fail (bad) smtp.mailfrom=a@mail11.docusign.net"],
    ["SPF softfail", "spf=softfail (bad) smtp.mailfrom=a@mail11.docusign.net"],
    ["DKIM pass for another signer only", "dkim=pass header.i=@example.com; spf=none smtp.mailfrom=a@example.com"],
    ["DKIM neutral for docusign.net and no SPF", "dkim=neutral (body hash did not verify) header.i=@docusign.net"],
  ])("refuses %s", (_, line) => expect(api.trustedHeaders(google(line))).toBe(false));
  it("ignores a filter's or the sender's own Authentication-Results", () => {
    const forged = ["Authentication-Results: mx.google.com;", "       spf=fail smtp.mailfrom=a@example.com", "Authentication-Results: ppops.net; dkim=pass header.d=docusign.net; dmarc=pass", "Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=a@mail11.docusign.net"].join("\r\n");
    expect(api.trustedHeaders(forged)).toBe(false);
  });
  it("refuses a quoted sender name that ends in @docusign.net at another domain (post-merge review)", () => {
    // SPF passes for evil.example; the envelope sender is "x@docusign.net "@evil.example.
    expect(api.trustedHeaders(google('spf=pass (google.com: domain of "x@docusign.net "@evil.example designates 192.0.2.9 as permitted sender) smtp.mailfrom="x@docusign.net "@evil.example'))).toBe(false);
    expect(api.trustedHeaders(google("spf=pass smtp.mailfrom=x@docusign.net@evil.example"))).toBe(false);
    expect(api.trustedHeaders(google("spf=pass smtp.mailfrom=a@b@docusign.net"))).toBe(false);
  });
  it("refuses when Gmail said nothing", () => {
    expect(api.trustedHeaders("Authentication-Results: ppops.net; dkim=pass header.d=docusign.net; dmarc=pass header.from=docusign.net")).toBe(false);
    expect(api.trustedHeaders("ARC-Authentication-Results: i=1; mx.google.com; spf=pass smtp.mailfrom=a@mail11.docusign.net")).toBe(false);
    expect(api.trustedHeaders("")).toBe(false);
  });
});

describe("scoop", () => {
  it("records a genuine notice and labels it done", () => {
    const t = thread(message());
    const l = load({ threads: [t] });
    l.api.scoop();
    expect(l.calls).toHaveLength(1);
    expect(l.calls[0].url).toBe("https://db.example.com/rest/v1/rpc/record_waiver_from_inbox");
    expect(l.calls[0].body).toEqual({ p_token: "t".repeat(40), p_event_code: "DH27", p_email: "sam.lee@example.com", p_signed_at: "2026-12-13T18:00:00.000Z", p_note: "inbox m1" });
    expect(l.calls[0].opts.headers.apikey).toBe("public");
    expect(t.labels).toEqual(["dh-waiver/recorded"]);
  });
  it("searches only unlabelled Completed notices for this event", () => {
    const l = load();
    l.api.scoop();
    expect(l.env.query).toBe('from:docusign.net subject:"Completed:" subject:"DataHacks 2027" -label:dh-waiver-recorded -label:dh-waiver-needs-review newer_than:60d');
  });
  it("already on file also counts as done", () => {
    const t = thread(message());
    load({ threads: [t], respond: () => ({ code: 200, body: '{"status":"already_on_file"}' }) }).api.scoop();
    expect(t.labels).toEqual(["dh-waiver/recorded"]);
  });
  it.each(["no_match", "ambiguous", "bad_email", "no_event"])("%s goes to needs-review", status => {
    const t = thread(message());
    load({ threads: [t], respond: () => ({ code: 200, body: JSON.stringify({ status }) }) }).api.scoop();
    expect(t.labels).toEqual(["dh-waiver/needs-review"]);
  });
  it.each([
    ["a sender that isn't docusign.net", { from: "Docusign <dse@docusign.net.example.com>" }],
    ["a display name pretending to be DocuSign", { from: '"dse@docusign.net" <a@example.com>' }],
    ["a message Gmail doesn't vouch for", { headers: google("spf=pass smtp.mailfrom=a@example.com") }],
    ["a subject with no signer", { subject: "Completed: DataHacks 2027: please sign your liability waiver" }],
  ])("never calls the portal for %s", (_, o) => {
    const t = thread(message(o));
    const l = load({ threads: [t] });
    l.api.scoop();
    expect(l.calls).toHaveLength(0);
    expect(t.labels).toEqual(["dh-waiver/needs-review"]);
  });
  it("a portal error leaves the thread unlabelled so the next run retries, and stops the run", () => {
    const a = thread(message({ id: "a" })), b = thread(message({ id: "b" }));
    const l = load({ threads: [a, b], respond: () => ({ code: 500, body: "boom" }) });
    expect(() => l.api.scoop()).toThrow(/Portal answered 500/);
    expect(a.labels).toEqual([]);
    expect(b.labels).toEqual([]);
  });
  it("a refused token (401/403) also throws and labels nothing", () => {
    const t = thread(message());
    expect(() => load({ threads: [t], respond: () => ({ code: 403, body: '{"code":"42501"}' }) }).api.scoop()).toThrow(/403/);
    expect(t.labels).toEqual([]);
  });
  it("handles several threads, each on its own", () => {
    const a = thread(message({ id: "a" })), b = thread(message({ id: "b", subject: "Completed: DataHacks 2027 (X, x@example.org)" })), c = thread(message({ id: "c", from: "x <a@example.com>" }));
    const l = load({ threads: [a, b, c], respond: n => ({ code: 200, body: JSON.stringify({ status: n === 1 ? "recorded" : "no_match" }) }) });
    l.api.scoop();
    expect(l.calls.map(x => x.body.p_email)).toEqual(["sam.lee@example.com", "x@example.org"]);
    expect([a.labels, b.labels, c.labels]).toEqual([["dh-waiver/recorded"], ["dh-waiver/needs-review"], ["dh-waiver/needs-review"]]);
  });
  it("never sends the token anywhere but the portal", () => {
    const l = load({ threads: [thread(message())] });
    l.api.scoop();
    expect(l.calls.every(c => c.url.startsWith("https://db.example.com/"))).toBe(true);
    expect(l.logs.join(" ")).not.toContain("t".repeat(40));
  });
});

describe("install", () => {
  it("makes both labels and exactly one every-minute trigger, even when run twice", () => {
    const l = load();
    l.api.install();
    expect(Object.keys(l.labels).sort()).toEqual(["dh-waiver/needs-review", "dh-waiver/recorded"]);
    expect(l.triggers.map(t => [t.fn, t.n])).toEqual([["scoop", 1]]);
  });
});
