import { Navigate, NavLink, Outlet, useLocation } from "react-router-dom";
import {
  ArrowLeft, BookOpen, CalendarClock, ClipboardList, FileSignature, Gavel, LayoutDashboard, Library, LogOut, Mail, Plane, Users, Waypoints,
} from "lucide-react";
import { Suspense, useLayoutEffect, useRef, type ReactNode } from "react";
import { useAuth } from "@/context/AuthContext";
import { portal as paths } from "@/portal/paths";
import { signOutEverywhere } from "@/portal/signIn";
import { usePortalTheme } from "@/portal/portalTheme";
import { StaffPortalProvider, useStaffPortal } from "./StaffPortalContext";
import { StaffGate } from "./StaffGate";
import { useStaffAccess } from "./useStaffAccess";
import { GENERAL_CONTACT_EMAIL, HACKER_GUIDE_PAGES, HACKER_PORTAL_PAGES, HANDBOOK_TITLE, STAFF_RUN_OF_SHOW, hasJudgeAccess, type PortalRole, HACKER_TEAM_PAGE } from "./config";
import { useMyTravelAmount } from "./myTravel";
import { PortalBackdrop, useThemeClass } from "./PortalBackdrop";
import { ThemeToggle } from "./ThemeToggle";
import "./staff-portal.css";
import "./end-theme.css";
import "./nether/nether-theme.css";

type NavItem = {
  path: string;
  label: string;
  icon: ReactNode;
  /** Shown greyed out and not a link, with no page behind it. */
  disabled?: boolean;
};

const GUIDE_ICONS: Record<(typeof HACKER_GUIDE_PAGES)[number]["slug"], ReactNode> = {
  overview: <Library size={18} />,
  travel: <Plane size={18} />,
  schedule: <CalendarClock size={18} />,
  tracks: <Waypoints size={18} />,
};
const guideItem = (slug: (typeof HACKER_GUIDE_PAGES)[number]["slug"]): NavItem =>
  ({ path: `/${slug}`, label: HACKER_GUIDE_PAGES.find(p => p.slug === slug)!.label, icon: GUIDE_ICONS[slug] });

const STATUS: NavItem = { path: "", label: "Status", icon: <LayoutDashboard size={18} /> };
const WAIVER: NavItem = { path: "/waiver", label: "Liability Waiver", icon: <FileSignature size={18} /> };

/**
 * A hacker's pages. Before they're accepted, Status only (it says when the application went in;
 * there's no separate Application page). Accepted: Status, Liability Waiver, Team, Travel for someone
 * with a travel reimbursement amount, and Run of show, greyed out until it's switched on.
 * HACKER_PORTAL_PAGES in config.ts brings the hidden pages back.
 */
function hackerNavItems(accepted: boolean, hasTravel: boolean): NavItem[] {
  if (!accepted) return [STATUS];
  const on = HACKER_PORTAL_PAGES;
  return [
    STATUS,
    ...(on.overview ? [guideItem("overview")] : []),
    WAIVER,
    ...(HACKER_TEAM_PAGE ? [{ path: "/team", label: "Team", icon: <Users size={18} /> }] : []),
    ...(hasTravel ? [guideItem("travel")] : []),
    { ...guideItem("schedule"), disabled: !on.runOfShow },
    ...(on.tracks ? [guideItem("tracks")] : []),
    // Meant to open the morning of the event (TIMELINE.mentorsTabOpens).
    ...(on.mentors ? [{ path: "/mentors", label: "Mentors", icon: <Users size={18} /> }] : []),
  ];
}

/** Which pages someone can open. Most of the portal opens once they're accepted. */
function navItems(portal: PortalRole, accepted: boolean, hasTravel = false): NavItem[] {
  if (portal === "hacker") return hackerNavItems(accepted, hasTravel);
  const items: NavItem[] = [
    STATUS,
    { path: "/questions", label: "Application", icon: <ClipboardList size={18} /> },
  ];
  if (!accepted) return items;
  items.push({ path: "/handbook", label: HANDBOOK_TITLE[portal], icon: <BookOpen size={18} /> });
  // Taken down until it's reviewed (STAFF_RUN_OF_SHOW in config.ts).
  if (STAFF_RUN_OF_SHOW) items.push({ path: "/schedule", label: "Run of show", icon: <CalendarClock size={18} /> });
  if (hasJudgeAccess(portal)) items.push({ path: "/judging", label: "Judging Portal", icon: <Gavel size={18} /> });
  items.push(WAIVER);
  return items;
}

/** Signs out, clears this browser, and reloads onto a sign-in page so nothing is left on screen. */
export const signOutTo = (loginPath: string) => signOutEverywhere().finally(() => window.location.replace(loginPath));

/**
 * Who this browser is signed in as, next to Sign out. The whole site shares one
 * session per browser, so this is how someone spots that another tab switched it.
 */
export function SignedInAs({ email, onSignOut, signOut = true }: { email: string; onSignOut: () => void; signOut?: boolean }) {
  return (
    <div className="sp-account">
      <p className="sp-account-who">
        <span className="sp-account-label">Signed in as</span>
        <span className="sp-account-email" title={email}>{email || "an account without an email"}</span>
      </p>
      {signOut && (
        <button className="sp-signout" onClick={onSignOut}>
          <LogOut size={14} aria-hidden /> Sign out
        </button>
      )}
    </div>
  );
}

