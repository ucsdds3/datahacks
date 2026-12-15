import { useEffect, useState } from "react";
import { APPLICATIONS_CLOSE_GRACE_MS, deadlineText, fetchApplicationWindow, hackerApplicationsClosed, type ApplicationWindow } from "@/portal/event";
import { TIMELINE } from "@/staff-portal/config";
import InfoTip from "./InfoTip";
import { isPreview } from "./preview";

/** What the line says: open or closed, and the stated deadline when the event has one. */
export function windowLabel(w: ApplicationWindow, now = new Date()): string {
  if (!w.open) return "Closed";
  if (!w.closesAt) return "Open · no close time";
  return hackerApplicationsClosed(w.closesAt, now) ? `Closed ${deadlineText(w.closesAt)}` : `Open · close ${deadlineText(w.closesAt)}`;
}

/**
 * Above the Hackers table: whether hacker applications are open, and when they
 * close by themselves (events.applications_open and applications_close_at).
 * Shows nothing until it's read, or if it can't be.
 */
export default function ApplicationsWindowNote() {
  const [window, setWindow] = useState<ApplicationWindow | null>(null);
  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const w = isPreview()
          ? { open: true, opensAt: null, closesAt: TIMELINE.regularDeadline.toISOString() }
          : await fetchApplicationWindow();
        if (!gone) setWindow(w);
      } catch {
        // Left blank: the table doesn't depend on it.
      }
    })();
    return () => { gone = true; };
  }, []);

  if (!window) return null;
  return (
    <p className="og-travel-counter" role="group" aria-label="Hacker applications">
      <span className="og-travel-counter-title">Hacker applications</span>
      <span className="og-travel-tier">
        <strong>{windowLabel(window)}</strong>
        {window.open && window.closesAt && (
          <InfoTip label="About the close time">
            Hacker applications are still taken for {APPLICATIONS_CLOSE_GRACE_MS / 60_000} minutes after this. Mentor and judge applications don't close by themselves.
          </InfoTip>
        )}
      </span>
    </p>
  );
}
