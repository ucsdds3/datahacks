import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { Check } from "lucide-react";
import { useStaffPortal } from "./StaffPortalContext";
import { GENERAL_CONTACT_EMAIL, STAFF_RUN_OF_SHOW, TIMELINE, applicationBatch, type ApplicationStatus } from "./config";
import WaitlistOptIn from "./WaitlistOptIn";
import AttendanceCard from "./AttendanceCard";
import { MlhConsentCard } from "./mlh";
import { NetherStatusArt } from "./nether/NetherArt";
import { formatPacificDate } from "@/lib/pacificTime";

export const STATUS_LABEL: Record<ApplicationStatus, string> = {
  pending: "Under review",
  accepted: "Accepted",
  waitlisted: "Waitlisted",
  rejected: "Not accepted",
  withdrawn: "Withdrawn",
};

// Pacific time, wherever the applicant is: the priority deadline is 11:59 PM Pacific on Nov 30.
const formatDate = (value: Date | string) => formatPacificDate(value);

const DECISION_TEXT: Record<ApplicationStatus, ReactNode> = {
  pending: "We'll email you when your decision is out.",
  accepted: <><b className="sp-verdict">You're in!</b> The handbook{STAFF_RUN_OF_SHOW ? ", run of show" : ""} and liability waiver are now open in the sidebar.</>,
  waitlisted: <>You're on the <b className="sp-verdict">waitlist</b>. We'll email you if a spot opens up.</>,
  rejected: <>We <b className="sp-verdict">couldn't offer you a spot</b> this year. Thank you for applying, and we hope to see you next time.</>,
  withdrawn: `Your application was withdrawn. Questions? Email ${GENERAL_CONTACT_EMAIL}.`,
};

/** What an accepted hacker is asked to do next: the two things on this page (not the handbook or the run of show). */
const HACKER_ACCEPTED_TEXT = <><b className="sp-verdict">You're in!</b> Sign the liability waiver and tell us if you're coming.</>;

type Step = { title: string; detail: ReactNode; done: boolean };

/**
 * Hackers: which step is the one they're at. With a decision out that's "Decision", and
 * "DataHacks" is still ahead until the event starts (only someone accepted goes on to it).
 */
function hackerStepStates(status: ApplicationStatus, now = new Date()): ("done" | "current" | "")[] {
  if (status === "pending") return ["done", "current", "", ""];
  const eventOn = status === "accepted" && now.getTime() >= TIMELINE.eventStart.getTime();
  return ["done", "done", eventOn ? "done" : "current", eventOn ? "current" : ""];
}

/** The portal's home page: where the application stands and what happens next. */
export default function Dashboard() {
  const { basePath, fullName, status, submittedAt, portal, waiverSubmitted, preview } = useStaffPortal();
  const location = useLocation();
  const { search } = location;
  // Right after submitting, Dyno hops in once. The flag rides on the navigation and is
  // dropped from history straight away, so a refresh or Back doesn't replay it.
  const [justSubmitted] = useState(() => Boolean((location.state as { justSubmitted?: boolean } | null)?.justSubmitted));
  useEffect(() => {
    if (!justSubmitted) return;
    const state = window.history.state as { usr?: unknown } | null;
    if (state && state.usr) window.history.replaceState({ ...state, usr: null }, "");
  }, [justSubmitted]);
  const decided = status !== "pending";
  const batch = applicationBatch(submittedAt);

  const steps: Step[] = [
    { title: "Application submitted", detail: submittedAt ? formatDate(submittedAt) : "Received", done: true },
    {
      title: "Under review",
      detail: portal === "hacker"
        ? batch === "priority"
          ? `Priority batch (applied by ${formatDate(TIMELINE.priorityDeadline)}): decisions by ${TIMELINE.priorityDecisions}.`
          : batch === "regular"
            ? `Regular batch (applied by ${formatDate(TIMELINE.regularDeadline)}): decisions by ${TIMELINE.regularDecisions}.`
            : "Late application (after the regular deadline): reviewed case by case. We'll email you when your decision is out."
        : "Our mentor and judge coordinators review every application.",
      done: decided,
    },
    { title: "Decision", detail: portal === "hacker" && status === "accepted" ? HACKER_ACCEPTED_TEXT : DECISION_TEXT[status], done: decided },
    { title: "DataHacks", detail: TIMELINE.eventDates[portal], done: false },
  ];
  // Mentors and judges keep the older marking: every step that's over is done, and the next one is current.
  const states = portal === "hacker"
    ? hackerStepStates(status)
    : steps.map((step, i) => (step.done ? "done" : i === steps.findIndex(s => !s.done) ? "current" : ""));

  return (
    <div className="sp-page">
      <header className="sp-greeting">
        <div className="sp-greeting-row">
          <h1>Hello, {fullName}!</h1>
          <span className={`sp-status ${status}`}>
            <span className="sp-dot" aria-hidden /> {STATUS_LABEL[status]}
          </span>
        </div>
        {status === "accepted" && (
          <p className="sp-waiver-line">
            Liability waiver:{" "}
            <span className={waiverSubmitted ? "sp-complete" : "sp-incomplete"}>{waiverSubmitted ? "Completed" : "Incomplete"}</span>
            {!waiverSubmitted && <> · <Link to={{ pathname: `${basePath}/waiver`, search }}>Sign it now</Link></>}
          </p>
        )}
      </header>

      {/* MLH's agreements, for hackers who applied before MLH was switched on (not for people who weren't accepted). */}
      {portal === "hacker" && status !== "rejected" && status !== "withdrawn" && <MlhConsentCard preview={preview} />}
      {portal === "hacker" && status === "waitlisted" && <WaitlistOptIn preview={preview} />}
      {/* Are you coming? Accepted hackers, mentors and judges, once the acceptance is released (status is the released decision). */}
      {status === "accepted" && <AttendanceCard role={portal} preview={preview} />}

      <section className="sp-card sp-status-card" data-status={status} aria-labelledby="sp-status-heading">
        <div className="sp-card-header">
          <h2 id="sp-status-heading">Your application</h2>
        </div>
        <ol className="sp-progress">
          {steps.map((step, i) => (
            <li key={step.title} className={states[i]} aria-current={states[i] === "current" ? "step" : undefined}>
              <span className="sp-step-marker" aria-hidden>{states[i] === "done" ? <Check size={14} /> : i + 1}</span>
              <div>
                <strong>{step.title}</strong>
                <p>{step.detail}</p>
              </div>
            </li>
          ))}
        </ol>
        <NetherStatusArt status={status} celebrate={justSubmitted} />
      </section>
    </div>
  );
}
