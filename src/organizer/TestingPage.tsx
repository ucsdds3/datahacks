import { Fragment, useState } from "react";
import { Send } from "lucide-react";
import EmailPreview from "./EmailPreview";
import InfoTip from "./InfoTip";
import QuotaNote from "./QuotaNote";
import { useEmailQuota, useRefreshQuota } from "./data";
import { errorText } from "./errors";
import { TEST_CLASSES, canSendTest, previewTestEmail, sendTestEmail, type TestClass, type TestClassId } from "./testEmails";

type State = { status: "sending" } | { status: "sent"; to: string } | { status: "failed"; error: string };

/** The console's Testing page: one row per class of email, each with a button that sends a test copy to an organizer. */
export default function TestingPage({ eventId, myEmail }: { eventId: string; myEmail: string }) {
  const [to, setTo] = useState(myEmail);
  const [states, setStates] = useState<Partial<Record<TestClassId, State>>>({});
  const [open, setOpen] = useState<TestClassId | null>(null);
  const [sendingAll, setSendingAll] = useState(false);
  const quota = useEmailQuota(eventId);
  const refreshQuota = useRefreshQuota();

  const address = to.trim();
  const busy = sendingAll || Object.values(states).some(s => s?.status === "sending");
  const set = (id: TestClassId, state: State) => setStates(prev => ({ ...prev, [id]: state }));

  const sendOne = async (test: TestClass): Promise<boolean> => {
    set(test.id, { status: "sending" });
    try {
      await sendTestEmail(eventId, address, test);
      set(test.id, { status: "sent", to: address });
      return true;
    } catch (e) {
      set(test.id, { status: "failed", error: errorText(e) });
      return false;
    }
  };

  const send = async (test: TestClass) => {
    await sendOne(test);
    refreshQuota();
  };

  const sendAll = async () => {
    setSendingAll(true);
    setStates({});
    try {
      // One at a time, in the order listed; stops at the first refusal (it would refuse the rest too).
      for (const test of TEST_CLASSES) {
        if (!canSendTest(test, eventId)) continue;
        if (!(await sendOne(test))) break;
      }
    } finally {
      setSendingAll(false);
      refreshQuota();
    }
  };

  const shown = open ? TEST_CLASSES.find(t => t.id === open) : undefined;
  const preview = shown ? previewTestEmail(shown, eventId) : null;

  return (
    <div className="og-email og-testing">
      <section className="sp-card" aria-labelledby="og-testing-heading">
        <div className="sp-card-header">
          <h2 id="og-testing-heading">
            Test copies
            <InfoTip label="About test copies">
              Each one is a single email marked [Test], filled in for a made-up person (Alex Example). No applicant is emailed or changed.
              Test copies count towards Gmail's daily limit.
            </InfoTip>
          </h2>
        </div>
        <div className="og-filters og-testing-to">
          <label htmlFor="og-testing-to">Send to</label>
          <input id="og-testing-to" className="sp-input" type="email" value={to} onChange={e => setTo(e.target.value)} disabled={busy} autoComplete="off" spellCheck={false} />
          <InfoTip label="Who can receive test copies">Only an organizer of this event who has signed in can receive test copies.</InfoTip>
          <button className="sp-button primary" onClick={sendAll} disabled={busy || !address}>
            <Send size={15} aria-hidden /> {sendingAll ? "Sending…" : "Send all"}
          </button>
        </div>
        <QuotaNote quota={quota.data ?? null} />

        <table className="og-testing-table">
          <tbody>
            {TEST_CLASSES.map((test, i) => {
              const state = states[test.id];
              const ready = canSendTest(test, eventId);
              return (
                <Fragment key={test.id}>
                  <tr>
                    <td className="og-testing-n">{i + 1}</td>
                    <th scope="row">
                      {test.label}
                      {test.id === "blast" && !ready && <InfoTip label="No email written yet">Write a subject and message on the Email page first.</InfoTip>}
                    </th>
                    <td className="og-testing-state" role="status">
                      {state?.status === "sending" && "Sending…"}
                      {state?.status === "sent" && <span className="og-success">Sent to {state.to}</span>}
                      {state?.status === "failed" && <span className="sp-error">{state.error}</span>}
                    </td>
                    <td className="og-testing-actions">
                      <button className="sp-button" onClick={() => setOpen(open === test.id ? null : test.id)} disabled={!ready} aria-expanded={open === test.id}
                        aria-label={`Preview: ${test.label}`}>
                        {open === test.id ? "Hide" : "Preview"}
                      </button>
                      <button className="sp-button" onClick={() => send(test)} disabled={busy || !address || !ready} aria-label={`Send test: ${test.label}`}>
                        Send
                      </button>
                    </td>
                  </tr>
                  {open === test.id && (
                    <tr className="og-testing-preview">
                      <td colSpan={4}>
                        {preview
                          ? <><strong>{preview.subject}</strong><EmailPreview html={preview.html} title={`Preview: ${test.label}`} /></>
                          : <span className="sp-error">This email uses {"{{code}}"} or {"{{qr}}"}, and this sample person has no check-in code.</span>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
