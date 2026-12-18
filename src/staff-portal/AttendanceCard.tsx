import { useEffect, useRef, useState } from "react";
// The database explains a refusal in words ("Only accepted hackers…"); a network or sign-in failure gets plain English.
import { errorKind, friendlyError } from "@/lib/friendlyError";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/context/AuthContext";
import { supabase } from "@/lib/supabaseClient";
import { currentEventId } from "@/portal/event";
import { GENERAL_CONTACT_EMAIL, RSVP_DEADLINE_DAY, SCHEDULE, TIMELINE, type PortalRole } from "./config";

/**
 * On an accepted applicant's dashboard: are you coming? So organizers know the
 * headcount. Saved on their application (applications.attendance).
 *
 * Hackers ("Are you coming to DataHacks?", through set_attendance): after "I'll
 * be there" they can still say they can't make it (it asks first). Until
 * TIMELINE.rsvpDeadline they can change the answer either way; after it, "can't
 * make it" is final here and changing it back means emailing us. A first answer
 * is still taken after the deadline.
 *
 * Mentors and judges ("Are you still coming to judge?", through
 * set_staff_attendance): the same card with no deadline, so they can change
 * their answer either way at any time. A mentor-and-judge answers once for both
 * days; one who can make only one of them emails us.
 *
 * Nothing is emailed and nothing else about their spot changes.
 */

export type Attendance = "confirmed" | "declined";

const [SATURDAY, SUNDAY] = SCHEDULE;

/** What the card says to mentors and judges (hackers' words are in the component). */
const STAFF_COPY: Record<Exclude<PortalRole, "hacker">, { question: string; when: string; yes: string; coming: string }> = {
  mentor: {
    question: "Are you still coming to mentor?",
    when: `Mentoring is on ${SATURDAY.date}.`,
    yes: "I'll be there",
    coming: "You told us you'll be there.",
  },
  judge: {
    question: "Are you still coming to judge?",
    when: `Judging is on ${SUNDAY.date}.`,
    yes: "I'll be there",
    coming: "You told us you'll be there.",
  },
  hybrid: {
    question: "Are you still coming to mentor and judge?",
    when: `Mentoring is on ${SATURDAY.date}, and judging is on ${SUNDAY.date}.`,
    yes: "I'll be there both days",
    coming: "You told us you'll be there both days.",
  },
};

async function fetchAttendance(userId: string, role: PortalRole): Promise<Attendance | null> {
  const eventId = await currentEventId();
  // The portal's role is the application's type ("hybrid" included).
  const { data, error } = await supabase
    .from("applications")
    .select("attendance")
    .eq("user_id", userId)
    .eq("event_id", eventId)
    .eq("applicant_type", role)
    .maybeSingle();
  if (error) throw error;
  const answer = (data as { attendance: string | null } | null)?.attendance;
  return answer === "confirmed" || answer === "declined" ? answer : null;
}

async function saveAttendance(answer: Attendance, role: PortalRole): Promise<Attendance> {
  const eventId = await currentEventId();
  const { data, error } = await supabase.rpc(role === "hacker" ? "set_attendance" : "set_staff_attendance", { p_event_id: eventId, p_attendance: answer });
  if (error) throw error;
  return (data as { attendance: Attendance }).attendance;
}

