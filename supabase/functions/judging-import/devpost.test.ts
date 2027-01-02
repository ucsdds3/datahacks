import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cleanDescription, easternToIso, hardwareColumn, normalizeTrack, parseCsv, parseDevpostCsv, prizeChallenges, trackColumns, trackKeyFor, trackName, yesNo,
  type ImportRow,
} from "./devpost.ts";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
const sample = fixture("devpost_dh27_sample.csv");
const full = fixture("devpost_dh27_full.csv");

/** A small export: header plus rows, quoted the way Devpost quotes. */
function csv(rows: Record<string, string>[], extra: string[] = []): string {
  const cols = [
    "Project Title", "Submission Url", "Project Status", "Which Track Are You Submitting To?", ...extra,
  ];
  const q = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [cols, ...rows.map((r) => cols.map((c) => r[c] ?? ""))].map((r) => r.map(q).join(",")).join("\r\n") + "\r\n";
}
const row = (title: string, track: string, over: Record<string, string> = {}) => ({
  "Project Title": title,
  "Submission Url": `https://dh27-sample.devpost.test/submissions/1-${title.toLowerCase().replace(/\W+/g, "-")}`,
  "Project Status": "Submitted (Gallery/Visible)",
  "Which Track Are You Submitting To?": track,
  ...over,
});

const byTitle = (projects: ImportRow[], title: string) => {
  const p = projects.find((x) => x.title === title);
  if (!p) throw new Error(`no project titled ${title}`);
  return p;
};
const codes = (problems: { row: number; code: string }[]) => problems.map((p) => `${p.row}:${p.code}`);

describe("parseCsv", () => {
  it("reads quoted cells, escaped quotes, newlines in quotes and CRLF", () => {
    const text = 'a,b,c\r\n"x, y","say ""hi""","line 1\r\nline 2\nline 3"\r\nplain,,end\r\n';
    expect(parseCsv(text)).toEqual([
      ["a", "b", "c"],
      ["x, y", 'say "hi"', "line 1\r\nline 2\nline 3"],
      ["plain", "", "end"],
    ]);
  });

  it("drops a leading BOM and reads a last line with no newline", () => {
    expect(parseCsv("\ufeffh1,h2\nv1,v2")).toEqual([["h1", "h2"], ["v1", "v2"]]);
  });

  it("accepts LF and bare CR line endings", () => {
    expect(parseCsv("a\nb\rc")).toEqual([["a"], ["b"], ["c"]]);
  });

  it("keeps an empty quoted cell and a trailing empty cell", () => {
    expect(parseCsv('"",x,\n')).toEqual([["", "x", ""]]);
  });
});

