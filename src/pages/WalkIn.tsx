import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ExternalLink, PenLine } from "lucide-react";
import { EndSky } from "@/staff-portal/EndSky";
import { PhoneInput } from "@/staff-portal/formFields";
import { powerFormLink, powerFormOpen } from "@/staff-portal/powerForm";
import QrSvg from "@/components/QrSvg";
import {
  EMPTY_FORM, MAX, checkWalkInLink, problemFor, submitWalkIn, tokenFrom, validate,
  type Problem, type WalkInField, type WalkInForm,
} from "./walkInData";
import "@/staff-portal/staff-portal.css";
import "@/staff-portal/end-theme.css";
import "./walk-in.css";

/**
 * The walk-in page (/walkin?k=<secret>): someone who turns up on the day without
 * having applied fills in a short form and is on the check-in roster at once,
 * with a code to show at the desk and the waiver to sign. No sign-in. The link
 * only works while an organizer has it switched on (Day of -> Walk-ins).
 *
 * Nothing is kept in the browser: the page may be a shared tablet at the desk.
 * Submitting the same email again shows the same code.
 */
type Stage =
  | { at: "checking" }
  | { at: "closed" }
  | { at: "error"; message: string }
  | { at: "form"; eventName: string }
  | { at: "done"; eventName: string; code: string; name: string; email: string }
  | { at: "desk"; eventName: string; reason: "already_registered" | "full" };

const FIELD_ID: Record<WalkInField, string> = {
  first_name: "wk-first", last_name: "wk-last", email: "wk-email", school: "wk-school", is_18_plus: "wk-adult",
  emergency_contact_name: "wk-ec-name", emergency_contact_phone: "wk-ec-phone", dietary_restrictions: "wk-diet",
};

export default function WalkIn() {
  const { search } = useLocation();
  const token = tokenFrom(search);
  const [stage, setStage] = useState<Stage>(token ? { at: "checking" } : { at: "closed" });

  useEffect(() => {
    const before = document.title;
    document.title = "Walk-in registration · DataHacks";
    return () => { document.title = before; };
  }, []);

  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    checkWalkInLink(token, abort.signal)
      .then(link => setStage(link.open ? { at: "form", eventName: link.eventName } : { at: "closed" }))
      .catch(e => { if (!abort.signal.aborted) setStage({ at: "error", message: (e as Error).message }); });
    return () => abort.abort();
  }, [token]);

  return (
    <div className="sp-root sp-end sp-gate sp-walkin">
      <EndSky />
      <main className="sp-gate-glass">
        <section className="sp-card">
          <img src="/datahacks-logo.png" alt="" />
          {stage.at === "checking" && <h1 aria-busy="true">Loading…</h1>}
          {stage.at === "closed" && (
            <>
              <h1>This link isn't active</h1>
              <p>Ask an organizer at the check-in desk.</p>
            </>
          )}
          {stage.at === "error" && (
            <>
              <h1>Couldn't load</h1>
              <p className="sp-error" role="alert">{stage.message}</p>
              <button className="sp-button primary" onClick={() => window.location.reload()}>Try again</button>
            </>
          )}
          {stage.at === "form" && token && (
            <Form
              token={token} eventName={stage.eventName}
              onDone={(code, form) => setStage({ at: "done", eventName: stage.eventName, code, name: `${form.first_name.trim()} ${form.last_name.trim()}`, email: form.email.trim().toLowerCase() })}
              onDesk={reason => setStage({ at: "desk", eventName: stage.eventName, reason })}
              onClosed={() => setStage({ at: "closed" })}
            />
          )}
          {stage.at === "desk" && (
            <>
              <h1>{stage.reason === "full" ? "Walk-in spots are full" : "You're already registered"}</h1>
              <p>Go to the check-in desk and an organizer will help you.</p>
              <button className="sp-link-button" onClick={() => setStage({ at: "form", eventName: stage.eventName })}>Back</button>
            </>
          )}
          {stage.at === "done" && <Done stage={stage} onAnother={() => setStage({ at: "form", eventName: stage.eventName })} />}
        </section>
      </main>
    </div>
  );
}

