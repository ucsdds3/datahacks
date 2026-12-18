import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/context/AuthContext";
import { errorKind, friendlyError } from "@/lib/friendlyError";
import { supabase } from "@/lib/supabaseClient";
import { currentEventId } from "@/portal/event";
import { useStaffPortal } from "./StaffPortalContext";

/**
 * An accepted hacker's team (migration *_hardware_checkout.sql): they add
 * teammates by the email each applied with, and anyone on the team can take
 * anyone off it. The hardware desk lends one sensor kit per team, to whoever
 * shows their check-in code. At most MAX_TEAM people; alone is a team of one.
 */

export const MAX_TEAM = 4;

export type TeamMember = { attendee_id: string; name: string; me: boolean };
export type MyTeam = {
  on_roster: boolean;
  members: TeamMember[];
  sensor_kit: { item_number: string; holder_id: string; holder: string } | null;
};

const PREVIEW_ME: TeamMember = { attendee_id: "me", name: "Jane Doe", me: true };

async function call(fn: "my_team" | "add_teammate" | "remove_teammate", args: Record<string, string> = {}): Promise<MyTeam> {
  const { data, error } = await supabase.rpc(fn, { p_event_id: await currentEventId(), ...args });
  if (error) throw error;
  const team = data as Partial<MyTeam>;
  return { on_roster: team.on_roster !== false, members: team.members ?? [], sensor_kit: team.sensor_kit ?? null };
}

export default function Team() {
  const { preview } = useStaffPortal();
  const { session } = useAuth();
  const userId = session?.user.id;
  const client = useQueryClient();
  const key = ["my-team", userId];
  const [email, setEmail] = useState("");
  const [previewTeam, setPreviewTeam] = useState<MyTeam>({ on_roster: true, members: [PREVIEW_ME], sensor_kit: null });

  const query = useQuery({ queryKey: key, queryFn: () => call("my_team"), enabled: !preview && !!userId });
  const done = (team: MyTeam) => { if (preview) setPreviewTeam(team); else client.setQueryData(key, team); };
  const add = useMutation({
    mutationFn: (address: string): Promise<MyTeam> => preview
      ? Promise.resolve({ ...previewTeam, members: [...previewTeam.members, { attendee_id: address, name: address.split("@")[0], me: false }] })
      : call("add_teammate", { p_email: address }),
    onSuccess: team => { setEmail(""); done(team); },
  });
  const remove = useMutation({
    mutationFn: (id: string): Promise<MyTeam> => preview
      ? Promise.resolve({ ...previewTeam, members: previewTeam.members.filter(m => m.attendee_id !== id || m.me) })
      : call("remove_teammate", { p_attendee_id: id }),
    onSuccess: done,
  });

  const team = preview ? previewTeam : query.data;
  const failed = add.isError ? add.error : remove.isError ? remove.error : null;
  const busy = add.isPending || remove.isPending;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!address || busy) return;
    remove.reset();
    add.mutate(address);
  };

  return (
    <div className="sp-page">
      <header className="sp-page-header">
        <h1>Team</h1>
        <p>Add your teammates here. Teams are up to {MAX_TEAM} people, and you can hack solo.</p>
      </header>
      {!preview && query.isPending ? <p>Loading your team…</p>
        : !preview && query.isError ? <p className="sp-error" role="alert">Couldn't load your team. {friendlyError(query.error)}</p>
        : !team || !team.on_roster ? <p>Your team page opens once you're on the check-in list.</p>
        : (
          <>
            <section className="sp-card sp-team" aria-labelledby="sp-team-heading">
              <h2 id="sp-team-heading">Your team</h2>
              <ul className="sp-team-list">
                {team.members.map(m => (
                  <li key={m.attendee_id}>
                    <span>{m.name}{m.me && " (you)"}</span>
                    {team.members.length > 1 && (
                      <button type="button" className="sp-button" disabled={busy} onClick={() => { add.reset(); remove.mutate(m.attendee_id); }}>
                        {m.me ? "Leave team" : "Remove"}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {team.members.length < MAX_TEAM && (
                <form className="sp-team-add" onSubmit={submit}>
                  <label htmlFor="sp-team-email">Teammate's email (the one they applied with)</label>
                  <div className="sp-team-add-row">
                    <input id="sp-team-email" type="email" autoComplete="off" value={email} maxLength={254}
                      onChange={e => setEmail(e.target.value)} placeholder="teammate@example.edu" />
                    <button type="submit" className="sp-button primary" disabled={busy || !email.trim()}>{add.isPending ? "Adding…" : "Add"}</button>
                  </div>
                </form>
              )}
              {failed && (
                <p className="sp-error" role="alert">{errorKind(failed) === "other" ? failed.message : friendlyError(failed)}</p>
              )}
            </section>
            <section className="sp-card sp-team" aria-labelledby="sp-team-hardware">
              <h2 id="sp-team-hardware">Hardware</h2>
              <p>Sensor kits are one per team. Show your check-in code at the hardware desk to pick one up.</p>
              <p role="status">
                {team.sensor_kit
                  ? <>Your team has sensor kit <b>{team.sensor_kit.item_number}</b>, signed out by {team.sensor_kit.holder}.</>
                  : "Your team doesn't have a sensor kit out."}
              </p>
            </section>
          </>
        )}
    </div>
  );
}
