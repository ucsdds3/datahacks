import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileSignature, PenLine } from "lucide-react";
import { powerFormLink, powerFormOpen } from "@/staff-portal/powerForm";
import { useWaiverRecheck } from "@/staff-portal/waiverRecheck";
import InfoTip from "./InfoTip";
import { teamWaiversKey, useMyWaiver } from "./teamWaivers";

/**
 * Across the top of every console page until the signed-in organizer's waiver is
 * on file: the same PowerForm as hackers, mentors and judges, with their name and
 * login email filled in. It goes away by itself once DocuSign's completion email
 * is recorded (checked again every 25 s and when the tab is looked at again).
 */
export default function OrganizerWaiverBanner({ eventId, userId, email, name }: { eventId: string; userId: string; email: string; name: string }) {
  const client = useQueryClient();
  const mine = useMyWaiver(eventId, userId);
  const waiting = mine.isSuccess && mine.data === null;
  const { refetch } = mine;
  const recheck = useCallback(() => {
    void refetch().then(r => {
      // Signed now: the Waivers page's organizer list should say so too.
      if (r.data) void client.invalidateQueries({ queryKey: teamWaiversKey(eventId) });
    });
  }, [refetch, client, eventId]);
  useWaiverRecheck(waiting, recheck);

  // Still loading, couldn't read it, or signed: the console carries on as normal.
  if (!waiting) return null;
  const link = powerFormOpen() ? powerFormLink({ name, email, id: "" }) : null;
  if (!link) return null;

  return (
    <div className="og-warning og-waiver-banner" role="status">
      <FileSignature size={18} aria-hidden />
      <p><strong>Your waiver isn't on file</strong></p>
      <InfoTip label="About your waiver">
        Organizers sign the same DocuSign waiver as hackers, mentors and judges. Keep the email DocuSign shows
        ({email}) so it matches your account. It shows as signed here a few minutes after you finish.
      </InfoTip>
      <a className="sp-button primary og-waiver-banner-sign" href={link} target="_blank" rel="noopener noreferrer">
        <PenLine size={15} aria-hidden /> Sign the waiver <ExternalLink size={13} aria-hidden />
      </a>
    </div>
  );
}
