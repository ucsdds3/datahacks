import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

// HackerApplication imports the Supabase client; formProblem doesn't talk to Supabase.
vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));

import { UNDER_18_MESSAGE, birthdateBounds } from "@/lib/applicantInput";
import { formProblem } from "./HackerApplication";
import { DateInput } from "./formFields";
import { GENDERS, GRADUATION_YEARS, HACKATHON_EXPERIENCE, HEARD_ABOUT, LEVELS_OF_STUDY, RACES } from "./formOptions";

const form = {
  first_name: "Rowan", last_name: "Example", phone: "(858) 555-0123", gender: GENDERS[0], race_ethnicity: [RACES[0]],
  birthdate: "2000-01-01", country_of_residence: "United States", city_of_residence: "San Diego",
  level_of_study: LEVELS_OF_STUDY[0], school: "UC San Diego", major: "Data Science", minor: "", graduation_year: GRADUATION_YEARS[0],
  hackathon_experience: HACKATHON_EXPERIENCE[0], attended_before: false, linkedin_url: "https://www.linkedin.com/in/rowan",
  github_url: "https://github.com/rowan", devpost_url: "", resume_url: "https://drive.google.com/file/d/x",
  essay_proudest_project: "A bus tracker.", essay_unique_thing: "Juggling.", essay_goal: "Meet people.",
  funniest_joke: "", lifetime_goal: "", suggested_food: "Boba", suggested_activity: "Karaoke",
  heard_about: [HEARD_ABOUT[0]],
  emergency_contact_name: "Sam Example", emergency_contact_phone: "(858) 555-0199", emergency_contact_relation: "Parent",
  dietary_restrictions: "", shirt_size: "M", overnight_stay: "Maybe", team_matching: "Yes, I'm looking for a team",
  wants_travel_stipend: false, travel_region: "", travel_method: "", travel_distance: "", travel_stipend_reason: "",
  agreed_to_terms: true, mlh_code_of_conduct: false, mlh_data_sharing: false, mlh_emails_opt_in: false,
};

describe("formProblem: 18 by the event", () => {
  const today = new Date("2026-12-04T12:00:00-08:00");

  it("takes someone who turns 18 on January 16, 2027, though they're 17 today", () => {
    expect(formProblem({ ...form, birthdate: "2009-01-16" }, today)).toBeNull();
    expect(formProblem({ ...form, birthdate: "2008-12-20" }, today)).toBeNull();
  });

  it("refuses someone who turns 18 on January 17, 2027, with the date", () => {
    expect(formProblem({ ...form, birthdate: "2009-01-17" }, today))
      .toEqual({ field: "birthdate", message: "You need to be 18 or older by January 16, 2027." });
  });
});

describe("the birthdate field", () => {
  const input = (value: string) => {
    render(<DateInput id="hk-birthdate" value={value} onChange={() => {}} {...birthdateBounds()} tooLate={UNDER_18_MESSAGE} />);
    return document.getElementById("hk-birthdate") as HTMLInputElement;
  };

  it("has the browser's own check say the form's words for a later date", () => {
    expect(input("2009-01-17").validationMessage).toBe("You need to be 18 or older by January 16, 2027.");
  });

  it("adds nothing for someone 18 by the event", () => {
    expect(input("2009-01-16").validity.customError).toBe(false);
  });
});