describe("the sample export", () => {
  const out = parseDevpostCsv(sample);

  it("counts rows by status and skips the blank record", () => {
    expect(out.summary).toEqual({ rows: 29, submitted: 25, hidden: 1, drafts: 2 });
  });

  it("imports every clean submitted row and nothing else", () => {
    // 18 clean rows plus 3 whose track isn't a DH27 track: those become tracks of their own.
    expect(out.projects).toHaveLength(21);
    expect(out.projects.map((p) => p.title)).not.toContain("Hidden Gem");
    expect(out.projects.map((p) => p.title)).not.toContain("Untitled");
    expect(out.projects.map((p) => p.title)).not.toContain("Withdrawn Thing");
  });

  it("reports each problem with its data row, and blocks", () => {
    expect(codes(out.problems)).toEqual([
      "14:unknown_status",
      "10:missing_track",
      "16:duplicate_url",
      "19:missing_title",
      "20:missing_url",
      "0:new_track",
      "0:new_track",
      "0:new_track",
    ]);
    expect(out.blocked).toBe(true);
    const blocking = out.problems.filter((p) => p.blocking).map((p) => p.code);
    expect(blocking.sort()).toEqual(["missing_title", "missing_track", "missing_url"]);
    expect(out.problems.filter((p) => p.code === "new_track").map((p) => p.message)).toEqual([
      expect.stringContaining('"AI/ML"'),
      expect.stringContaining('"Machine Learning & Bio-AI"'),
      expect.stringContaining('"Mechanical Design & Biotechnology"'),
    ]);
  });

  it("counts projects per track: the event's tracks in floor order, then new ones", () => {
    expect(out.byTrack).toEqual({
      social_good: 4, biotech_life_sciences: 4, defense_cybersecurity: 3, finance: 4, entertainment: 3,
      ai_and_ml: 1, machine_learning_and_bio_ai: 1, mechanical_design_and_biotechnology: 1,
    });
    expect(out.tracks.map((t) => [t.key, t.new])).toEqual([
      ["social_good", false], ["biotech_life_sciences", false], ["defense_cybersecurity", false],
      ["finance", false], ["entertainment", false],
      ["ai_and_ml", true], ["machine_learning_and_bio_ai", true], ["mechanical_design_and_biotechnology", true],
    ]);
    expect(out.tracks.find((t) => t.key === "ai_and_ml")).toEqual({ key: "ai_and_ml", name: "AI/ML", projects: 1, new: true });
  });

  it("maps a full row to the judging_import_projects shape", () => {
    expect(byTitle(out.projects, "Food Bank Router")).toEqual({
      devpost_url: "https://dh27-sample.devpost.test/submissions/900001-food-bank-router",
      title: "Food Bank Router",
      track: "social_good",
      track_name: "Social Good",
      table_number: null,
      description:
        "## Inspiration\n\nFood banks run out of the wrong things.\n\n## What it does\n\nIt routes donations to the pantry that needs them.",
      video_url: "https://youtu.be/FAKEvid0001",
      repo_url: "https://github.com/dh27-sample/food-bank-router",
      try_it_url: "https://github.com/dh27-sample/food-bank-router",
      challenges: ["Saltmarsh: Best Sustainability Hack"],
      team_size: 3,
      hardware: null,
      submitted_at: "2027-01-17T14:17:48-05:00",
    });
  });
});

describe("status", () => {
  it("includes any Submitted status that isn't hidden", () => {
    const out = parseDevpostCsv(csv([
      row("Visible", "Finance"),
      row("Plain", "Finance", { "Project Status": "Submitted" }),
      row("Lower", "Finance", { "Project Status": "submitted (gallery/visible)" }),
    ]));
    expect(out.projects.map((p) => p.title)).toEqual(["Visible", "Plain", "Lower"]);
    expect(out.summary.submitted).toBe(3);
  });

  it("counts Submitted (Hidden) and skips it", () => {
    const out = parseDevpostCsv(csv([row("Hid", "Finance", { "Project Status": "Submitted (Hidden)" })]));
    expect(out.projects).toEqual([]);
    expect(out.summary.hidden).toBe(1);
    expect(out.problems).toEqual([]);
  });

  it("counts drafts and skips them, even with no title, url or track", () => {
    const out = parseDevpostCsv(csv([{ "Project Title": "Untitled", "Project Status": "Draft" }]));
    expect(out.projects).toEqual([]);
    expect(out.summary.drafts).toBe(1);
    expect(out.problems).toEqual([]);
  });

  it("skips any other status with a warning that doesn't block", () => {
    const out = parseDevpostCsv(csv([row("Gone", "Finance", { "Project Status": "Withdrawn" })]));
    expect(out.projects).toEqual([]);
    expect(out.problems).toMatchObject([{ row: 1, title: "Gone", code: "unknown_status", blocking: false }]);
    expect(out.blocked).toBe(false);
  });
});

