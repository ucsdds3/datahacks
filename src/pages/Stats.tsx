import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  MIN_GROUP, REFRESH_MS, STATS_EVENT_CODE, StatsPausedError, barPoints, chartPoints, fetchPublicStats, formatCount, formatDay,
  formatPercent, formatUpdated, sortGraduationYears, type Bucket, type DayPoint, type PublicStats,
} from "./statsData";
import "./stats.css";

export const STATS_TITLE = "DataHacks 2027 · Live stats";
const PAGE_BACKGROUND = "#f9e6c8";
// Links open in the whole window: this page is also shown full-screen at stats.datahacks.ds3atucsd.com.
const APPLY = "/apply/";

const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

/**
 * The public live stats page (/stats): how many people have applied to
 * DataHacks 2027 and, in counts only, where they're from. The numbers come from
 * the database's public_event_stats() (see statsData.ts), refreshed every
 * minute while the page is on screen. Drawn in the main website's parchment
 * look (sponsors see it), with none of the portal's own stylesheets.
 */
export default function Stats() {
  useEffect(() => {
    const before = document.title;
    const html = document.documentElement;
    const background = html.style.backgroundColor;
    document.title = STATS_TITLE;
    // No white past the page's edges when it's overscrolled.
    html.style.backgroundColor = PAGE_BACKGROUND;
    return () => {
      document.title = before;
      html.style.backgroundColor = background;
    };
  }, []);

  const { data, error, isPending, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["public-stats", STATS_EVENT_CODE],
    queryFn: ({ signal }) => fetchPublicStats(signal),
    refetchInterval: REFRESH_MS,
    // Only while the page is on screen; coming back to the tab fetches straight away.
    refetchIntervalInBackground: false,
    staleTime: REFRESH_MS / 2,
    retry: (failures, err) => !(err instanceof StatsPausedError) && failures < 1,
  });

  const paused = error instanceof StatsPausedError;
  const pill = paused ? "Paused" : error && !data ? "Offline" : "Live";

  return (
    <div className="dh-stats">
      <header className="dh-stats-top">
        <a className="dh-stats-brand" href="/" target="_top">
          <img src="/images/stats/lockup-2027.webp" alt="DataHacks 2027" width={204} height={132} />
        </a>
        <nav className="dh-stats-nav" aria-label="DataHacks">
          <a className="dh-stats-home-link" href="/" target="_top">Home</a>
          <a className="dh-stats-button primary" href={APPLY} target="_top">Apply now</a>
        </nav>
      </header>

      <main className="dh-stats-board" aria-busy={isFetching}>
        <div className="dh-stats-head">
          <div>
            <h1>
              DataHacks 2027 live stats{" "}
              <span className={pill === "Live" ? "dh-stats-live" : "dh-stats-live off"}>{pill}</span>
            </h1>
            <p className="dh-stats-intro">Hacker applications to DataHacks 2027 so far, counted as they come in.</p>
          </div>
          <div className="dh-stats-refresh">
            <button type="button" className="dh-stats-button" onClick={() => refetch()} disabled={isFetching}>
              <svg viewBox="0 0 16 16" aria-hidden="true" className={isFetching ? "spin" : undefined}>
                <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" />
              </svg>
              {isFetching ? "Refreshing…" : "Refresh"}
            </button>
            <p>
              {dataUpdatedAt > 0 && <>Last updated {formatUpdated(dataUpdatedAt)} · </>}
              refreshes every {REFRESH_MS / 1000} seconds
            </p>
          </div>
        </div>

        {isPending ? (
          <Loading />
        ) : !data || paused ? (
          <Problem paused={paused} retrying={isFetching} onRetry={() => refetch()} />
        ) : (
          <>
            {error && (
              <p className="dh-stats-stale" role="status">
                Couldn't refresh just now. These are the numbers from {formatUpdated(dataUpdatedAt)}.
              </p>
            )}
            {data.hackers === 0 ? <Empty /> : <Dashboard stats={data} />}
          </>
        )}
      </main>

      <footer className="dh-stats-foot">
        <p>
          Counts only: no names or other personal details. Any school, major, level of study, graduation year, food or
          activity with fewer than {MIN_GROUP} applicants is counted in "Other". Submitted applications only, not drafts.
        </p>
        <p>
          <a href="/" target="_top">DataHacks home</a> · <a href={APPLY} target="_top">Apply</a> · Questions? <a href="mailto:info@ds3.club">info@ds3.club</a>
        </p>
      </footer>
    </div>
  );
}

