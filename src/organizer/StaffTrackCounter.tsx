import { JUDGING_TRACK_LABEL } from "./stats";
import { isDraft, isWithdrawn, placeOf, type Row } from "./types";

export type StaffTrackCounts = { mentors: number; judges: number; tracks: { key: string; label: string; count: number }[]; noTrack: number };

/**
 * Accepted mentors and judges (released or not). A mentor & judge counts once
 * as a mentor and once as a judge, on their judging track. Mentors don't pick
 * a track.
 */
export function staffTrackCounts(rows: readonly Row[]): StaffTrackCounts {
  const tracks = Object.entries(JUDGING_TRACK_LABEL).map(([key, label]) => ({ key, label, count: 0 }));
  let mentors = 0, judges = 0, noTrack = 0;
  for (const r of rows) {
    if (r.applicant_type === "hacker" || isDraft(r) || isWithdrawn(r) || placeOf(r) !== "accepted") continue;
    if (r.applicant_type !== "judge") mentors++;
    if (r.applicant_type === "mentor") continue;
    judges++;
    const track = tracks.find(t => t.key === r.judging_track);
    if (track) track.count++;
    else noTrack++;
  }
  return { mentors, judges, tracks, noTrack };
}

/** Above the Mentors & Judges table: accepted so far, and judges per track. */
export function StaffTrackCounter({ rows }: { rows: readonly Row[] }) {
  const { mentors, judges, tracks, noTrack } = staffTrackCounts(rows);
  return (
    <p className="og-travel-counter" role="group" aria-label="Accepted mentors and judges">
      <span className="og-travel-counter-title">Accepted <em>mentors &amp; judges</em></span>
      <span className="og-travel-tier">Mentors: <strong>{mentors}</strong></span>
      <span className="og-travel-tier">Judges: <strong>{judges}</strong></span>
      {tracks.map(t => (
        <span key={t.key} className="og-travel-tier">{t.label}: <strong>{t.count}</strong></span>
      ))}
      {noTrack > 0 && <span className="og-travel-tier">No track: <strong>{noTrack}</strong></span>}
    </p>
  );
}