describe("tracks", () => {
  it("maps names, keys, case, spacing, and & / and / slash to the track keys", () => {
    const cases: [string, string][] = [
      ["Social Good", "social_good"],
      ["social_good", "social_good"],
      ["Biotech & Life Sciences", "biotech_life_sciences"],
      ["Biotech and Life Sciences", "biotech_life_sciences"],
      ["Biotech / Life Sciences", "biotech_life_sciences"],
      ["  defense &  CYBERSECURITY ", "defense_cybersecurity"],
      ["Defense and Cyber Security", "defense_cybersecurity"],
      ["FINANCE", "finance"],
      ["Entertainment", "entertainment"],
    ];
    for (const [name, key] of cases) expect(normalizeTrack(name), name).toBe(key);
  });

  it("refuses the 2026 tracks and other near misses", () => {
    for (const name of [
      "AI/ML", "Machine Learning & Bio-AI", "Data Analytics", "Cloud Development", "Hardware & IoT",
      "Mechanical Design & Biotechnology", "Economics", "Energy", "Social Good & Wellbeing", "sponsor_challenge", "",
    ]) {
      expect(normalizeTrack(name), name).toBeNull();
    }
  });

  it("reads tracks in the sample, including the drifted slash spelling", () => {
    const out = parseDevpostCsv(sample);
    expect(byTitle(out.projects, "Gene Panel Explorer").track).toBe("biotech_life_sciences");
    expect(byTitle(out.projects, "Phish Net").track).toBe("defense_cybersecurity");
    expect(byTitle(out.projects, "Ledger Lens").track).toBe("finance");
    expect(byTitle(out.projects, "Cell Count Cam").track).toBe("biotech_life_sciences");
    expect(byTitle(out.projects, "Crlf Story").track).toBe("biotech_life_sciences");
  });

  it("falls back to Track (Judging Category) when the track question is blank", () => {
    expect(byTitle(parseDevpostCsv(sample).projects, "Rent Radar").track).toBe("finance");
    const onlyCategory = "Project Title,Submission Url,Project Status,Track (Judging Category)\r\n"
      + "Cat,https://dh27-sample.devpost.test/submissions/1-cat,Submitted (Gallery/Visible),Entertainment\r\n";
    expect(parseDevpostCsv(onlyCategory).projects.map((p) => p.track)).toEqual(["entertainment"]);
  });

  it("makes a track it hasn't seen into a new track, with a warning that doesn't block", () => {
    const out = parseDevpostCsv(csv([row("Old", "AI/ML"), row("Older", "ai / ml")]));
    expect(out.projects.map((p) => [p.track, p.track_name])).toEqual([["ai_and_ml", "AI/ML"], ["ai_and_ml", "AI/ML"]]);
    expect(out.problems).toEqual([
      { row: 0, title: "", code: "new_track", message: expect.stringContaining('"AI/ML"'), blocking: false },
    ]);
    expect(out.blocked).toBe(false);
  });

  it("doesn't warn about a track the event already has", () => {
    const out = parseDevpostCsv(csv([row("Old", "AI/ML")]), { knownTracks: [{ key: "ai_and_ml", name: "AI / ML" }] });
    expect(out.projects[0].track).toBe("ai_and_ml");
    expect(out.projects[0].track_name).toBe("AI / ML");
    expect(out.problems).toEqual([]);
  });

  it("blocks on a missing track", () => {
    const out = parseDevpostCsv(csv([row("None", "")]));
    expect(out.problems).toMatchObject([{ row: 1, title: "None", code: "missing_track", blocking: true }]);
    expect(out.blocked).toBe(true);
  });

  it("uses an organizer's override by title, and it unblocks", () => {
    const out = parseDevpostCsv(sample, {
      trackOverrides: {
        "Mislabeled Model": "biotech_life_sciences",
        "Old Track Project": "finance",
        "Trackless Wonder": "Social Good",
        "Mech Bio Legacy": "entertainment",
      },
    });
    expect(byTitle(out.projects, "Mislabeled Model").track).toBe("biotech_life_sciences");
    expect(byTitle(out.projects, "Old Track Project").track).toBe("finance");
    expect(byTitle(out.projects, "Trackless Wonder").track).toBe("social_good");
    expect(byTitle(out.projects, "Mech Bio Legacy").track).toBe("entertainment");
    expect(out.problems.filter((p) => p.code.endsWith("_track"))).toEqual([]);
  });

  it("lets an override replace a valid track too", () => {
    const out = parseDevpostCsv(csv([row("Ledger", "Finance")]), { trackOverrides: { Ledger: "entertainment" } });
    expect(out.projects[0].track).toBe("entertainment");
  });

  it("takes an override by Submission Url, for two projects with the same title", () => {
    const out = parseDevpostCsv(
      csv([
        row("Twin", "AI/ML", { "Submission Url": "https://dh27-sample.devpost.test/submissions/1-twin" }),
        row("Twin", "AI/ML", { "Submission Url": "https://dh27-sample.devpost.test/submissions/2-twin" }),
      ]),
      {
        trackOverrides: {
          Twin: "finance",
          "https://dh27-sample.devpost.test/submissions/2-twin": "social_good",
        },
      },
    );
    expect(out.projects.map((p) => p.track)).toEqual(["finance", "social_good"]);
    expect(out.blocked).toBe(false);
  });

  it("still blocks when the override isn't a track", () => {
    const out = parseDevpostCsv(csv([row("Old", "AI/ML")]), { trackOverrides: { Old: "AI/ML" } });
    expect(out.problems).toMatchObject([{ code: "unknown_track", blocking: true }]);
    expect(out.projects).toEqual([]);
  });

  it("names tracks for display", () => {
    expect(trackName("biotech_life_sciences")).toBe("Biotech & Life Sciences");
  });
});