export default function AttendanceCard({ role = "hacker", preview = false }: { role?: PortalRole; preview?: boolean }) {
  const { session } = useAuth();
  const userId = session?.user.id;
  const client = useQueryClient();
  const [previewAnswer, setPreviewAnswer] = useState<Attendance | null>(null);
  // "I can't make it" asks first, since they can't take it back here.
  const [askingToDecline, setAskingToDecline] = useState(false);
  const question = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (askingToDecline) question.current?.focus(); }, [askingToDecline]);

  const query = useQuery({
    queryKey: ["attendance", userId],
    queryFn: () => fetchAttendance(userId!, role),
    enabled: !preview && !!userId,
  });
  const mutation = useMutation({
    mutationFn: (answer: Attendance) => (preview ? Promise.resolve(answer) : saveAttendance(answer, role)),
    onSuccess: answer => {
      setAskingToDecline(false);
      if (preview) setPreviewAnswer(answer);
      else client.setQueryData(["attendance", userId], answer);
    },
    // Refused because it changed in another tab, say: show what's on file now.
    onError: () => { if (!preview) void client.invalidateQueries({ queryKey: ["attendance", userId] }); },
  });

  // Not loaded (or the database doesn't have the column yet): show nothing rather than buttons that can't save.
  if (!preview && !query.isSuccess) return null;
  const answer = preview ? previewAnswer : query.data;
  const saving = mutation.isPending;
  const error = mutation.isError && (
    <p className="sp-error" role="alert">Couldn't save that. {errorKind(mutation.error) === "other" ? mutation.error.message : friendlyError(mutation.error)}</p>
  );

  // Mentors and judges have no deadline: they can always change their answer here.
  const staff = role === "hacker" ? null : STAFF_COPY[role];
  const canChange = !!staff || Date.now() <= TIMELINE.rsvpDeadline.getTime();

  if (answer === "declined") {
    return (
      <section className="sp-card sp-attendance" data-attendance="declined" aria-labelledby="sp-attendance-heading">
        <h2 id="sp-attendance-heading">Thanks for letting us know</h2>
        <p role="status">{staff ? "You told us you can't make it." : "You told us you can't make it to DataHacks."}</p>
        {canChange ? (
          <>
            {!staff && <p>You can change your answer until {RSVP_DEADLINE_DAY}.</p>}
            <div className="sp-attendance-actions">
              <button type="button" className="sp-button" disabled={saving} onClick={() => mutation.mutate("confirmed")}>
                {saving ? "Saving…" : "I'll be there after all"}
              </button>
            </div>
          </>
        ) : (
          <p>Changed your mind? Email <a href={`mailto:${GENERAL_CONTACT_EMAIL}`}>{GENERAL_CONTACT_EMAIL}</a>.</p>
        )}
        {error}
      </section>
    );
  }

  return (
    <section className="sp-card sp-attendance" data-attendance={askingToDecline ? "asking" : answer ?? "none"} aria-labelledby="sp-attendance-heading">
      <h2 id="sp-attendance-heading">
        {askingToDecline ? "Can't make it?" : answer === "confirmed" ? "See you at DataHacks!" : staff?.question ?? "Are you coming to DataHacks?"}
      </h2>
      {askingToDecline ? (
        <>
          <p ref={question} tabIndex={-1}>
            {staff
              ? "Are you sure? You can change your answer here later."
              : canChange
                ? `Are you sure? You can change your answer until ${RSVP_DEADLINE_DAY}. After that, email ${GENERAL_CONTACT_EMAIL}.`
                : "Are you sure? Once you tell us you can't make it, you can't change it here."}
          </p>
          <div className="sp-attendance-actions">
            <button type="button" className="sp-button" disabled={saving} onClick={() => mutation.mutate("declined")}>
              {saving ? "Saving…" : "Yes, I can't make it"}
            </button>
            <button type="button" className="sp-button" disabled={saving} onClick={() => setAskingToDecline(false)}>Go back</button>
          </div>
        </>
      ) : answer === "confirmed" ? (
        <>
          <p role="status">{staff?.coming ?? "You told us you'll be there."}</p>
          <div className="sp-attendance-actions">
            <button type="button" className="sp-button" onClick={() => { mutation.reset(); setAskingToDecline(true); }}>I can't make it</button>
          </div>
        </>
      ) : (
        <>
          {staff ? <p>{staff.when}</p> : <p>Please let us know by {RSVP_DEADLINE_DAY}.</p>}
          {role === "hybrid" && <p>Can only make one of the days? Email <a href={`mailto:${GENERAL_CONTACT_EMAIL}`}>{GENERAL_CONTACT_EMAIL}</a>.</p>}
          <div className="sp-attendance-actions">
            <button type="button" className="sp-button primary" disabled={saving} onClick={() => mutation.mutate("confirmed")}>
              {saving ? "Saving…" : staff?.yes ?? "I'll be there"}
            </button>
            <button type="button" className="sp-button" disabled={saving} onClick={() => { mutation.reset(); setAskingToDecline(true); }}>I can't make it</button>
          </div>
        </>
      )}
      {error}
    </section>
  );
}
