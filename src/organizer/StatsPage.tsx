import { Fragment, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { TIMELINE } from "@/staff-portal/config";
import DailyChart from "./DailyChart";
import { STATS_REFRESH_MS, useStats } from "./data";
import { isPreview } from "./preview";
import { computeStats, pacificDay, share, type Breakdown, type DecisionCount, type Item, type LogisticsTally, type Stats } from "./stats";
import "./checkin.css";
import "./stats.css";

/**
 * The console's Stats section: how applications are going, live, in two tabs:
 * hackers, and mentors & judges. Counts come from the application rows
 * (stats.ts); the page reloads them every minute while it's open and the
 * browser tab is showing, and on Refresh. It only reads.
 */

const num = (n: number) => n.toLocaleString("en-US");

type Tab = "hackers" | "staff";
const TABS: { id: Tab; label: string }[] = [
  { id: "hackers", label: "Hackers" },
  { id: "staff", label: "Mentors & judges" },
];

const PRIORITY_DEADLINE = TIMELINE.priorityDeadline.toLocaleString("en-US", {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles",
});

export default function StatsPage({ eventId }: { eventId: string }) {
  const query = useStats(eventId);
  const stats = useMemo(() => (query.data ? computeStats(query.data.rows) : null), [query.data]);
  const [tab, setTab] = useState<Tab>("hackers");

  if (query.isPending) return <p className="og-empty">Loading stats…</p>;
  if (!stats) return <p className="sp-error">Couldn't load stats: {(query.error as Error | null)?.message ?? "unknown error"}</p>;

  const updated = new Date(query.dataUpdatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
  const stale = query.isError;

  const hasRoster = query.data?.hasRoster ?? false;

  return (
    <div className="og-st-page">
      <div className="og-ci-status og-st-status">
        <StatsTabs tab={tab} onChange={setTab} counts={{ hackers: stats.hackers, staff: stats.staff.total }} />
        <span className={`og-ci-live og-st-live ${stale ? "polling" : "live"}`}>
          <span className="og-ci-live-dot" aria-hidden />
          {stale ? "Offline" : "Live"}
        </span>
        <span>
          Last updated {updated} · refreshes every {STATS_REFRESH_MS / 1000} seconds{isPreview() && " · preview (sample data)"}
        </span>
        <button className="sp-button" onClick={() => query.refetch()} disabled={query.isFetching}>
          <RefreshCw size={14} aria-hidden className={query.isFetching ? "og-st-spin" : undefined} /> {query.isFetching ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {stale && (
        <p className="sp-error" role="alert">Couldn't refresh: {(query.error as Error).message}. These are the numbers from {updated}.</p>
      )}

      <div id="og-st-panel" className="og-st-panel" role="tabpanel" aria-labelledby={`og-st-tab-${tab}`} tabIndex={0}>
        {tab === "hackers" ? <HackerStats stats={stats} hasRoster={hasRoster} /> : <StaffStats stats={stats} hasRoster={hasRoster} />}
      </div>
    </div>
  );
}

/** Hackers | Mentors & judges, each with its count. Arrow keys, Home and End move between them. */
function StatsTabs({ tab, onChange, counts }: { tab: Tab; onChange: (tab: Tab) => void; counts: Record<Tab, number> }) {
  const buttons = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = TABS.findIndex(t => t.id === tab);
    const to =
      e.key === "ArrowRight" ? (at + 1) % TABS.length
      : e.key === "ArrowLeft" ? (at - 1 + TABS.length) % TABS.length
      : e.key === "Home" ? 0
      : e.key === "End" ? TABS.length - 1
      : null;
    if (to === null) return;
    e.preventDefault();
    onChange(TABS[to].id);
    buttons.current[TABS[to].id]?.focus();
  };
  return (
    <div className="sp-tabs og-st-tabs" role="tablist" aria-label="Stats for" onKeyDown={onKeyDown}>
      {TABS.map(t => (
        <button
          key={t.id}
          ref={el => { buttons.current[t.id] = el; }}
          type="button"
          role="tab"
          id={`og-st-tab-${t.id}`}
          aria-controls="og-st-panel"
          aria-selected={t.id === tab}
          tabIndex={t.id === tab ? 0 : -1}
          className={t.id === tab ? "active" : ""}
          onClick={() => onChange(t.id)}
        >
          {t.label} <span className="og-count">{num(counts[t.id])}</span>
        </button>
      ))}
    </div>
  );
}

function HackerStats({ stats, hasRoster }: { stats: Stats; hasRoster: boolean }) {
  const tiles: Tile[] = [
    {
      label: "Applications", big: num(stats.hackers),
      sub: `hackers submitted · ${num(stats.hackerDrafts)} drafts${stats.hackerWithdrawn > 0 ? ` · ${num(stats.hackerWithdrawn)} withdrawn` : ""}`,
      note: `+${num(stats.recent.today)} today · +${num(stats.recent.week)} in 7 days`,
    },
    { label: "Goal progress", big: `${Math.round(stats.progress * 100)}%`, sub: `of the ${num(stats.goal)} applicant goal`, meter: Math.min(stats.progress * 100, 100) },
    { label: "Schools", big: num(stats.schoolsRepresented), sub: "represented" },
    { label: "First-time hackers", big: num(stats.firstTimers), sub: `${share(stats.firstTimers, stats.hackers) || "0%"} of applicants` },
  ];
  return (
    <>
      <Overview tiles={tiles} label="Hacker overview" />
      <Goal stats={stats} />

      <div className="og-st-grid">
        <section className="sp-card og-st-card">
          <div className="og-st-card-head"><h3>Applications over time</h3></div>
          <DailyChart days={stats.daily} markDay={pacificDay(TIMELINE.priorityDeadline)} markLabel="Priority deadline" />
        </section>
        <section className="sp-card og-st-card">
          <div className="og-st-card-head"><h3>Decisions</h3><span className="og-st-sub">{num(stats.hackers)} submitted</span></div>
          <Decisions counts={stats.decisions} of={stats.hackers} />
          {hasRoster && <CheckedIn {...stats.checkin} />}
        </section>
      </div>

      <div className="og-st-columns">
        <BarCard title="Schools" breakdown={stats.hacker.schools} sub={`${num(stats.schoolsRepresented)} schools`}
          foot="Spellings are grouped: UCSD, UC San Diego and University of California, San Diego are one school." />
        <BarCard title="Majors" breakdown={stats.hacker.majors} sub={`${num(stats.hacker.majors.distinct)} majors`}
          foot="Grouped ignoring capitals, spaces and punctuation." />
        <section className="sp-card og-st-card">
          <div className="og-st-card-head"><h3>Level of study</h3></div>
          <Bars breakdown={stats.hacker.level} />
          <h4>Graduation year</h4>
          <Bars breakdown={stats.hacker.graduation} />
          <Missing breakdown={stats.hacker.graduation} what="graduation year" />
        </section>
        <section className="sp-card og-st-card">
          <div className="og-st-card-head"><h3>Hackathon experience</h3></div>
          <Bars breakdown={stats.hacker.experience} />
          <h4>Been to DataHacks before</h4>
          <Bars breakdown={stats.hacker.attendedBefore} />
          <Missing breakdown={stats.hacker.attendedBefore} what="this" />
        </section>
        <BarCard title="Heard about DataHacks" breakdown={stats.hacker.heardAbout} multi />
        <BarCard title="Suggested food" breakdown={stats.hacker.food} sub={`${num(stats.hacker.food.distinct)} ideas`}
          foot="As typed, grouped ignoring capitals, spaces and punctuation." />
        <BarCard title="Suggested activities" breakdown={stats.hacker.activities} sub={`${num(stats.hacker.activities.distinct)} ideas`}
          foot="As typed, grouped ignoring capitals, spaces and punctuation." />
        <BarCard title="Country of residence" breakdown={stats.hacker.country} sub={`${num(stats.hacker.country.distinct)} countries`} />
        <Travel stats={stats} />
        <EventDetails logistics={stats.hacker.logistics} />
        <section className="sp-card og-st-card">
          <div className="og-st-card-head"><h3>Gender</h3><span className="og-st-tag">organizers only</span></div>
          <Bars breakdown={stats.hacker.gender} />
          <h4>Race / ethnicity <span className="og-st-tag">multi-select</span></h4>
          <Bars breakdown={stats.hacker.race} />
          <p className="og-st-foot">
            Race/ethnicity shares are of the {num(stats.hacker.race.answered)} who answered; people can choose more than one.
            Keep these inside the organizing team.
          </p>
        </section>
      </div>
    </>
  );
}

function StaffStats({ stats, hasRoster }: { stats: Stats; hasRoster: boolean }) {
  const { staff } = stats;
  const roles = new Map(staff.byRole.items.map(i => [i.key, i.count]));
  const role = (key: string, label: string, sub: string): Tile => {
    const n = roles.get(key) ?? 0;
    return { label, big: num(n), sub: `${share(n, staff.total) || "0%"} ${sub}` };
  };
  const tiles: Tile[] = [
    { label: "Applications", big: num(staff.total), sub: `submitted · ${num(staff.drafts)} drafts${staff.withdrawn > 0 ? ` · ${num(staff.withdrawn)} withdrawn` : ""}` },
    role("mentor", "Mentors", "of applicants"),
    role("judge", "Judges", "of applicants"),
    role("hybrid", "Mentor & judge", "applied for both"),
    { label: "Organizations", big: num(staff.companies.distinct), sub: "companies & labs" },
  ];
  return (
    <>
      <Overview tiles={tiles} label="Mentor and judge overview" />
      <div className="og-st-columns">
        <section className="sp-card og-st-card">
          <div className="og-st-card-head"><h3>Decisions</h3><span className="og-st-sub">{num(staff.total)} submitted</span></div>
          <Decisions counts={staff.decisions} of={staff.total} />
          {hasRoster && <CheckedIn {...staff.checkin} />}
        </section>
        <BarCard title="Companies & labs" breakdown={staff.companies} tone="teal" sub={`${num(staff.companies.distinct)} organizations`}
          foot="As typed, grouped ignoring capitals, punctuation and endings like Inc. or LLC; UCSD's spellings are one." />
        <BarCard title="Job roles" breakdown={staff.jobs} tone="teal"
          foot="Each job title sorted into a kind of role by the words in it (Data Scientist is Data / Analytics, ML Engineer is Machine Learning / AI)." />
        <BarCard title="Judging tracks" breakdown={staff.tracks} tone="teal"
          foot="Judges and mentor & judges: the track they'd like to judge. Every track is listed, 0 where no one has picked it yet." />
        <BarCard title="UCSD affiliation" breakdown={staff.affiliation} tone="teal" />
        <BarCard title="How they heard about DataHacks" breakdown={staff.heardAbout} tone="teal" multi />
      </div>
    </>
  );
}

type Tile = { label: string; big: string; sub: string; note?: string; meter?: number };

function Overview({ tiles, label }: { tiles: Tile[]; label: string }) {
  return (
    <ul className="og-st-tiles" aria-label={label}>
      {tiles.map(t => (
        <li key={t.label} className="sp-card og-ci-tile">
          <span className="og-ci-tile-label">{t.label}</span>
          <span className="og-ci-big">{t.big}</span>
          {t.meter !== undefined && (
            <span className="og-ci-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(t.meter)} aria-label="Applicant goal reached">
              <span style={{ width: `${t.meter}%` }} />
            </span>
          )}
          <span className="og-ci-sub">{t.sub}</span>
          {t.note && <span className="og-ci-sub og-st-recent">{t.note}</span>}
        </li>
      ))}
    </ul>
  );
}

function Goal({ stats }: { stats: Stats }) {
  const { priority, regular } = stats.batch;
  const scale = Math.max(stats.goal, stats.hackers, 1);
  const left = stats.goal - stats.hackers;
  return (
    <section className="sp-card og-st-card og-st-goal">
      <div className="og-st-card-head">
        <h3>Goal: {num(stats.goal)} applicants</h3>
        <span className="og-st-goal-count"><strong>{num(stats.hackers)}</strong> / {num(stats.goal)} · {Math.round(stats.progress * 100)}%</span>
      </div>
      <div
        className="og-st-progress"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={stats.goal}
        aria-valuenow={stats.hackers}
        aria-label={`${num(stats.hackers)} of ${num(stats.goal)} applicants`}
      >
        <span className="priority" style={{ width: `${(priority / scale) * 100}%` }} />
        <span className="regular" style={{ width: `${(regular / scale) * 100}%` }} />
      </div>
      <ul className="og-st-legend">
        <li><span className="og-st-swatch priority" aria-hidden />Priority batch <strong>{num(priority)}</strong> <small>submitted by {PRIORITY_DEADLINE} PT</small></li>
        <li><span className="og-st-swatch regular" aria-hidden />Regular <strong>{num(regular)}</strong></li>
        <li>Drafts in progress <strong>{num(stats.hackerDrafts)}</strong></li>
        <li>{left > 0 ? <><strong>{num(left)}</strong> to go</> : <strong>Goal reached</strong>}</li>
      </ul>
    </section>
  );
}

/** Ranked bars. A rolled-up "Other" opens to list every answer it holds, under it, on the same scale. */
function Bars({ breakdown, tone = "lava" }: { breakdown: Breakdown; tone?: "lava" | "teal" }) {
  const [open, setOpen] = useState(false);
  if (breakdown.items.length === 0) return <p className="og-st-none">No answers yet.</p>;
  const max = Math.max(...breakdown.items.map(i => i.count), 1);
  const bar = (i: Item, className?: string, label: ReactNode = i.label) => (
    <li key={i.key} className={className}>
      <span className="og-st-label">{label}</span>
      <span className="og-st-num">{num(i.count)}<small>{share(i.count, breakdown.answered)}</small></span>
      <span className="og-st-bar" aria-hidden><span style={{ width: `${Math.min(1, i.count / max) * 100}%` }} /></span>
    </li>
  );
  return (
    <ol className={`og-st-bars ${tone}`}>
      {breakdown.items.map(i => i.restItems?.length ? (
        <Fragment key={i.key}>
          {bar(i, "other", (
            <button type="button" className="og-st-more" aria-expanded={open} onClick={() => setOpen(o => !o)}>
              {i.label}<small> · {num(i.rest ?? i.restItems.length)} more · {open ? "hide" : "show all"}</small>
            </button>
          ))}
          {open && i.restItems.map(r => bar(r, "rest"))}
        </Fragment>
      ) : bar(i, i.rest ? "other" : i.count === 0 ? "zero" : undefined, <>{i.label}{i.rest ? <small> · {num(i.rest)} more</small> : null}</>))}
    </ol>
  );
}

function Missing({ breakdown, what }: { breakdown: Breakdown; what: string }) {
  if (breakdown.missing === 0) return null;
  return <p className="og-st-foot">{num(breakdown.missing)} didn't answer {what}.</p>;
}

function BarCard({ title, breakdown, sub, foot, multi, tone }: {
  title: string; breakdown: Breakdown; sub?: string; foot?: string; multi?: boolean; tone?: "lava" | "teal";
}) {
  const top = breakdown.items.some(i => i.rest) ? breakdown.items.length - 1 : 0;
  return (
    <section className="sp-card og-st-card">
      <div className="og-st-card-head">
        <h3>{title}</h3>
        {multi ? <span className="og-st-tag">multi-select</span> : sub && <span className="og-st-sub">{sub}{top > 0 && ` · top ${top}`}</span>}
      </div>
      <Bars breakdown={breakdown} tone={tone} />
      {(multi || foot || breakdown.missing > 0) && (
        <p className="og-st-foot">
          {multi && `Shares are of the ${num(breakdown.answered)} who answered; people can choose more than one. `}
          {foot && `${foot} `}
          {breakdown.missing > 0 && `${num(breakdown.missing)} didn't answer.`}
        </p>
      )}
    </section>
  );
}

function Travel({ stats }: { stats: Stats }) {
  const { travel, travelDistance, travelRegion } = stats.hacker;
  const yes = travel.items.find(i => i.key === "yes")?.count ?? 0;
  return (
    <section className="sp-card og-st-card">
      <div className="og-st-card-head"><h3>Travel reimbursement</h3></div>
      <p className="og-st-big-line"><strong>{num(yes)}</strong> asked for it <small>{share(yes, travel.answered)} of applicants</small></p>
      {yes > 0 && (
        <>
          <h4>How far</h4>
          <Bars breakdown={travelDistance} />
          <h4>Traveling from{travelRegion.items.some(i => i.rest) && " (top 10)"}</h4>
          <Bars breakdown={travelRegion} />
          <p className="og-st-foot">Shares are of the {num(yes)} who asked. Places are as typed, grouped ignoring capitals and punctuation.</p>
        </>
      )}
    </section>
  );
}

type DetailsScope = "accepted" | "all";

/** Hackers' shirt sizes, dietary restrictions and overnight stays, for ordering and planning. Organizers only, never on the public stats. */
function EventDetails({ logistics }: { logistics: Record<DetailsScope, LogisticsTally> }) {
  const [scope, setScope] = useState<DetailsScope>(() => (logistics.accepted.people > 0 ? "accepted" : "all"));
  const t = logistics[scope];
  return (
    <section className="sp-card og-st-card">
      <div className="og-st-card-head"><h3>Event details</h3><span className="og-st-tag">organizers only</span></div>
      <div className="og-school-filter" role="group" aria-label="Whose event details">
        {(["accepted", "all"] as const).map(s => (
          <button key={s} type="button" className={`sp-button${scope === s ? " primary" : ""}`} aria-pressed={scope === s} onClick={() => setScope(s)}>
            {s === "accepted" ? "Accepted" : "All applicants"} ({num(logistics[s].people)})
          </button>
        ))}
      </div>
      <h4>T-shirt sizes</h4>
      <Bars breakdown={t.shirts} />
      <h4>Dietary restrictions</h4>
      <p className="og-st-big-line"><strong>{num(t.diet.with)}</strong> with one <small>{num(t.diet.without)} without</small></p>
      {t.diet.with > 0 && <Bars breakdown={t.diet.answers} />}
      <h4>Staying overnight</h4>
      <Bars breakdown={t.overnight} />
      <p className="og-st-foot">
        Accepted is everyone picked to accept, released or not. Dietary answers are as typed; "None" and "N/A" count as without.
        {t.missing > 0 && ` ${num(t.missing)} haven't answered these (they applied before they were asked).`}
      </p>
    </section>
  );
}

function Decisions({ counts, of }: { counts: DecisionCount[]; of: number }) {
  const max = Math.max(...counts.map(c => c.count), 1);
  return (
    <ol className="og-st-bars og-st-decisions">
      {counts.map(c => (
        <li key={c.key} className={c.key}>
          <span className="og-st-label">
            {c.label}
            {c.key !== "undecided" && c.count > 0 && (
              <small> · {num(c.released)} released{c.staged > 0 && `, ${num(c.staged)} staged`}</small>
            )}
          </span>
          <span className="og-st-num">{num(c.count)}<small>{share(c.count, of)}</small></span>
          <span className="og-st-bar" aria-hidden><span style={{ width: `${(c.count / max) * 100}%` }} /></span>
        </li>
      ))}
    </ol>
  );
}

function CheckedIn({ accepted, checkedIn }: { accepted: number; checkedIn: number }) {
  return (
    <p className="og-st-foot og-st-checkin">
      Checked in: <strong>{num(checkedIn)}</strong> of {num(accepted)} accepted (released){checkedIn === 0 && " · check-in opens on the day"}.
    </p>
  );
}
