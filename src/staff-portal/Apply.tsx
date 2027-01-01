import { useRef, useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ClipboardList } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { closedTitle, deadlineText, fetchApplicationWindow, hackerApplicationsClosed } from "@/portal/event";
import { applyPath, portal, trimSlash } from "@/portal/paths";
import { GENERAL_CONTACT_EMAIL } from "./config";
import { PortalFrame } from "./StaffPortalLayout";
import { StaffGate } from "./StaffGate";
import { useStaffAccess } from "./useStaffAccess";
import { rememberSponsorJudge } from "./sponsorJudge";

/**
 * `/portal/apply/*`: signed in, not applied yet. Hackers and mentors/judges each
 * only see their own form; anyone who already has an application goes to it.
 * While the event isn't taking applications (events.applications_open), the
 * form is replaced by when they open. The hacker form is also replaced once
 * hacker applications have closed by themselves (events.applications_close_at
 * plus the grace); the mentor/judge form isn't.
 *
 * In `npm run dev`, `?preview` shows the form without signing in (to look at it;
 * submitting needs a session, so nothing is sent).
 *
 * Signed out while a form is open (in another tab, or the sign-in expired)? The
 * form stays, with its answers: it says what happened and offers to sign in again.
 */
export function ApplyLayout() {
  const access = useStaffAccess();
  const { session, isOrganizer, loading } = useAuth();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const preview = import.meta.env.DEV && params.has("preview");
  // GitHub Pages adds a slash to a loaded link: /portal/apply/mentor-judge/.
  const loginRole = trimSlash(pathname).endsWith("mentor-judge") ? "mentor" : "hacker";
  // A sponsor's judge link (?sponsor=): kept before the sign-in redirect drops the query string.
  useState(() => { if (loginRole === "mentor") rememberSponsorJudge(params); });
  const applications = useQuery({
    queryKey: ["application-window"],
    queryFn: fetchApplicationWindow,
    enabled: access.state === "no-application",
    staleTime: 60_000,
  });
  // The account the form was opened for, so losing the session afterwards keeps it on screen.
  const openedFor = useRef<string | null>(null);
  const linkClass = ({ isActive }: { isActive: boolean }) => (isActive ? "sp-nav-link active" : "sp-nav-link");

  const leftMidForm = openedFor.current !== null && session?.user.id !== openedFor.current;
  if (!preview && !leftMidForm) {
    if (!loading && !session) return <Navigate to={portal.login(loginRole)} replace />;
    // Organizers don't apply: an Apply link or button takes them to the console.
    if (!loading && isOrganizer) return <Navigate to={portal.organizer} replace />;
    if (access.state === "ready") return <Navigate to={portal.home} replace />;
    if (access.state === "loading" || access.state === "error") return <StaffGate access={access} loginRole={loginRole} />;
    // A failed read shows the form anyway: the database still refuses a closed event.
    if (applications.isPending) return <StaffGate access={{ state: "loading" }} loginRole={loginRole} />;
  }
  // Hackers only, and only for someone arriving after the close: a form opened before it stays up
  // (the database is what refuses a late submit, with the deadline in its message).
  const hackersClosed = loginRole === "hacker" && openedFor.current === null && hackerApplicationsClosed(applications.data?.closesAt);
  const closed = !preview && !leftMidForm && (applications.data?.open === false || hackersClosed);
  if (!preview && !closed && session && openedFor.current === null) openedFor.current = session.user.id;

  return (
    <PortalFrame
      nav={<NavLink to={pathname} className={linkClass}><ClipboardList size={18} /> Application</NavLink>}
      signOutPath={portal.login(loginRole)}
    >
      {closed
        ? applications.data!.open && hackersClosed
          ? <HackerApplicationsClosed closesAt={applications.data!.closesAt!} />
          : <ApplicationsClosed opensAt={applications.data!.opensAt} />
        : <Outlet />}
    </PortalFrame>
  );
}

function ApplicationsClosed({ opensAt }: { opensAt: string | null }) {
  return (
    <div className="sp-page">
      <header className="sp-page-header">
        <h1>{closedTitle(opensAt)}</h1>
        <p>
          {opensAt && new Date(opensAt) > new Date()
            ? "The application form will be here as soon as they open. You're signed in, so just come back to this page."
            : "We're not taking applications at the moment. If you'd started one on this device, your answers are still saved here."}
        </p>
      </header>
      <section className="sp-card">
        <p>Questions? Email <a href={`mailto:${GENERAL_CONTACT_EMAIL}`}>{GENERAL_CONTACT_EMAIL}</a>.</p>
      </section>
    </div>
  );
}

function HackerApplicationsClosed({ closesAt }: { closesAt: string }) {
  return (
    <div className="sp-page">
      <header className="sp-page-header">
        <h1>Applications are closed</h1>
        <p>Hacker applications closed on {deadlineText(closesAt)}.</p>
      </header>
      <section className="sp-card">
        <p>Questions? Email <a href={`mailto:${GENERAL_CONTACT_EMAIL}`}>{GENERAL_CONTACT_EMAIL}</a>.</p>
      </section>
    </div>
  );
}

/** `/portal/apply`: the form for the sign-in page they came from. */
export function ApplyRedirect() {
  return <Navigate to={applyPath()} replace />;
}
