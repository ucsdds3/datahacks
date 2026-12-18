import { describe, expect, it } from "vitest";
import { inAudience, type Audience } from "./blasts";
import type { ApplicantType } from "./types";

// The console's "Who" picker for a blast: who each choice reaches.
describe("inAudience", () => {
  const TYPES: ApplicantType[] = ["hacker", "mentor", "judge", "hybrid"];
  const reaches = (audience: Audience) => TYPES.filter(t => inAudience(t, audience));

  it("everyone, hackers, and mentors & judges as before", () => {
    expect(reaches("all")).toEqual(["hacker", "mentor", "judge", "hybrid"]);
    expect(reaches("hacker")).toEqual(["hacker"]);
    expect(reaches("staff")).toEqual(["mentor", "judge", "hybrid"]);
  });

  it("judges and mentors each take in mentor-and-judges", () => {
    expect(reaches("judge")).toEqual(["judge", "hybrid"]);
    expect(reaches("mentor")).toEqual(["mentor", "hybrid"]);
  });
});
