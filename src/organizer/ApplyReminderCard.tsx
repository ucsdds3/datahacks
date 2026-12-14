import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
// The wording itself, from the file the edge function sends from, so this shows exactly what goes out.
import { APPLICATIONS_CLOSE, REMINDER_SUBJECT, reminderEmail } from "../../supabase/functions/_shared/applyReminder";
import { useEmailQuota, useRefreshQuota } from "./data";
import { errorText } from "./errors";
import QuotaNote from "./QuotaNote";
import { ReminderSendError, countApplyReminders, sendApplyReminders, sendTestReminder, type ReminderSendResult } from "./applyReminders";

const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? "person" : "people"}`;

const RESUME = "Press it again once it frees up: it carries on with the people who haven't had it, and nobody gets it twice.";

function summary(result: ReminderSendResult): string {
  const parts = [`Sent the reminder to ${people(result.sent)}.`];
  if (result.failed.length) parts.push(`${result.failed.length} failed: ${[...new Set(result.failed.map(f => f.error))].slice(0, 3).join("; ")}`);
  if (result.stopped === "daily_limit") {
    parts.push(`Gmail's daily limit is reached${result.stillDue ? `, so ${people(result.stillDue)} still ${result.stillDue === 1 ? "hasn't" : "haven't"} had it` : ""}. ${RESUME}`);
  } else if (result.stillDue) {
    parts.push(`${people(result.stillDue)} still ${result.stillDue === 1 ? "hasn't" : "haven't"} had it. Press it again to carry on; nobody gets it twice.`);
  }
  return parts.join(" ");
}

/**
 * On the Email page: people who made an account but never submitted an
 * application, and a button (with a confirm step) to send them one reminder to
 * finish applying. The console only ever gets counts: the server picks the
 * recipients and sends the fixed wording shown here. Shows nothing while
 * there's nobody to remind and nobody has been (or they can't be counted).
 */
export default function ApplyReminderCard({ eventId }: { eventId: string }) {
  const client = useQueryClient();
  const refreshQuota = useRefreshQuota();
  const quota = useEmailQuota(eventId);
  const counts = useQuery({ queryKey: ["apply-reminder", eventId], queryFn: () => countApplyReminders(eventId), staleTime: 30_000, retry: false });
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState<{ sent: number; of: number } | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [testTo, setTestTo] = useState("");
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);

  if (!counts.data) return null;
  const { due, reminded, open } = counts.data;
  if (due === 0 && reminded === 0 && !outcome) return null;

  const closed = !open || Date.now() > APPLICATIONS_CLOSE.getTime();
  const remaining = quota.data?.remaining;
  const sample = reminderEmail("Alex");

  const send = async () => {
    setSending(true);
    setOutcome(null);
    setProgress({ sent: 0, of: due });
    try {
      const result = await sendApplyReminders(eventId, sent => setProgress({ sent, of: due }));
      setOutcome({ ok: result.failed.length === 0 && result.stopped === null && !result.stillDue, text: summary(result) });
    } catch (e) {
      const partial = e instanceof ReminderSendError && e.partial.sent > 0 ? ` ${summary(e.partial)}` : "";
      setOutcome({ ok: false, text: `${errorText(e)}${partial}` });
    } finally {
      setSending(false);
      setConfirming(false);
      setProgress(null);
      void client.invalidateQueries({ queryKey: ["apply-reminder", eventId] });
      refreshQuota();
    }
  };

  const sendTest = async (event: React.FormEvent) => {
    event.preventDefault();
    const to = testTo.trim();
    if (!to || testing) return;
    setTesting(true);
    setTested(null);
    try {
      await sendTestReminder(eventId, to);
      setTested({ ok: true, text: `Sent a test copy to ${to}.` });
    } catch (e) {
      setTested({ ok: false, text: errorText(e) });
    } finally {
      setTesting(false);
      refreshQuota();
    }
  };

  return (
    <section className="sp-card" aria-labelledby="og-reminder-heading">
      <div className="sp-card-header"><h2 id="og-reminder-heading">Reminder to finish applying</h2></div>
      <p>
        <strong>{people(due)}</strong> made an account for this event but {due === 1 ? "hasn't" : "haven't"} applied, and {due === 1 ? "hasn't" : "haven't"} had
        this reminder. <strong>{people(reminded)}</strong> {reminded === 1 ? "has" : "have"} already been sent it.
      </p>
      <p className="og-hint">
        Each person gets it once, ever. It skips anyone with an application of any kind (hackers, mentors, judges, withdrawn), organizers and
        unconfirmed addresses. You only see counts here: these people have no application, so the server picks who it goes to.
      </p>

      <div className="og-preview" aria-label="The reminder email">
        <strong>{REMINDER_SUBJECT}</strong>
        <pre>{sample.text}</pre>
      </div>
      <p className="og-hint">
        The exact email, as someone called Alex gets it; without a name on their profile it starts "Hi there,". To change the wording, edit
        REMINDER_BODY in supabase/functions/_shared/applyReminder.ts.
      </p>

      <form className="og-send-row" onSubmit={sendTest}>
        <label htmlFor="og-reminder-test">Send a test copy to an organizer</label>
        <input id="og-reminder-test" className="sp-input" type="email" placeholder="organizer@ucsd.edu" value={testTo}
          onChange={e => setTestTo(e.target.value)} disabled={testing} />
        <button className="sp-button" type="submit" disabled={testing || !testTo.trim()}>{testing ? "Sending…" : "Send test"}</button>
      </form>
      <p className="og-hint">Only goes to someone who is an organizer of this event and has signed in. It's marked [Test] and doesn't count as anyone's reminder.</p>
      {tested && <p className={tested.ok ? "og-success" : "sp-error"} role="status">{tested.text}</p>}

      {due > 0 && <QuotaNote quota={quota.data ?? null} need={due} />}
      {due > 0 && !closed && typeof remaining === "number" && due > remaining && (
        <p className="sp-error">
          {remaining === 0
            ? "Gmail's daily limit is reached, so nothing can go out right now."
            : `Only ${remaining.toLocaleString()} more email${remaining === 1 ? "" : "s"} can go out today, so this stops partway.`} {RESUME}
        </p>
      )}
      {closed && due > 0 && <p className="sp-error">Applications have closed, so this reminder can't be sent any more.</p>}
      {closed && due === 0 && !outcome && <p className="og-hint">Applications are closed, so nobody is due a reminder.</p>}
      {outcome && <p className={outcome.ok ? "og-success" : "sp-error"} role="status">{outcome.text}</p>}

      {due > 0 && !closed && (
        <div className="og-send-row">
          {confirming ? (
            <>
              <span>
                {sending && progress
                  ? `Sending… ${progress.sent.toLocaleString()} of ${progress.of.toLocaleString()} sent`
                  : `Send this reminder to ${people(due)} from DataHacks Team (info@ds3.club)? It can't be unsent.`}
              </span>
              <button className="sp-button" onClick={() => setConfirming(false)} disabled={sending}>Cancel</button>
              <button className="sp-button primary" onClick={send} disabled={sending}>
                <Send size={15} aria-hidden /> {sending ? "Sending…" : `Yes, send to ${people(due)}`}
              </button>
            </>
          ) : (
            <button className="sp-button primary" onClick={() => { setOutcome(null); setConfirming(true); }}>
              <Send size={15} aria-hidden /> Send the reminder…
            </button>
          )}
        </div>
      )}
    </section>
  );
}