describe("challenges", () => {
  it("splits Opt-In Prizes on commas, trimmed, empties dropped, places dropped", () => {
    const out = parseDevpostCsv(sample);
    expect(byTitle(out.projects, "Odd Links").challenges).toEqual([
      "Halyard: Best Beginner Team",
      "Data Science Student Society: Best Solo Hack",
    ]);
    expect(byTitle(out.projects, "Blank Bits").challenges).toEqual([]);
  });

  it("drops the [Challenge] label, merges places and leaves track prizes out", () => {
    expect(prizeChallenges(
      "[Challenge] Qualcomm: Edge AI Hardware Challenge (1st place), [Challenge] Qualcomm: Edge AI Hardware Challenge (2nd place), " +
      "[Challenge] Bright Data – Best Use of Bright Data for Positive Impact – 3rd Place, [Track] Finance – 1st Place, Data Analytics track",
    )).toEqual([
      "Qualcomm: Edge AI Hardware Challenge",
      "Bright Data – Best Use of Bright Data for Positive Impact",
    ]);
    expect(prizeChallenges("")).toEqual([]);
    expect(prizeChallenges(undefined)).toEqual([]);
  });

  it("reads a [Track] prize as the track when no question names one", () => {
    const head = ["Project Title", "Submission Url", "Project Status", "Opt-In Prizes"];
    const text = [head, ["Kappa", "https://dh27-sample.devpost.test/submissions/1-k", "Submitted (Gallery/Visible)",
      "[Challenge] Solari: Best Use of Solari (1st place), [Track] Defense & Cybersecurity – 2nd Place"]]
      .map((r) => r.map((c) => `"${c}"`).join(",")).join("\n");
    const p = parseDevpostCsv(text).projects[0];
    expect(p.track).toBe("defense_cybersecurity");
    expect(p.challenges).toEqual(["Solari: Best Use of Solari"]);
  });
});

describe("links", () => {
  const out = parseDevpostCsv(sample);

  it("takes the repo from Public Git Hub Repository Link and the video from Video Demo Link", () => {
    const p = byTitle(out.projects, "Phish Net");
    expect(p.repo_url).toBe("https://github.com/dh27-sample/phish-net");
    expect(p.video_url).toBe("https://youtu.be/FAKEvid0003");
  });

  it("takes the first URL in Try it out Links", () => {
    expect(byTitle(out.projects, "Odd Links").try_it_url).toBe("https://odd-links.example.com/demo");
  });

  it("leaves blank and N/A links null", () => {
    const p = byTitle(out.projects, "Blank Bits");
    expect([p.repo_url, p.video_url, p.try_it_url]).toEqual([null, null, null]);
  });
});

describe("description", () => {
  it("drops Devpost's empty template headings and keeps the ones with text", () => {
    const out = parseDevpostCsv(sample);
    expect(byTitle(out.projects, "Mixed Headings").description).toBe(
      "## Inspiration\n\nWe saw a gap.\n\n## Demo\n\n## How we built it\n\nPython and duct tape.",
    );
  });

  it("is null when only the template is there", () => {
    expect(byTitle(parseDevpostCsv(sample).projects, "Template Only").description).toBeNull();
  });

  it("turns CRLF inside the text into LF", () => {
    expect(byTitle(parseDevpostCsv(sample).projects, "Crlf Story").description).toBe("## Inspiration\n\nLine one.\nLine two.");
  });

  it("matches curly apostrophes and any title in What's next for", () => {
    expect(cleanDescription("Intro\n\n## Accomplishments that we’re proud of\n\n## What’s next for X, Y & Z\n\n")).toBe("Intro");
    expect(cleanDescription("## What’s next for X\n\nMore data.")).toBe("## What’s next for X\n\nMore data.");
    expect(cleanDescription("")).toBeNull();
  });
});

