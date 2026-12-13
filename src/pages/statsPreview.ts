import { StatsPausedError, type Bucket, type PublicStats } from "./statsData";

/**
 * `npm run dev` with `?preview`: made-up numbers for the live stats page, so it
 * can be looked at without a database. Each refresh adds an application or two,
 * so the refresh can be seen working. Other modes act out the page's states:
 *   ?preview=empty    no applications yet
 *   ?preview=error    the request fails
 *   ?preview=paused   the event's stats are switched off (stats_public = false)
 *   ?preview=slow     takes 3 seconds, to see the loading state
 * Only loaded in development (statsData.fetchPublicStats); never in a build.
 */

const DAILY = [64, 41, 23, 29, 18, 33, 21, 26, 12];

let arrivals = 0;

/** Today's date in Pacific time, as the database gives it ("2026-11-09"). */
const pacificToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());

const daysBefore = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
};

/**
 * Shares of `total` for the named groups, the rest in "Other" (as the database folds groups under 5). Past `top`,
 * named groups go into Other too, listed in its `more`, as the database sends them.
 */
const split = (total: number, shares: [string, number][], top = Infinity): Bucket[] => {
  const named = shares.map(([label, share]) => ({ label, count: Math.round(total * share) })).filter(b => b.count >= 5);
  const shown = named.slice(0, top);
  const more = named.slice(top);
  const other = total - shown.reduce((sum, b) => sum + b.count, 0);
  if (other < 5) return shown;
  const rest = other - more.reduce((sum, b) => sum + b.count, 0);
  return [...shown, more.length ? { label: "Other", count: other, more, rest } : { label: "Other", count: other }];
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function previewStats(mode: string): Promise<PublicStats> {
  await sleep(mode === "slow" ? 3000 : 250);
  if (mode === "error") throw new Error("Preview: the stats request failed.");
  if (mode === "paused") throw new StatsPausedError();
  if (mode === "empty") {
    return {
      hackers: 0, schools: 0, firstTime: 0, attendedBefore: 0, countries: 0, mentorsJudges: 2, accounts: 9, accountsSubmitted: 2,
      topSchools: [], levels: [], majors: [], graduationYears: [], food: [], activities: [],
      perDay: [{ date: pacificToday(), count: 0, total: 0 }],
    };
  }

  arrivals += 1 + Math.floor(Math.random() * 2);
  const today = pacificToday();
  const counts = DAILY.map((n, i) => (i === DAILY.length - 1 ? n + arrivals : n));
  let total = 0;
  const perDay = counts.map((count, i) => {
    total += count;
    return { date: daysBefore(today, counts.length - 1 - i), count, total };
  });
  const hackers = total;
  // Most mentors and judges apply from an account; some accounts only have a draft, or nothing yet.
  const accountsSubmitted = hackers + 31;

  return {
    hackers,
    schools: 41,
    firstTime: Math.round(hackers * 0.46),
    attendedBefore: Math.round(hackers * 0.18),
    countries: 6,
    mentorsJudges: 37,
    accounts: accountsSubmitted + Math.round(hackers * 0.38) + arrivals,
    accountsSubmitted,
    topSchools: split(hackers, [
      ["University of California, San Diego", 0.52],
      ["University of California, Irvine", 0.07],
      ["San Diego State University", 0.06],
      ["University of California, Los Angeles", 0.05],
      ["University of California, Berkeley", 0.04],
      ["University of Southern California", 0.03],
      ["University of California, Santa Cruz", 0.025],
      ["California Polytechnic State University, San Luis Obispo", 0.02],
    ]),
    levels: split(hackers, [
      ["Undergraduate (3+ year: bachelor's)", 0.71],
      ["Graduate (master's, doctoral)", 0.17],
      ["Undergraduate (2-year: community college, associate's)", 0.06],
    ]),
    majors: split(hackers, [
      ["Data Science", 0.31],
      ["Computer Science", 0.24],
      ["Cognitive Science", 0.08],
      ["Mathematics-Computer Science", 0.06],
      ["Mathematics", 0.05],
      ["Electrical Engineering", 0.04],
      ["Economics", 0.035],
      ["Bioengineering", 0.03],
    ], 6),
    graduationYears: split(hackers, [
      ["2026", 0.08],
      ["2027", 0.29],
      ["2028", 0.27],
      ["2029", 0.22],
      ["2030", 0.08],
      ["Already graduated", 0.03],
    ]),
    // Groups overlap (one answer can name two things), so these shares add up to more than 1.
    food: split(hackers, [
      ["Boba", 0.22], ["Tacos & burritos", 0.08], ["Chicken & wings", 0.075], ["Pizza", 0.066], ["Indian food", 0.062],
      ["Chipotle", 0.06], ["Desserts", 0.06], ["Sandwiches", 0.055], ["Poke bowls", 0.054], ["Burgers", 0.036],
    ]),
    activities: split(hackers, [
      ["Other video games", 0.16], ["Poker", 0.09], ["Run & races", 0.08], ["Smash Bros", 0.078], ["Mario Kart", 0.064],
      ["Board & card games", 0.043], ["Trivia & quizzes", 0.04], ["Karaoke", 0.034], ["Basketball", 0.025],
    ]),
    perDay,
  };
}
