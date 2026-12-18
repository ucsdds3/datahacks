import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Search, X } from "lucide-react";
import { errorText } from "./errors";
import {
  HARDWARE_KINDS, KIND_LABEL, canTake, checkOut, fetchOverview, giveBack, lookUp, matchesLoan, outcomeText,
  type HardwareKind, type Person,
} from "./hardware";
import QrCamera from "./QrCamera";

const time = (iso: string) => new Date(iso).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });

/**
 * The hardware desk: pick what's being handed out, scan (or type) a hacker's
 * check-in code, enter the number on the item, and it's on their name; scan
 * them again to take it back. Below, every loan, to see what's still out.
 */
export default function HardwarePage({ eventId }: { eventId: string }) {
  const client = useQueryClient();
  const [kind, setKind] = useState<HardwareKind>("uno_q");
  const [camera, setCamera] = useState(false);
  const [code, setCode] = useState("");
  const [item, setItem] = useState("");
  const [person, setPerson] = useState<Person | null>(null);
  const [search, setSearch] = useState("");
  const [outOnly, setOutOnly] = useState(true);
  const itemInput = useRef<HTMLInputElement>(null);

  const overview = useQuery({ queryKey: ["organizer-hardware", eventId], queryFn: () => fetchOverview(eventId), refetchInterval: 30_000 });
  const reload = () => void client.invalidateQueries({ queryKey: ["organizer-hardware", eventId] });

  const find = useMutation({
    mutationFn: (value: string) => lookUp(eventId, value),
    onSuccess: found => { setPerson(found); setItem(""); },
  });
  const lend = useMutation({
    mutationFn: () => checkOut(eventId, person!.attendee!.code, kind, item),
    onSuccess: result => { setPerson(result); if (result.status === "checked_out") setItem(""); reload(); },
  });
  const takeBack = useMutation({
    mutationFn: (loanId: string) => giveBack(eventId, loanId),
    onSuccess: async () => {
      reload();
      if (person?.attendee) setPerson(await lookUp(eventId, person.attendee.code));
    },
  });

  const takes = !!person && canTake(person, kind);
  useEffect(() => { if (takes) itemInput.current?.focus(); }, [takes, person?.attendee?.id, kind]);

  const scanned = (value: string) => { setCode(value); find.mutate(value); };
  const submitCode = (e: FormEvent) => { e.preventDefault(); if (code.trim()) find.mutate(code.trim()); };
  const submitItem = (e: FormEvent) => { e.preventDefault(); if (takes && item.trim() && !lend.isPending) lend.mutate(); };

  const counts = person?.counts ?? overview.data?.counts;
  const said = person && outcomeText(person, kind);
  const failed = find.isError ? find.error : lend.isError ? lend.error : takeBack.isError ? takeBack.error : null;
  const loans = (overview.data?.loans ?? []).filter(l => (!outOnly || !l.returned_at) && matchesLoan(l, search));

  return (
    <div className="og-hw">
      {counts && (
        <p className="og-travel-counter" role="group" aria-label="Hardware out">
          <span className="og-travel-counter-title">Out</span>
          {HARDWARE_KINDS.map(k => (
            <span key={k} className="og-travel-tier">{KIND_LABEL[k]}: <strong>{counts[k].out} of {counts[k].total}</strong></span>
          ))}
        </p>
      )}

      <section className="og-hw-desk" aria-label="Desk">
        <div className="og-hw-row" role="group" aria-label="Handing out">
          {HARDWARE_KINDS.map(k => (
            <button key={k} type="button" className={`sp-button${kind === k ? " primary" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>

        <form className="og-hw-row" onSubmit={submitCode}>
          <button type="button" className="sp-button" aria-pressed={camera} onClick={() => setCamera(on => !on)}>
            {camera ? <X size={15} aria-hidden /> : <Camera size={15} aria-hidden />} {camera ? "Close camera" : "Scan"}
          </button>
          <input className="og-hw-input" aria-label="Check-in code" placeholder="Check-in code" value={code} autoCapitalize="characters" autoComplete="off"
            onChange={e => setCode(e.target.value)} />
          <button type="submit" className="sp-button" disabled={!code.trim() || find.isPending}>{find.isPending ? "Looking…" : "Look up"}</button>
        </form>
        {camera && <QrCamera onCode={scanned} />}

        {failed && <p className="sp-error" role="alert">{errorText(failed)}</p>}
        {said && <p className={said.tone === "good" ? "og-hw-good" : "sp-error"} role="status">{said.text}</p>}

        {person?.attendee && (
          <div className="og-hw-person">
            <h3>{person.attendee.name} <small>{person.attendee.code}</small></h3>
            {!person.attendee.checked_in && <p className="sp-error">Not checked in.</p>}
            <dl>
              <dt>Uno Q</dt>
              <dd>
                {person.uno_q
                  ? <>{person.uno_q.item_number} <button type="button" className="sp-button" disabled={takeBack.isPending} onClick={() => takeBack.mutate(person.uno_q!.loan_id)}>Returned</button></>
                  : "None"}
              </dd>
              <dt>Team</dt>
              <dd>{person.team?.members.map(m => m.name).join(", ")}</dd>
              <dt>Sensor kit</dt>
              <dd>
                {person.team?.sensor_kit
                  ? <>{person.team.sensor_kit.item_number} ({person.team.sensor_kit.holder}) <button type="button" className="sp-button" disabled={takeBack.isPending} onClick={() => takeBack.mutate(person.team!.sensor_kit!.loan_id)}>Returned</button></>
                  : "None"}
              </dd>
            </dl>
            {takes && (
              <form className="og-hw-row" onSubmit={submitItem}>
                <input ref={itemInput} className="og-hw-input" aria-label={`${KIND_LABEL[kind]} number`} placeholder={`${KIND_LABEL[kind]} number`}
                  value={item} maxLength={40} autoComplete="off" onChange={e => setItem(e.target.value)} />
                <button type="submit" className="sp-button primary" disabled={!item.trim() || lend.isPending}>
                  {lend.isPending ? "Saving…" : `Check out ${KIND_LABEL[kind]}`}
                </button>
              </form>
            )}
          </div>
        )}
      </section>

      <section aria-label="Loans">
        <div className="og-toolbar og-hw-toolbar">
          <label className="og-search"><Search size={15} aria-hidden />
            <input aria-label="Search loans" placeholder="Search item, name, team…" value={search} onChange={e => setSearch(e.target.value)} />
          </label>
          <button type="button" className={`sp-button${outOnly ? " primary" : ""}`} aria-pressed={outOnly} onClick={() => setOutOnly(v => !v)}>Still out</button>
        </div>
        {overview.isError ? <p className="sp-error" role="alert">{errorText(overview.error)}</p>
          : overview.isPending ? <p>Loading…</p>
          : loans.length === 0 ? <p>No loans.</p>
          : (
            <div className="sp-table-wrap">
              <table className="sp-table og-hw-table">
                <thead><tr><th>Item</th><th>Number</th><th>Name</th><th>Team</th><th>Phone</th><th>Out</th><th>Returned</th></tr></thead>
                <tbody>
                  {loans.map(l => (
                    <tr key={l.loan_id}>
                      <td>{KIND_LABEL[l.kind]}</td>
                      <td>{l.item_number}</td>
                      <td>{l.name}<br /><small>{l.email}</small></td>
                      <td>{l.team?.join(", ")}</td>
                      <td>{l.phone}</td>
                      <td>{time(l.checked_out_at)}</td>
                      <td>
                        {l.returned_at ? time(l.returned_at)
                          : <button type="button" className="sp-button" disabled={takeBack.isPending} onClick={() => takeBack.mutate(l.loan_id)}>Returned</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>
    </div>
  );
}