describe("team size", () => {
  it("is Additional Team Member Count + 1, null when blank", () => {
    const out = parseDevpostCsv(sample);
    expect(byTitle(out.projects, "Food Bank Router").team_size).toBe(3);
    expect(byTitle(out.projects, "Gene Panel Explorer").team_size).toBe(2);
    expect(byTitle(out.projects, "Blank Bits").team_size).toBeNull();
  });
});

describe("submitted at", () => {
  it("reads US Eastern MM/DD/YYYY HH:MM:SS as ISO with -05:00 in January", () => {
    expect(easternToIso("01/17/2027 14:17:48")).toBe("2027-01-17T14:17:48-05:00");
    expect(easternToIso("1/7/2027 09:05")).toBe("2027-01-07T09:05:00-05:00");
    expect(new Date(easternToIso("01/17/2027 14:17:48")!).toISOString()).toBe("2027-01-17T19:17:48.000Z");
  });

  it("uses -04:00 during daylight time", () => {
    expect(easternToIso("07/18/2026 10:00:00")).toBe("2026-07-18T10:00:00-04:00");
    expect(easternToIso("03/14/2027 01:59:59")).toBe("2027-03-14T01:59:59-05:00");
    expect(easternToIso("03/14/2027 03:00:00")).toBe("2027-03-14T03:00:00-04:00");
    expect(easternToIso("11/07/2027 02:00:00")).toBe("2027-11-07T02:00:00-05:00");
  });

  it("is null when blank or invalid", () => {
    for (const v of ["", "  ", "13/45/2027 25:00:00", "02/30/2027 10:00:00", "2027-01-17 14:17:48", "soon"]) {
      expect(easternToIso(v), v).toBeNull();
    }
    const out = parseDevpostCsv(sample);
    expect(byTitle(out.projects, "Blank Bits").submitted_at).toBeNull();
    expect(byTitle(out.projects, "Bad Clock").submitted_at).toBeNull();
    expect(byTitle(out.projects, "Summer Rehearsal").submitted_at).toBe("2026-07-18T10:00:00-04:00");
  });
});

describe("submission url", () => {
  it("blocks when a submitted row has none", () => {
    const out = parseDevpostCsv(csv([row("Nowhere", "Finance", { "Submission Url": "" })]));
    expect(out.problems).toMatchObject([{ row: 1, title: "Nowhere", code: "missing_url", blocking: true }]);
    expect(out.projects).toEqual([]);
  });

  it("keeps the last of two rows with the same url, with a warning that doesn't block", () => {
    const url = "https://dh27-sample.devpost.test/submissions/7-same";
    const out = parseDevpostCsv(csv([
      row("First", "Finance", { "Submission Url": url }),
      row("Other", "Finance"),
      row("Second", "Entertainment", { "Submission Url": url }),
    ]));
    expect(out.projects.map((p) => p.title)).toEqual(["Other", "Second"]);
    expect(out.problems).toEqual([
      { row: 1, title: "First", code: "duplicate_url", message: expect.stringContaining("row 3"), blocking: false },
    ]);
    expect(out.blocked).toBe(false);
    expect(out.byTrack.finance).toBe(1);
  });

  it("keeps the last duplicate in the sample", () => {
    const out = parseDevpostCsv(sample);
    expect(out.projects.find((p) => p.title === "Dup Project v1")).toBeUndefined();
    expect(byTitle(out.projects, "Dup Project v2").track).toBe("defense_cybersecurity");
  });
});

describe("titles", () => {
  it("trims titles and keeps quotes and commas", () => {
    const out = parseDevpostCsv(sample);
    expect(byTitle(out.projects, "Padded Title").title).toBe("Padded Title");
    expect(byTitle(out.projects, 'The "Best", Project').track).toBe("entertainment");
  });

  it("blocks on an empty title", () => {
    const out = parseDevpostCsv(csv([row("   ", "Finance")]));
    expect(out.problems).toMatchObject([{ row: 1, title: "", code: "missing_title", blocking: true }]);
    expect(out.projects).toEqual([]);
  });
});