function Dashboard({ stats }: { stats: PublicStats }) {
  return (
    <>
      <section className="dh-stats-section" aria-labelledby="dh-stats-overview">
        <h2 id="dh-stats-overview">Overview</h2>
        <div className="dh-stats-cards">
          <Card featured label="Applications" value={formatCount(stats.hackers)} note="hacker applications so far" />
          <Card label="Schools" value={formatCount(stats.schools)} note={stats.schools === 1 ? "school represented" : "schools represented"} />
          <Card
            label="First-time hackers"
            value={formatPercent(stats.firstTime, stats.hackers)}
            note={`${plural(stats.firstTime, "applicant is", "applicants are")} new to hackathons`}
          />
          <Card label="Mentors & judges" value={formatCount(stats.mentorsJudges)} note="applied to mentor or judge" />
        </div>

        <p className="dh-stats-facts">
          From {plural(stats.countries, "country", "countries")} · {formatCount(stats.attendedBefore)} have been to DataHacks before
        </p>

        {stats.accounts !== null && stats.accounts > 0 && (
          <AccountsFunnel accounts={stats.accounts} hackers={stats.hackers} mentorsJudges={stats.mentorsJudges} />
        )}
      </section>

      <section className="dh-stats-section" aria-labelledby="dh-stats-growth">
        <div className="dh-stats-heading">
          <h2 id="dh-stats-growth">Applications over time</h2>
          <InfoTip label="applications over time">
            Hacker applications by day, in Pacific time. Running total adds up every application so far; Each day shows how
            many came in that day.
          </InfoTip>
        </div>
        <div className="dh-stats-panel">
          <GrowthChart perDay={stats.perDay} />
        </div>
      </section>

      <section className="dh-stats-section" aria-labelledby="dh-stats-who">
        <h2 id="dh-stats-who">Who's applying</h2>
        <div className="dh-stats-lists">
          <BarList title="Top schools" items={stats.topSchools} />
          <BarList title="Level of study" items={stats.levels} />
          <BarList title="Majors" items={stats.majors} />
          <BarList title="Graduation year" items={sortGraduationYears(stats.graduationYears)} />
        </div>
      </section>

      {stats.food !== null && stats.activities !== null && (
        <section className="dh-stats-section" aria-labelledby="dh-stats-wants">
          <div className="dh-stats-heading">
            <h2 id="dh-stats-wants">What hackers want</h2>
            <InfoTip label="what hackers want">
              From two questions on the hacker application: a food we should have and an activity we should run. Answers
              are grouped by keyword, so one answer can count toward more than one group. Groups under {MIN_GROUP}, and
              answers that don't fit a group, are counted in "Other".
            </InfoTip>
          </div>
          <div className="dh-stats-lists">
            <BarList title="Food & snacks" items={stats.food} />
            <BarList title="Activities & mini games" items={stats.activities} />
          </div>
        </section>
      )}
    </>
  );
}

function Card({ label, value, note, featured = false }: { label: string; value: string; note: string; featured?: boolean }) {
  return (
    <div className={featured ? "dh-stats-card featured" : "dh-stats-card"}>
      <p className="dh-stats-card-label">{label}</p>
      <p className="dh-stats-card-value">{value}</p>
      <p className="dh-stats-card-note">{note}</p>
    </div>
  );
}

/**
 * Accounts made this cycle, then how many hacker and mentor/judge applications came in, each as a share of
 * the accounts. The two application bars use the cards' own counts, so they always match the numbers above.
 */
