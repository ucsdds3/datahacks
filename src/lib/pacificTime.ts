// DataHacks happens in San Diego, so every deadline and date an applicant sees is
// shown in Pacific time, whatever time zone their device is in. Without this,
// 11:59 PM Pacific on November 30 reads as "December 1" east of California.

export const EVENT_TIME_ZONE = "America/Los_Angeles";

/** "November 30, 2026" (or the parts `options` asks for), in Pacific time. */
export const formatPacificDate = (
  value: Date | string,
  options: Intl.DateTimeFormatOptions = { month: "long", day: "numeric", year: "numeric" },
) => new Date(value).toLocaleDateString("en-US", { ...options, timeZone: EVENT_TIME_ZONE });

/** "Wednesday, December 23": a day as the RSVP deadline is stated on the portal and in the console. */
export const formatPacificDay = (value: Date | string) => formatPacificDate(value, { weekday: "long", month: "long", day: "numeric" });

const numberParts = (at: Date, options: Intl.DateTimeFormatOptions) => {
  const parts = new Intl.DateTimeFormat("en-US", { ...options, timeZone: EVENT_TIME_ZONE }).formatToParts(at);
  return (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === type)?.value);
};

/** "2026-12-23": the Pacific calendar day a moment falls on, as a date input takes it. */
export function pacificDateInput(value: Date | string): string {
  const get = numberParts(new Date(value), { year: "numeric", month: "numeric", day: "numeric" });
  return `${get("year")}-${String(get("month")).padStart(2, "0")}-${String(get("day")).padStart(2, "0")}`;
}

/** How far Pacific time is from UTC at a moment, in minutes: -480 in winter (PST), -420 in summer (PDT). */
function pacificOffsetMinutes(at: number): number {
  const get = numberParts(new Date(at), { hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  return (Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - at) / 60_000;
}

/**
 * 11:59:59 PM Pacific on a calendar day ("2026-12-30", as a date input gives it),
 * whatever time zone the device is in. Null for anything that isn't a real day.
 */
export function endOfPacificDay(day: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const wall = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59);
  // Pacific's offset at that time of day; worked out twice in case the first guess is across a daylight-saving switch.
  let at = wall - pacificOffsetMinutes(wall) * 60_000;
  at = wall - pacificOffsetMinutes(at) * 60_000;
  const end = new Date(at);
  // "2026-02-31" would roll over into March.
  return pacificDateInput(end) === day ? end : null;
}