describe("broken files", () => {
  it("blocks when a required column is missing", () => {
    const out = parseDevpostCsv("Name,Email\r\nAda,ada@example.com\r\n");
    expect(out.problems.map((p) => [p.row, p.code])).toEqual([
      [0, "missing_column"], [0, "missing_column"], [0, "missing_column"],
    ]);
    expect(out.blocked).toBe(true);
    expect(out.projects).toEqual([]);
  });

  it("blocks on a quote that never closes", () => {
    const text = csv([row("Fine", "Finance")]) + 'Cut,"https://dh27-sample.devpost.test/submissions/9-cut,Submitted';
    const out = parseDevpostCsv(text);
    expect(out.problems.map((p) => p.code)).toContain("bad_csv");
    expect(out.blocked).toBe(true);
  });

  it("handles an empty file", () => {
    const out = parseDevpostCsv("");
    expect(out.summary.rows).toBe(0);
    expect(out.blocked).toBe(true);
  });
});

describe("the full fake DH27 export", () => {
  const out = parseDevpostCsv(full);

  it("has 192 projects, 2 hidden, 16 drafts and no problems", () => {
    expect(out.projects).toHaveLength(192);
    expect(out.summary).toEqual({ rows: 210, submitted: 192, hidden: 2, drafts: 16 });
    expect(out.problems).toEqual([]);
    expect(out.blocked).toBe(false);
  });

  it("puts every project in a track", () => {
    expect(Object.values(out.byTrack).reduce((a, b) => a + b, 0)).toBe(192);
    expect(out.byTrack).toEqual({
      social_good: 37, biotech_life_sciences: 39, defense_cybersecurity: 39, finance: 38, entertainment: 39,
    });
  });

  it("fills every field the way the RPC expects", () => {
    const urls = new Set(out.projects.map((p) => p.devpost_url));
    expect(urls.size).toBe(192);
    for (const p of out.projects) {
      expect(p.title).toBe(p.title.trim());
      expect(p.title).not.toBe("");
      expect(p.submitted_at).toMatch(/^2027-01-17T\d\d:\d\d:\d\d-05:00$/);
      expect(p.team_size).toBeGreaterThanOrEqual(1);
      expect(p.team_size).toBeLessThanOrEqual(4);
      expect(p.video_url).toMatch(/^https:\/\//);
      expect(p.description ?? "").not.toMatch(/^## Inspiration\n\n## What it does/);
    }
  });

  it("strips the empty template from the rows that start with it", () => {
    const raw = parseCsv(full);
    const about = raw[0].indexOf("About The Project");
    const templated = raw.slice(1).filter((r) => r[about].startsWith("## Inspiration\n\n## What it does\n\n")).length;
    expect(templated).toBeGreaterThan(0);
  });
});

describe("tracks from what teams ticked (2026's export)", () => {
  // 2026 asked for a first and a second track, listed tracks among the opt-in
  // prizes, and had a Table Number column. Shape only; the rows are made up.
  const cols = [
    "Project Title", "Submission Url", "Project Status", "Opt-In Prizes", "Table Number",
    "What's The First Track You'd Like To Submit To?", "What's The Second Track You'd Like To Submit To?",
    "Which Sponsor Challenges Are You Submitting To?",
  ];
  const q = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const make = (rows: string[][]) => [cols, ...rows].map((r) => r.map(q).join(",")).join("\r\n") + "\r\n";
  const url = (n: number) => `https://dh26-shape.devpost.test/submissions/${n}-p`;
  const S = "Submitted (Gallery/Visible)";
  const text = make([
    ["Alpha", url(1), S, "AI/ML track", "12", "AI/ML", "Cloud", "Best Use of Scripps Data"],
    ["Beta", url(2), S, "", "", "Hardware & IoT", "", ""],
    ["Gamma", url(3), S, "", "7", "", "Hardware + IoT", ""],
    ["Delta", url(4), S, "Data Analytics track, Challenge: Something", "", "", "", ""],
    ["Epsilon", url(5), S, "", "", "AI/ML", "", ""],
    ["Zeta", url(6), S, "", "", "", "", "Best Use of Scripps Data"],
  ]);
  const out = parseDevpostCsv(text, { knownTracks: [] });

  it("finds the track columns by name, ignoring sponsor challenges", () => {
    expect(trackColumns(cols)).toEqual({
      primary: ["What's The First Track You'd Like To Submit To?"],
      secondary: ["What's The Second Track You'd Like To Submit To?"],
    });
  });

  it("takes the first track, then the second, then a track among the opt-in prizes", () => {
    const t = Object.fromEntries(out.projects.map((p) => [p.title, p.track]));
    expect(t).toEqual({
      Alpha: "ai_and_ml", Beta: "hardware_and_iot", Gamma: "hardware_and_iot", Delta: "data_analytics", Epsilon: "ai_and_ml",
    });
  });

  it("blocks a project with no track anywhere", () => {
    expect(out.problems.filter((p) => p.blocking)).toMatchObject([{ title: "Zeta", code: "missing_track" }]);
  });

  it("lists the tracks biggest first, named by their most common spelling", () => {
    expect(out.tracks).toEqual([
      { key: "ai_and_ml", name: "AI/ML", projects: 2, new: true },
      { key: "hardware_and_iot", name: "Hardware & IoT", projects: 2, new: true },
      { key: "data_analytics", name: "Data Analytics", projects: 1, new: true },
    ]);
  });

  it("keeps a filled Table Number", () => {
    const tables = Object.fromEntries(out.projects.map((p) => [p.title, p.table_number]));
    expect(tables).toMatchObject({ Alpha: "12", Beta: null, Gamma: "7" });
  });

  it("lets an override pick a track another team in the file ticked", () => {
    const fixed = parseDevpostCsv(text, { knownTracks: [], trackOverrides: { Zeta: "Data Analytics" } });
    expect(fixed.blocked).toBe(false);
    expect(fixed.projects.find((p) => p.title === "Zeta")?.track).toBe("data_analytics");
  });

  it("keys any name, keeping DH27 spellings on their DH27 keys", () => {
    expect(trackKeyFor("Biotech / Life Sciences")).toBe("biotech_life_sciences");
    expect(trackKeyFor("UI/UX Design + Web Development")).toBe("ui_and_ux_design_and_web_development");
    expect(trackKeyFor("  ")).toBeNull();
    expect(trackKeyFor("!!!")).toBeNull();
  });
});

describe("the hardware question", () => {
  const head = ["Project Title", "Submission Url", "Project Status", "Which Track Are You Submitting To?",
    "Does Your Project Include Hardware You Need To Set Up At Your Table?", "Additional Team Member Count"];
  const csvOf = (rows: string[][]) => [head, ...rows].map((r) => r.map((c) => `"${c}"`).join(",")).join("\n");

  it("finds the column by what it asks, not by a track or prize header", () => {
    expect(hardwareColumn(head)).toBe("Does Your Project Include Hardware You Need To Set Up At Your Table?");
    expect(hardwareColumn(["What's The First Track You'd Like To Submit To?", "Opt-In Prizes", "Best Hardware Hack Prize"])).toBeNull();
    expect(hardwareColumn(["Project Title"])).toBeNull();
  });

  it("reads Yes/No and leaves anything else unknown", () => {
    expect([yesNo("Yes"), yesNo("yes, a robot arm"), yesNo("No"), yesNo(" no "), yesNo(""), yesNo("Maybe"), yesNo(undefined)])
      .toEqual([true, true, false, false, null, null, null]);
  });

  it("puts each team's answer on its project", () => {
    const out = parseDevpostCsv(csvOf([
      ["Arm Bot", "https://devpost.example.com/software/arm-bot", "Submitted", "Finance", "Yes", "3"],
      ["Chart Thing", "https://devpost.example.com/software/chart-thing", "Submitted", "Finance", "No", "1"],
      ["Quiet One", "https://devpost.example.com/software/quiet-one", "Submitted", "Finance", "", "0"],
    ]));
    expect(out.projects.map((p) => [p.title, p.hardware, p.team_size])).toEqual([
      ["Arm Bot", true, 4], ["Chart Thing", false, 2], ["Quiet One", null, 1],
    ]);
  });

  it("is null for every project when the export doesn't ask", () => {
    const out = parseDevpostCsv([head.filter((h) => !/hardware/i.test(h)),
      ["Plain", "https://devpost.example.com/software/plain", "Submitted", "Finance", "1"]]
      .map((r) => r.map((c) => `"${c}"`).join(",")).join("\n"));
    expect(out.projects[0].hardware).toBeNull();
  });
});
