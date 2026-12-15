/**
 * DataHacks waiver inbox listener (Google Apps Script).
 *
 * Runs in the mailbox that owns the DocuSign PowerForm. DocuSign emails that
 * mailbox "Completed: <subject>" for every signed waiver, and the template's
 * subject ends with "(<signer email>)". Every minute this reads
 * the new notices and tells the portal who signed
 * (public.record_waiver_from_inbox, migration *_waiver_inbox.sql).
 *
 * Set up: docs/waiver-inbox.md. Settings live in Script Properties, never here:
 *   SUPABASE_URL   https://<project>.supabase.co
 *   SUPABASE_KEY   the site's public (anon) key
 *   INBOX_TOKEN    the secret whose SHA-256 is in waiver_inbox_keys
 *   EVENT_CODE     DH27
 *   SUBJECT_MARK   text every waiver subject contains, e.g. "DataHacks 2027"
 */

var DONE = "dh-waiver/recorded";
var REVIEW = "dh-waiver/needs-review";
var MAX_PER_RUN = 40;

/**
 * "Completed: ... (email)" or "Completed: ... (Name, email)" -> { name, email } or null.
 * Anchored at the end, so nothing earlier in the subject can smuggle one in.
 */
function parseSubject(subject) {
  var m = /^Completed:.*\((?:([^()]*),\s*)?([^\s(),<>]+@[^\s(),<>]+)\)\s*$/.exec(String(subject || ""));
  return m ? { name: (m[1] || "").trim(), email: m[2].trim().toLowerCase() } : null;
}

/**
 * True when Gmail's own check says DocuSign's servers sent it. Takes the raw
 * headers. Only the top-most "Authentication-Results: mx.google.com" counts:
 * Gmail adds it last, so a sender can't put one above it. Either of:
 *   - DKIM passes for docusign.net, or
 *   - SPF passes for an envelope sender at docusign.net.
 * UC San Diego's mail filter rewrites links before Gmail sees the message, which
 * breaks the DKIM body hash ("dkim=neutral"), so in practice SPF is the one that
 * passes. Gmail checks SPF against the original sending server. The sender's
 * name part can't hold a quote or a second @, so a quoted name ending in
 * "@docusign.net " at some other domain doesn't pass for DocuSign.
 */
function trustedHeaders(headers) {
  var lines = String(headers || "").replace(/\r\n/g, "\n").split(/\n(?=\S)/);
  for (var i = 0; i < lines.length; i++) {
    var m = /^Authentication-Results:\s*mx\.google\.com;([\s\S]*)$/i.exec(lines[i]);
    if (!m) continue;
    var auth = m[1].replace(/\s+/g, " ");
    var dkim = /(^|;)\s*dkim=pass\b[^;]*\bheader\.i=@docusign\.net(\s|;|$)/i.test(auth);
    var spf = /(^|;)\s*spf=pass\b[^;]*\bsmtp\.mailfrom=[^\s"@]*@([a-z0-9-]+\.)*docusign\.net(\s|;|$)/i.test(auth);
    return dkim || spf;
  }
  return false;
}

/** True when the message is From docusign.net and Gmail vouches for it. */
function fromDocuSign(message) {
  var from = (/<([^>]+)>\s*$/.exec(message.getFrom()) || [null, message.getFrom()])[1].trim().toLowerCase();
  if (!/@docusign\.net$/.test(from)) return false;
  var raw = message.getRawContent();
  var end = raw.search(/\r?\n\r?\n/);
  return trustedHeaders(end > 0 ? raw.slice(0, end) : raw);
}

function label_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function record_(props, email, signedAt, note) {
  var res = UrlFetchApp.fetch(props.SUPABASE_URL + "/rest/v1/rpc/record_waiver_from_inbox", {
    method: "post",
    contentType: "application/json",
    headers: { apikey: props.SUPABASE_KEY, Authorization: "Bearer " + props.SUPABASE_KEY },
    payload: JSON.stringify({ p_token: props.INBOX_TOKEN, p_event_code: props.EVENT_CODE, p_email: email, p_signed_at: signedAt, p_note: note }),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error("Portal answered " + res.getResponseCode() + ": " + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText()).status;
}

/** The trigger runs this every minute. */
function scoop() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var props = PropertiesService.getScriptProperties().getProperties();
    var done = label_(DONE), review = label_(REVIEW);
    var query = 'from:docusign.net subject:"Completed:" subject:"' + props.SUBJECT_MARK + '" -label:' + DONE.replace("/", "-") + " -label:" + REVIEW.replace("/", "-") + " newer_than:60d";
    var threads = GmailApp.search(query, 0, MAX_PER_RUN);
    for (var i = 0; i < threads.length; i++) {
      var sure = true;
      var messages = threads[i].getMessages();
      for (var j = 0; j < messages.length; j++) {
        var m = messages[j];
        var who = parseSubject(m.getSubject());
        if (!who || !fromDocuSign(m)) { sure = false; continue; }
        var status = record_(props, who.email, m.getDate().toISOString(), "inbox " + m.getId());
        if (status !== "recorded" && status !== "already_on_file") { sure = false; console.log(status + ": " + m.getId()); }
      }
      // A failed call throws before this, so the thread is retried next minute.
      threads[i].addLabel(sure ? done : review);
    }
  } finally {
    lock.releaseLock();
  }
}

/** Run once by hand: makes the labels and the every-minute trigger. */
function install() {
  label_(DONE); label_(REVIEW);
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === "scoop") ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("scoop").timeBased().everyMinutes(1).create();
}

/** Run by hand to check the parser without touching mail. */
function selfTest() {
  var cases = [
    ["Completed: DataHacks 2027: please sign your liability waiver (Sam Lee, sam@example.com)", "sam@example.com"],
    ["Completed: DataHacks 2027 waiver (Sam (x@example.org) Lee, sam@example.com)", null],
    ["Completed: DataHacks 2027 waiver (a@example.org, Sam, sam@example.com)", "sam@example.com"],
    ["DataHacks 2027 waiver (Sam Lee, sam@example.com)", null],
    ["Completed: DataHacks 2027: please sign your liability waiver", null],
    ["Completed: DataHacks 2027: sign your liability waiver (sam@example.com)", "sam@example.com"],
    ["Completed: DataHacks 2027: sign your liability waiver ([[Participant_Email]])", null],
  ];
  cases.forEach(function (c) {
    var got = parseSubject(c[0]); got = got ? got.email : null;
    if (got !== c[1]) throw new Error("FAIL " + c[0] + " -> " + got);
  });
  console.log("parser ok");
}