function AccountsFunnel({ accounts, hackers, mentorsJudges }: { accounts: number; hackers: number; mentorsJudges: number }) {
  const id = useId();
  const rows: [string, number][] = [["Hacker applications", hackers], ["Mentor & judge applications", mentorsJudges]];
  return (
    <section className="dh-stats-panel dh-stats-list dh-stats-funnel" aria-labelledby={id}>
      <div className="dh-stats-heading small">
        <h3 id={id}>From account to application</h3>
        <InfoTip label="accounts and applications">
          Everyone who made or signed in to a DataHacks account this cycle, and how many hacker and mentor/judge
          applications came in. Test accounts aren't counted, and neither are organizers who haven't applied.
        </InfoTip>
      </div>
      <ol>
        <li>
          <span className="dh-stats-list-label">Accounts created</span>
          <span className="dh-stats-list-count">{formatCount(accounts)}</span>
          <span className="dh-stats-list-bar" aria-hidden="true"><span style={{ width: "100%" }} /></span>
        </li>
        {rows.map(([label, n]) => (
          <li key={label}>
            <span className="dh-stats-list-label">{label}</span>
            <span className="dh-stats-list-count">
              {formatCount(n)} of {formatCount(accounts)} ({formatPercent(n, accounts)})
            </span>
            <span className="dh-stats-list-bar" aria-hidden="true">
              <span style={{ width: `${Math.min(1, n / accounts) * 100}%` }} />
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * An "i" next to a heading: hover, keyboard focus or a tap shows what the section counts; Escape, a second tap
 * or a tap anywhere else hides it.
 */
function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const away = (event: globalThis.PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  return (
    <span ref={box} className={open ? "dh-stats-info open" : "dh-stats-info"}>
      <button
        type="button"
        aria-label={`About ${label}`}
        aria-describedby={id}
        // A click or tap doesn't focus it, so focus (which opens it) only comes from the keyboard and can't
        // undo the click's toggle.
        onMouseDown={event => event.preventDefault()}
        onClick={() => setOpen(o => !o)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}
      >
        i
      </button>
      <span role="tooltip" id={id}>{children}</span>
    </span>
  );
}

/**
 * A ranked list as horizontal bars, longest first; "Other" in grey. When the database names groups of 5 or more
 * inside "Other", it opens to show them, then everything else.
 */
function BarList({ title, items }: { title: string; items: Bucket[] }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  // Scaled to the biggest named group; "Other" can be bigger than all of them, so its bar stops at full.
  const max = Math.max(1, ...items.filter(item => item.label !== "Other").map(item => item.count));
  return (
    <section className="dh-stats-panel dh-stats-list" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {items.length === 0 ? (
        <p className="dh-stats-panel-note">Not enough applications yet to show this without naming groups smaller than {MIN_GROUP}.</p>
      ) : (
        <ol>
          {items.map(item => {
            const more = item.label === "Other" && item.more?.length ? item.more : null;
            const row = (b: Bucket, className: string | undefined, label: ReactNode = b.label) => (
              <li key={`${className ?? ""}:${b.label}`} className={className}>
                <span className="dh-stats-list-label">{label}</span>
                <span className="dh-stats-list-count">{formatCount(b.count)}</span>
                <span className="dh-stats-list-bar" aria-hidden="true">
                  <span style={{ width: `${Math.min(1, b.count / max) * 100}%` }} />
                </span>
              </li>
            );
            if (!more) return row(item, item.label === "Other" ? "other" : undefined);
            return (
              <Fragment key="Other">
                {row(item, "other", (
                  <button type="button" className="dh-stats-more" aria-expanded={open} onClick={() => setOpen(o => !o)}>
                    Other <span>{open ? "· hide" : `· show ${formatCount(more.length)} more`}</span>
                  </button>
                ))}
                {open && more.map(b => row(b, "more"))}
                {open && (item.rest ?? 0) > 0 && row({ label: "Everything else", count: item.rest! }, "more rest")}
              </Fragment>
            );
          })}
        </ol>
      )}
    </section>
  );
}

const CHART_W = 600;
const CHART_H = 200;

type ChartMode = "total" | "daily";

/**
 * Applications by day, two ways: the running total as a line over a soft fill, or each day's new applications
 * as bars. Hover, touch or the arrow keys pick a day.
 */
function GrowthChart({ perDay }: { perDay: DayPoint[] }) {
  const [mode, setMode] = useState<ChartMode>("total");
  const [picked, setPicked] = useState<number | null>(null);
  if (perDay.length === 0) return null;

  const daily = mode === "daily";
  const bars = barPoints(perDay, CHART_W, CHART_H);
  const totals = chartPoints(perDay, CHART_W, CHART_H);
  const { top, points } = daily ? bars : totals;
  const last = points.length - 1;
  const active = points[picked ?? last];
  const left = (x: number) => `${(x / CHART_W) * 100}%`;
  const topPct = (y: number) => `${(y / CHART_H) * 100}%`;

  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(1, box.width)));
    // A line's days sit on the edges of their slots; bars sit in the middle of theirs.
    setPicked(daily ? Math.min(last, Math.floor(share * points.length)) : Math.round(share * last));
  };
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = picked ?? last;
    const to = event.key === "ArrowLeft" ? from - 1 : event.key === "ArrowRight" ? from + 1
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (to === null) return;
    event.preventDefault();
    setPicked(Math.min(last, Math.max(0, to)));
  };

  // Keep the label inside the chart: to one side near its edges, under the point near its top.
  const share = active.x / CHART_W;
  const anchor = share < 0.2 ? "start" : share > 0.8 ? "end" : "middle";
  const below = active.y < CHART_H * 0.3 ? " below" : "";
  const day = picked === null ? null : formatDay(active.date);

  const line = totals.points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  const area = `${line} L${totals.points[last].x.toFixed(1)} ${CHART_H} L${totals.points[0].x.toFixed(1)} ${CHART_H} Z`;

  return (
    <figure className="dh-stats-chart">
      <div className="dh-stats-toggle" role="group" aria-label="Chart shows">
        {([["total", "Running total"], ["daily", "Each day"]] as const).map(([value, label]) => (
          <button key={value} type="button" aria-pressed={mode === value} onClick={() => { setMode(value); setPicked(null); }}>
            {label}
          </button>
        ))}
      </div>
      <div
        className="dh-stats-plot"
        tabIndex={0}
        role="group"
        aria-label={daily
          ? `New applications each day. ${formatDay(active.date)}: ${formatCount(active.count)}. Use the arrow keys to pick a day.`
          : `Running total by day. ${formatDay(active.date)}: ${formatCount(active.total)} applications. Use the arrow keys to pick a day.`}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setPicked(null)}
        onKeyDown={step}
        onBlur={() => setPicked(null)}
      >
        <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" aria-hidden="true">
          {[0, 0.5, 1].map(f => (
            <line key={f} className="grid" x1="0" x2={CHART_W} y1={CHART_H * f} y2={CHART_H * f} vectorEffect="non-scaling-stroke" />
          ))}
          {daily ? (
            bars.points.map((p, i) => (
              <rect
                key={p.date}
                className={i === (picked ?? last) ? "bar active" : "bar"}
                x={p.x - p.width / 2}
                y={p.y}
                width={p.width}
                height={CHART_H - p.y}
              />
            ))
          ) : (
            <>
              <path className="area" d={area} />
              <path className="line" d={line} vectorEffect="non-scaling-stroke" />
            </>
          )}
        </svg>
        <span className="dh-stats-axis" style={{ top: 0 }}>{formatCount(top)}</span>
        <span className="dh-stats-axis" style={{ top: "50%" }}>{formatCount(top / 2)}</span>
        {!daily && picked !== null && <span className="dh-stats-crosshair" style={{ left: left(active.x) }} aria-hidden="true" />}
        {!daily && <span className="dh-stats-dot" style={{ left: left(active.x), top: topPct(active.y) }} aria-hidden="true" />}
        <span className={`dh-stats-tip ${anchor}${below}`} style={{ left: left(active.x), top: topPct(active.y) }} aria-hidden="true">
          {daily ? (
            <><strong>{formatCount(active.count)}</strong> {day === null ? "today" : `on ${day}`}</>
          ) : (
            <>
              <strong>{formatCount(active.total)}</strong> {day === null ? "so far" : `by ${day}`}
              {day !== null && active.count > 0 && <> · +{formatCount(active.count)} that day</>}
            </>
          )}
        </span>
      </div>
      <div className="dh-stats-x" aria-hidden="true">
        <span>{formatDay(perDay[0].date)}</span>
        {perDay.length > 2 && <span>{formatDay(perDay[Math.floor(last / 2)].date)}</span>}
        {perDay.length > 1 && <span>{formatDay(perDay[last].date)}</span>}
      </div>
      <table className="dh-stats-sr">
        <caption>Hacker applications by day</caption>
        <thead><tr><th scope="col">Day</th><th scope="col">New</th><th scope="col">Running total</th></tr></thead>
        <tbody>
          {perDay.map(d => (
            <tr key={d.date}><th scope="row">{formatDay(d.date)}</th><td>{d.count}</td><td>{d.total}</td></tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

function Empty() {
  return (
    <section className="dh-stats-panel dh-stats-message">
      <h2>Applications just opened</h2>
      <p>No hacker applications yet, so be one of the first. This page fills in as applications come in.</p>
      <div className="dh-stats-actions">
        <a className="dh-stats-button primary" href={APPLY} target="_top">Apply now</a>
      </div>
    </section>
  );
}

function Problem({ paused, retrying, onRetry }: { paused: boolean; retrying: boolean; onRetry: () => void }) {
  return paused ? (
    <section className="dh-stats-panel dh-stats-message">
      <h2>Live stats are paused</h2>
      <p>The DataHacks team has turned this page's numbers off for now. Check back soon.</p>
      <div className="dh-stats-actions">
        <a className="dh-stats-button primary" href={APPLY} target="_top">Apply now</a>
        <a className="dh-stats-button" href="/" target="_top">DataHacks home</a>
      </div>
    </section>
  ) : (
    <section className="dh-stats-panel dh-stats-message">
      <h2>Couldn't load the stats</h2>
      <p>We couldn't reach our database just now. Check your connection and try again.</p>
      <div className="dh-stats-actions">
        <button type="button" className="dh-stats-button primary" onClick={onRetry} disabled={retrying}>
          {retrying ? "Trying again…" : "Try again"}
        </button>
        <a className="dh-stats-button" href="/" target="_top">DataHacks home</a>
      </div>
    </section>
  );
}

function Loading() {
  return (
    <div className="dh-stats-loading">
      <p className="dh-stats-panel-note">Loading the latest numbers…</p>
      <div className="dh-stats-cards" aria-hidden="true">
        {[0, 1, 2, 3].map(i => <div key={i} className={i === 0 ? "dh-stats-card featured skeleton" : "dh-stats-card skeleton"} />)}
      </div>
    </div>
  );
}