/** The sidebar's brand block and contact footer, shared with the Apply pages. */
export function PortalFrame({ nav, signOutPath, children }: { nav: ReactNode; signOutPath: string; children: ReactNode }) {
  const { session } = useAuth();
  const { pathname } = useLocation();
  const navRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  // On phones the nav is a strip of tabs that scrolls sideways: keep the current page's tab in view.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>(".active");
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    const left = active.getBoundingClientRect().left - nav.getBoundingClientRect().left + nav.scrollLeft;
    nav.scrollLeft = Math.max(0, left - (nav.clientWidth - active.offsetWidth) / 2);
  }, [pathname]);
  // On a desktop the Nether board scrolls on its own rather than the window: open each page at its top.
  // (Anywhere the board doesn't scroll, this does nothing.)
  useLayoutEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [pathname]);
  const themeClass = useThemeClass();
  return (
    <div className={`sp-root ${themeClass}`}>
      <PortalBackdrop />
      {/* The tempered-glass sheet over the painting; the sidebar is a second pane on it. */}
      <div className="sp-shell">
        <aside className="sp-sidebar">
          <div className="sp-brand">
            <img src="/datahacks-logo.png" alt="" />
            <div><strong>DataHacks</strong><span>Portal</span></div>
            {/* A full page load: the homepage is a separate static page (see src/pages/Home.tsx). */}
            <a className="sp-home-link" href="/"><ArrowLeft size={14} aria-hidden /> Main website</a>
          </div>
          <nav className="sp-nav" aria-label="Portal" ref={navRef}>
            {nav}
          </nav>
          <div className="sp-sidebar-footer">
            <ThemeToggle />
            {/* The organizers' inbox, not the account: labelled so nobody mistakes it for who's signed in. */}
            <a className="sp-contact" href={`mailto:${GENERAL_CONTACT_EMAIL}`} title="Email the organizers">
              <Mail size={14} aria-hidden /> <span>Questions? <span className="sp-contact-email">{GENERAL_CONTACT_EMAIL}</span></span>
            </a>
            {session && <SignedInAs email={session.user.email ?? ""} onSignOut={() => signOutTo(signOutPath)} />}
          </div>
        </aside>
        {/* Pages load on demand; while one does, the frame stays and the page area stays dark. */}
        <main className="sp-main" ref={mainRef}><Suspense fallback={<div className="sp-page" aria-busy="true" />}>{children}</Suspense></main>
      </div>
    </div>
  );
}

/** The pages about someone's own application; the Nether sidebar heads them "Application" and the rest "Event info". */
const APPLICATION_PAGES = ["", "/questions"];

function Sidebar() {
  const { portal, basePath, status, travelAmount } = useStaffPortal();
  // Keep a dev `?preview` while moving between pages.
  const { search } = useLocation();
  const nether = usePortalTheme() === "nether";
  const linkClass = ({ isActive }: { isActive: boolean }) => (isActive ? "sp-nav-link active" : "sp-nav-link");
  const items = navItems(portal, status === "accepted", travelAmount !== null);
  const links = (list: NavItem[]) => list.map(item => item.disabled ? (
    // Not a link: nothing to click, focus or follow.
    <span key={item.path} className="sp-nav-link disabled" aria-disabled="true">
      {item.icon} {item.label}
    </span>
  ) : (
    <NavLink key={item.path} to={{ pathname: basePath + item.path, search }} end={item.path === ""} className={linkClass}>
      {item.icon} {item.label}
    </NavLink>
  ));
  // Hackers get one flat list, in either theme.
  if (!nether || portal === "hacker") return <>{links(items)}</>;
  // The Nether design hangs the signs in two labelled groups. Same links, same order: the
  // application pages come first in navItems, so splitting them off leaves the order alone.
  const groups = [
    { label: "Application", items: items.filter(item => APPLICATION_PAGES.includes(item.path)) },
    { label: "Event info", items: items.filter(item => !APPLICATION_PAGES.includes(item.path)) },
  ];
  return (
    <>
      {groups.filter(group => group.items.length > 0).map(group => (
        <div key={group.label} className="sp-nav-group" role="group" aria-label={group.label}>
          <span className="sp-nav-group-label" aria-hidden="true">{group.label}</span>
          {links(group.items)}
        </div>
      ))}
    </>
  );
}

export default function StaffPortalLayout({ portal }: { portal: PortalRole }) {
  const access = useStaffAccess(portal);
  const { pathname, search } = useLocation();
  const travel = useMyTravelAmount(access);

  if (access.state !== "ready") {
    return <StaffGate access={access} loginRole={portal === "judge" ? "judge" : portal === "hacker" ? "hacker" : "mentor"} />;
  }

  // Someone on another role's portal goes to their own, on the same page if they can open it there.
  const { type, status } = access.application;
  const requested = pathname.slice(`/portal/${portal}`.length).replace(/\/$/, "");
  // Whether they have a travel amount decides if the Travel page exists for them: wait for it there.
  if (travel.loading && type === "hacker" && requested === "/travel") {
    return <StaffGate access={{ state: "loading" }} loginRole="hacker" />;
  }
  // Anything they can't open (another role's page, a page that's hidden or greyed out, the hackers'
  // old Application and Handbook pages) goes to their Status page.
  const allowed = navItems(type, status === "accepted", travel.amount !== null).some(item => item.path === requested && !item.disabled);
  if (type !== portal || !allowed) {
    return <Navigate to={{ pathname: `/portal/${type}${allowed ? requested : ""}`, search }} replace />;
  }

  return (
    <StaffPortalProvider application={access.application} preview={access.preview} travelAmount={travel.amount}>
      <PortalFrame nav={<Sidebar />} signOutPath={paths.login(portal === "hacker" ? "hacker" : "mentor")}>
        <Outlet />
      </PortalFrame>
    </StaffPortalProvider>
  );
}