function Form({ token, eventName, onDone, onDesk, onClosed }: {
  token: string; eventName: string;
  onDone: (code: string, form: WalkInForm) => void;
  onDesk: (reason: "already_registered" | "full") => void;
  onClosed: () => void;
}) {
  const [form, setForm] = useState<WalkInForm>(EMPTY_FORM);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const root = useRef<HTMLFormElement>(null);

  const set = <K extends WalkInField>(field: K, value: WalkInForm[K]) => {
    setForm(f => ({ ...f, [field]: value }));
    if (problem?.field === field) setProblem(null);
  };
  const point = (p: Problem) => {
    setProblem(p);
    root.current?.querySelector<HTMLElement>(`#${FIELD_ID[p.field]}`)?.focus();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setError(null);
    const bad = validate(form);
    if (bad) return point(bad);
    setSending(true);
    try {
      const result = await submitWalkIn(token, form);
      if (result.status === "ok") onDone(result.code, form);
      else if (result.status === "closed") onClosed();
      else if (result.status === "busy") setError("Lots of people are registering right now. Wait a minute and try again.");
      else if (result.status === "invalid") {
        const p = problemFor(result.field);
        if (p) point(p); else setError("Something on the form isn't right. Check it and try again.");
      } else onDesk(result.status);
    } catch (err) {
      setError(`Couldn't send that. ${(err as Error).message}`);
    } finally {
      setSending(false);
    }
  };

  const mark = (field: WalkInField) => ({
    id: FIELD_ID[field],
    "aria-invalid": problem?.field === field || undefined,
    "aria-describedby": problem?.field === field ? "wk-problem" : undefined,
  });
  const cls = (field: WalkInField, base = "") => [base, problem?.field === field ? "sp-field-error" : ""].filter(Boolean).join(" ") || undefined;
  const message = (field: WalkInField) =>
    problem?.field === field ? <span className="sp-field-message" id="wk-problem" role="alert">{problem.message}</span> : null;

  return (
    <>
      <h1>Walk-in registration</h1>
      <p>{eventName}</p>
      <form ref={root} className="sp-form" onSubmit={submit} noValidate>
        <div className="sp-form-fields">
          <label className={cls("first_name")}>First name (as on your ID)
            <input autoComplete="given-name" maxLength={MAX.name} value={form.first_name} onChange={e => set("first_name", e.target.value)} {...mark("first_name")} />
            {message("first_name")}
          </label>
          <label className={cls("last_name")}>Last name (as on your ID)
            <input autoComplete="family-name" maxLength={MAX.name} value={form.last_name} onChange={e => set("last_name", e.target.value)} {...mark("last_name")} />
            {message("last_name")}
          </label>
          <label className={cls("email")}>Email
            <input type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} maxLength={MAX.email}
              value={form.email} onChange={e => set("email", e.target.value)} {...mark("email")} />
            {message("email")}
          </label>
          <label className={cls("school")}>School
            <input autoComplete="organization" maxLength={MAX.school} value={form.school} onChange={e => set("school", e.target.value)} {...mark("school")} />
            {message("school")}
          </label>
          <label className={cls("emergency_contact_name")}>Emergency contact's name
            <input maxLength={MAX.contact} value={form.emergency_contact_name} onChange={e => set("emergency_contact_name", e.target.value)} {...mark("emergency_contact_name")} />
            {message("emergency_contact_name")}
          </label>
          <label htmlFor={FIELD_ID.emergency_contact_phone} className={cls("emergency_contact_phone")}>Emergency contact's phone number
            <PhoneInput value={form.emergency_contact_phone} onChange={v => set("emergency_contact_phone", v)} {...mark("emergency_contact_phone")} />
            {message("emergency_contact_phone")}
          </label>
          <label className={cls("dietary_restrictions")}>Food allergies or dietary restrictions <span>(optional)</span>
            <input maxLength={MAX.dietary} placeholder="Leave blank if none" value={form.dietary_restrictions} onChange={e => set("dietary_restrictions", e.target.value)} {...mark("dietary_restrictions")} />
            {message("dietary_restrictions")}
          </label>
          <label className={cls("is_18_plus", "sp-check")}>
            <input type="checkbox" checked={form.is_18_plus} onChange={e => set("is_18_plus", e.target.checked)} {...mark("is_18_plus")} />
            I am 18 or older
          </label>
          {message("is_18_plus")}
        </div>
        {error && <p className="sp-error" role="alert">{error}</p>}
        <button type="submit" className="sp-button primary" disabled={sending}>{sending ? "Registering…" : "Register"}</button>
      </form>
    </>
  );
}

function Done({ stage, onAnother }: { stage: Extract<Stage, { at: "done" }>; onAnother: () => void }) {
  // The same PowerForm as the portal's waiver page, with their name and email filled in.
  // Signatures are matched to them by that email (record_waiver_from_inbox).
  const waiver = powerFormOpen() ? powerFormLink({ name: stage.name, email: stage.email, id: "" }) : null;
  return (
    <>
      <h1>You're registered</h1>
      <p>Show this screen at the check-in desk, with your ID.</p>
      <p className="sp-walkin-code" data-testid="walkin-code">{stage.code}</p>
      <div className="sp-walkin-qr"><QrSvg value={stage.code} size={200} label={`Check-in code ${stage.code}`} /></div>
      <p>{stage.name} · {stage.email}</p>
      <div className="sp-walkin-actions">
        {waiver
          ? (
            <a className="sp-button primary" href={waiver} target="_blank" rel="noopener noreferrer">
              <PenLine size={16} aria-hidden /> Sign the waiver <ExternalLink size={14} aria-hidden />
            </a>
          )
          : <p>Sign the liability waiver at the check-in desk.</p>}
      </div>
      {waiver && <p>The waiver opens on UC San Diego's DocuSign. Keep the email as it is so your signature is matched to you.</p>}
      <button className="sp-link-button" onClick={onAnother}>Register another person</button>
    </>
  );
}
