import { useId, useState, type FormEvent } from "react";
import { LimitedTextarea, PhoneInput } from "@/staff-portal/formFields";
import { FIELDS, choices, editChanges, editFields, editForm, updateApplication, type EditField, type EditForm } from "./applicationEdit";
import { errorText } from "./errors";
import type { Application } from "./types";

/**
 * The drawer's edit form: the details an organizer may fix (applicationEdit.ts),
 * checked like the applicant forms check them. Only changed fields are saved,
 * and nobody is emailed.
 */
export default function ApplicationEditForm({ app, eventId, onDone }: {
  app: Application;
  eventId: string;
  /** Closed: saved is true when something was saved. */
  onDone: (saved: boolean) => void;
}) {
  const [form, setForm] = useState<EditForm>(() => editForm(app));
  const [problems, setProblems] = useState<Partial<Record<EditField, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idBase = useId();

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const result = editChanges(app, form);
    setProblems(result.problems);
    const bad = Object.keys(result.problems) as EditField[];
    if (bad.length > 0) {
      setError(null);
      document.getElementById(`${idBase}-${bad[0]}`)?.focus();
      return;
    }
    if (Object.keys(result.changes).length === 0) {
      onDone(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await updateApplication(eventId, app.id, result.changes);
      onDone(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="og-edit" onSubmit={save} noValidate aria-label="Edit application">
      <p className="og-hint">Saving doesn't email them. Their email, status and decision can't be changed here.</p>
      {editFields(app.applicant_type).map(field => (
        <EditInput
          key={field}
          id={`${idBase}-${field}`}
          field={field}
          value={form[field] ?? ""}
          saved={app[field] ?? null}
          problem={problems[field]}
          onChange={value => setForm(prev => ({ ...prev, [field]: value }))}
        />
      ))}
      {error && <p className="sp-error" role="alert">{error}</p>}
      <div className="og-modal-actions">
        <button type="button" className="sp-button" onClick={() => onDone(false)} disabled={busy}>Cancel</button>
        <button type="submit" className="sp-button primary" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
      </div>
    </form>
  );
}

function EditInput({ id, field, value, saved, problem, onChange }: {
  id: string;
  field: EditField;
  value: string;
  saved: string | null;
  problem: string | undefined;
  onChange: (value: string) => void;
}) {
  const spec = FIELDS[field];
  const messageId = `${id}-message`;
  const aria = { "aria-invalid": problem ? true : undefined, "aria-describedby": problem ? messageId : undefined };
  return (
    <div className="og-edit-field">
      <label htmlFor={id}>{spec.label}{!spec.required && <span className="og-optional"> (optional)</span>}</label>
      {spec.kind === "phone" ? (
        <PhoneInput id={id} value={value} onChange={onChange} {...aria} />
      ) : spec.kind === "text" ? (
        <LimitedTextarea id={id} rows={field === "bio" ? 4 : 2} maxLength={spec.max!} value={value} onChange={e => onChange(e.target.value)} />
      ) : spec.kind === "choice" ? (
        <select id={id} value={value} onChange={e => onChange(e.target.value)} {...aria}>
          <option value="" disabled={spec.required}>{spec.required ? "Select…" : "None"}</option>
          {choices(field, saved).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      ) : (
        <input id={id} type={spec.kind === "link" ? "url" : "text"} maxLength={spec.max} value={value} onChange={e => onChange(e.target.value)} {...aria} />
      )}
      {problem && <span className="og-edit-message" id={messageId}>{problem}</span>}
    </div>
  );
}
