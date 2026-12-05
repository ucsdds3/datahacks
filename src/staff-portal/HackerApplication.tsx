import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabaseClient'
import { useAuth } from '@/context/AuthContext'
import { portal } from '@/portal/paths'
import { EVENT_CODE, currentEventId } from '@/portal/event'
import { useFormDraft } from '@/portal/formDraft'
import { requestReceivedEmail } from '@/portal/receivedEmail'
import { ensureProfile } from '@/portal/profile'
import { errorKind, friendlyError } from '@/lib/friendlyError'
import { formatPacificDate } from '@/lib/pacificTime'
import { TIMELINE } from './config'
import { MLH_REQUIRED_KEY, MLH_REQUIRED_MESSAGE, MlhCheckboxes, PrivacyNotice, isMlhRefusal, mlhInputId, mlhProblem, useMlhOn, type MlhField } from './mlh'
import { indexSchools, searchSchools } from './schoolSearch'
import { MAX_LENGTH, applicationErrorMessage, birthdateBounds, cleanLine, cleanText, isHttpsLink } from '@/lib/applicantInput'
import { Combobox, DateInput, LimitedTextarea, MultiSelect, PhoneInput, Req, Select, YesNo, phoneProblem, storedPhone } from './formFields'
import { ApplyWithAiNote, DraftLoading, DraftNote, SignedOutNotice, focusField } from './formDraftUi'
import {
  COUNTRIES, GENDERS, GRADUATION_YEARS, HACKATHON_EXPERIENCE, HEARD_ABOUT, LEVELS_OF_STUDY, OVERNIGHT_STAY, RACES, SCHOOLS,
  SHIRT_SIZES, TEAM_MATCHING, TRAVEL_DISTANCES, TRAVEL_METHODS,
} from './formOptions'

const SCHOOL_INDEX = indexSchools(SCHOOLS)
const findSchools = (query: string) => searchSchools(SCHOOL_INDEX, query)

// Deadlines are Pacific time wherever the applicant is (11:59 PM Pacific on Nov 30 is Dec 1 in New York).
const PRIORITY_LABEL = formatPacificDate(TIMELINE.priorityDeadline, { month: 'long', day: 'numeric' })
const REGULAR_LABEL = formatPacificDate(TIMELINE.regularDeadline, { month: 'long', day: 'numeric' })

const blank = {
  first_name: '', last_name: '', phone: '', gender: '', race_ethnicity: [] as string[], birthdate: '',
  country_of_residence: 'United States', city_of_residence: '', level_of_study: '', school: '',
  major: '', minor: '', graduation_year: '', hackathon_experience: '', attended_before: null as boolean | null,
  linkedin_url: '', github_url: '', devpost_url: '', resume_url: '',
  essay_proudest_project: '', essay_unique_thing: '', essay_goal: '', funniest_joke: '', lifetime_goal: '',
  suggested_food: '', suggested_activity: '',
  heard_about: [] as string[],
  // Event details: overnight_stay and team_matching hold what the form shows (OVERNIGHT_STAY / TEAM_MATCHING keys).
  emergency_contact_name: '', emergency_contact_phone: '', emergency_contact_relation: '', dietary_restrictions: '',
  shirt_size: '', overnight_stay: '', team_matching: '',
  wants_travel_stipend: null as boolean | null, travel_region: '', travel_method: '', travel_distance: '', travel_stipend_reason: '',
  agreed_to_terms: false,
  // MLH's checkboxes (mlh.tsx): only shown, checked and saved while MLH is on.
  mlh_code_of_conduct: false, mlh_data_sharing: false, mlh_emails_opt_in: false,
}
type Form = typeof blank

/** Where each answer's control is, so a problem can focus and mark it. */
const FIELD_ID: Partial<Record<keyof Form, string>> = {
  phone: 'hk-phone', race_ethnicity: 'hk-race', attended_before: 'hk-attended', birthdate: 'hk-birthdate',
  linkedin_url: 'hk-linkedin', github_url: 'hk-github', devpost_url: 'hk-devpost', resume_url: 'hk-resume',
  suggested_food: 'hk-food', suggested_activity: 'hk-activity', heard_about: 'hk-heard',
  emergency_contact_name: 'hk-ec-name', emergency_contact_phone: 'hk-ec-phone', emergency_contact_relation: 'hk-ec-relation',
  shirt_size: 'hk-shirt', overnight_stay: 'hk-overnight', team_matching: 'hk-team', wants_travel_stipend: 'hk-travel', travel_region: 'hk-travel-region',
  travel_method: 'hk-travel-method', travel_distance: 'hk-travel-distance', agreed_to_terms: 'hk-agree',
  mlh_code_of_conduct: mlhInputId('hk', 'mlh_code_of_conduct'), mlh_data_sharing: mlhInputId('hk', 'mlh_data_sharing'),
}

type Problem = { field: keyof Form; message: string }

/** What the browser's own checks can't catch: dropdown pickers, links, yes/no answers, suggestions of only spaces (and MLH's boxes while it's on). */
export function formProblem(form: Form, today = new Date(), mlh = false): Problem | null {
  const phone = phoneProblem(form.phone)
  if (phone) return { field: 'phone', message: phone }
  if (form.race_ethnicity.length === 0) return { field: 'race_ethnicity', message: 'Choose at least one option for race/ethnicity.' }
  if (form.attended_before === null) return { field: 'attended_before', message: 'Tell us whether you have attended DataHacks before.' }
  const { min, max } = birthdateBounds(today)
  if (form.birthdate < min || form.birthdate > max) return { field: 'birthdate', message: 'Check your birthdate: DataHacks is for people 18 and over.' }
  if (!isHttpsLink(form.linkedin_url.trim())) return { field: 'linkedin_url', message: 'Enter a link to your LinkedIn profile, starting with https://.' }
  if (!isHttpsLink(form.github_url.trim())) return { field: 'github_url', message: 'Enter a link to your GitHub profile, starting with https://.' }
  if (form.devpost_url.trim() && !isHttpsLink(form.devpost_url.trim())) return { field: 'devpost_url', message: 'Your Devpost link should start with https://.' }
  if (!isHttpsLink(form.resume_url.trim())) return { field: 'resume_url', message: 'Enter a link to your resume, starting with https://.' }
  if (!cleanLine(form.suggested_food)) return { field: 'suggested_food', message: 'Suggest a food item we should have at DataHacks.' }
  if (!cleanLine(form.suggested_activity)) return { field: 'suggested_activity', message: 'Suggest an activity we should run at DataHacks.' }
  if (form.heard_about.length === 0) return { field: 'heard_about', message: 'Tell us how you heard about DataHacks.' }
  if (!cleanLine(form.emergency_contact_name)) return { field: 'emergency_contact_name', message: 'Tell us who to contact in an emergency.' }
  const contactPhone = phoneProblem(form.emergency_contact_phone)
  if (contactPhone) return { field: 'emergency_contact_phone', message: `Your emergency contact's phone: ${contactPhone}` }
  if (!cleanLine(form.emergency_contact_relation)) return { field: 'emergency_contact_relation', message: 'Tell us how your emergency contact is related to you.' }
  if (!SHIRT_SIZES.includes(form.shirt_size)) return { field: 'shirt_size', message: 'Choose a T-shirt size.' }
  if (!(form.overnight_stay in OVERNIGHT_STAY)) return { field: 'overnight_stay', message: 'Tell us whether you\'ll stay at the venue overnight.' }
  if (!(form.team_matching in TEAM_MATCHING)) return { field: 'team_matching', message: 'Tell us whether you\'d like help finding teammates.' }
  if (form.wants_travel_stipend === null) return { field: 'wants_travel_stipend', message: 'Tell us whether you need travel reimbursement.' }
  if (form.wants_travel_stipend) {
    const missing = !form.travel_region.trim() ? 'travel_region' : !form.travel_method ? 'travel_method' : !form.travel_distance ? 'travel_distance' : null
    if (missing) return { field: missing, message: 'Fill in where and how you\'re traveling from.' }
  }
  if (mlh) {
    const missing = mlhProblem(form)
    if (missing) return { field: missing, message: MLH_REQUIRED_MESSAGE[missing]! }
  }
  if (!form.agreed_to_terms) return { field: 'agreed_to_terms', message: 'You must agree to the terms.' }
  return null
}

export default function HackerApplication() {
  const { session } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [invalid, setInvalid] = useState<keyof Form | null>(null)
  // The submit found the sign-in had expired (the session can look fine until a request is refused).
  const [expired, setExpired] = useState(false)
  const mlh = useMlhOn()
  const draft = useFormDraft({ form: 'hacker', eventCode: EVENT_CODE, userId: session?.user.id, blank })
  const { form, setForm } = draft
  // Signed out, or another tab switched this browser to a different account, since the form opened.
  const signedOut = expired || (draft.owner !== null && session?.user.id !== draft.owner)
  const { save } = draft
  useEffect(() => { if (signedOut) save() }, [signedOut, save])

  const update = <K extends keyof Form>(field: K, value: Form[K]) => {
    setForm(prev => ({ ...prev, [field]: value }))
    if (field === invalid) { setInvalid(null); setError(null) }
  }
  const text = (field: keyof Form) => ({
    value: form[field] as string,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => update(field, e.target.value as never),
  })
  /** Marks the field a problem is about: red outline, aria-invalid, and the message under it. */
  const mark = (field: keyof Form) => (invalid === field ? { 'aria-invalid': true as const, 'aria-describedby': 'hk-field-error' } : {})
  const errorClass = (field: keyof Form, base = '') => [base, invalid === field ? 'sp-field-error' : ''].filter(Boolean).join(' ') || undefined
  const fieldError = (field: keyof Form) =>
    invalid === field && error ? <span className="sp-field-message" id="hk-field-error" role="alert">{error}</span> : null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setInvalid(null)
    if (!session || signedOut) return setExpired(true)
    const issue = formProblem(form, new Date(), mlh)
    if (issue) {
      setInvalid(issue.field)
      setError(issue.message)
      focusField(FIELD_ID[issue.field])
      return
    }

    setSubmitting(true)
    // The session this tab has can be stale: check it's still the person who filled the form in.
    const { data: current } = await supabase.auth.getSession()
    if (!current.session || current.session.user.id !== draft.owner) {
      setSubmitting(false)
      setExpired(true)
      return
    }
    let eventId: string
    try {
      eventId = await currentEventId()
    } catch (err) {
      setError(`${friendlyError(err)} Your answers are still saved.`)
      setSubmitting(false)
      return
    }

    // applications.user_id needs the account's profiles row; a sign-in that never finished leaves none.
    await ensureProfile(session.user.id, session.user.email)

    const travel = form.wants_travel_stipend
    // MLH's answers only go in while it's on (a database from before the switch has no such columns).
    const { mlh_code_of_conduct, mlh_data_sharing, mlh_emails_opt_in, ...answers } = form
    // No draft save racing the application: the database deletes the draft when the application goes in.
    await draft.hold()
    const { error: insertError } = await supabase.from('applications').insert({
      applicant_type: 'hacker',
      event_id: eventId,
      user_id: session.user.id,
      email: session.user.email,
      status: 'submitted',
      submitted_at: new Date().toISOString(),
      ...answers,
      ...(mlh ? { mlh_code_of_conduct, mlh_data_sharing, mlh_emails_opt_in } : {}),
      first_name: cleanLine(form.first_name),
      last_name: cleanLine(form.last_name),
      phone: storedPhone(form.phone),
      city_of_residence: cleanLine(form.city_of_residence),
      school: cleanLine(form.school),
      major: cleanLine(form.major),
      // Only when filled in: a blank form never names the column, so submits keep working if the site deploys first.
      ...(cleanLine(form.minor) ? { minor: cleanLine(form.minor) } : {}),
      essay_proudest_project: cleanText(form.essay_proudest_project),
      essay_unique_thing: cleanText(form.essay_unique_thing),
      essay_goal: cleanText(form.essay_goal),
      funniest_joke: cleanText(form.funniest_joke),
      lifetime_goal: cleanText(form.lifetime_goal),
      suggested_food: cleanLine(form.suggested_food),
      suggested_activity: cleanLine(form.suggested_activity),
      emergency_contact_name: cleanLine(form.emergency_contact_name),
      emergency_contact_phone: storedPhone(form.emergency_contact_phone),
      emergency_contact_relation: cleanLine(form.emergency_contact_relation),
      dietary_restrictions: cleanText(form.dietary_restrictions) || null,
      overnight_stay: OVERNIGHT_STAY[form.overnight_stay],
      team_matching: TEAM_MATCHING[form.team_matching],
      logistics_source: 'applicant',
      race_ethnicity: form.race_ethnicity.join('; '),
      attended_before: form.attended_before === true,
      wants_travel_stipend: travel === true,
      linkedin_url: form.linkedin_url.trim(),
      github_url: form.github_url.trim(),
      devpost_url: form.devpost_url.trim() || null,
      resume_url: form.resume_url.trim(),
      travel_region: travel ? cleanLine(form.travel_region) : null,
      travel_method: travel ? form.travel_method : null,
      travel_distance: travel ? form.travel_distance : null,
      travel_stipend_reason: travel ? cleanText(form.travel_stipend_reason) || null : null,
    })

    setSubmitting(false)
    if (insertError) {
      draft.release()
      if (errorKind(insertError) === 'session') return setExpired(true)
      // The event needs MLH's boxes but this page didn't know yet: show them and point at the first.
      if (isMlhRefusal(insertError)) {
        await queryClient.invalidateQueries({ queryKey: MLH_REQUIRED_KEY })
        const missing = mlhProblem(form) ?? 'mlh_code_of_conduct'
        setInvalid(missing)
        setError(MLH_REQUIRED_MESSAGE[missing]!)
        focusField(FIELD_ID[missing])
        return
      }
      const message = applicationErrorMessage(insertError)
      setError(insertError.code === '23505' ? message : `${message} Your answers are still saved.`)
      return
    }

    // "We've received your application": the server picks the application and address and
    // sends it once. Not awaited; if this tab closes first, the portal asks again on its next visit.
    void requestReceivedEmail(session.user.id)
    draft.clear()
    await queryClient.invalidateQueries({ queryKey: ['staff-application'] })
    navigate(portal.home, { replace: true, state: { justSubmitted: true } })
  }

  const now = new Date()
  return (
    <div className="sp-page">
      <header className="sp-page-header">
        <h1>Hacker application</h1>
        <p>
          {now <= TIMELINE.priorityDeadline && <>Applications submitted by 11:59 PM Pacific on {PRIORITY_LABEL} are reviewed in the priority batch. </>}
          Applications close {REGULAR_LABEL} at 11:59 PM Pacific.
        </p>
      </header>
      {draft.loading ? <DraftLoading /> : <form className="sp-card sp-form" onSubmit={handleSubmit}>
        {signedOut && <SignedOutNotice as="hacker" otherAccount={session && session.user.id !== draft.owner ? session.user.email ?? '' : null} onLeave={save} />}
        <p className="sp-form-note">Fields marked <Req /> are required. You can't change your answers after submitting.</p>
        <DraftNote restoredAt={draft.restoredAt} offline={draft.offline && !signedOut} onReset={draft.reset} />
        <ApplyWithAiNote />

        <div className="sp-form-fields">
          <h2 className="sp-form-section">About you</h2>
          <label>First name (as on your ID) <Req />
            <input required autoComplete="given-name" maxLength={MAX_LENGTH.name} {...text('first_name')} />
          </label>
          <label>Last name (as on your ID) <Req />
            <input required autoComplete="family-name" maxLength={MAX_LENGTH.name} {...text('last_name')} />
          </label>
          <label htmlFor="hk-phone" className={errorClass('phone')}>Phone number <Req />
            <PhoneInput id="hk-phone" value={form.phone} onChange={v => update('phone', v)} {...mark('phone')} />
            {fieldError('phone')}
          </label>
          <label>Gender <Req />
            <Select options={GENDERS} value={form.gender} onChange={v => update('gender', v)} />
          </label>
          <div className={errorClass('race_ethnicity', 'sp-field')}>
            <span className="sp-field-label" id="hk-race-label">Race/ethnicity <Req /></span>
            <MultiSelect id="hk-race" options={RACES} value={form.race_ethnicity} onChange={v => update('race_ethnicity', v)} {...mark('race_ethnicity')} />
            {fieldError('race_ethnicity')}
          </div>
          <label className={errorClass('birthdate')}>Birthdate <Req />
            <DateInput id="hk-birthdate" min={birthdateBounds().min} max={birthdateBounds().max} value={form.birthdate} onChange={v => update('birthdate', v)} {...mark('birthdate')} />
            {fieldError('birthdate')}
          </label>
          <label>Country of residence <Req />
            <Select options={COUNTRIES} value={form.country_of_residence} onChange={v => update('country_of_residence', v)} />
          </label>
          <label>City of residence <Req />
            <input required autoComplete="address-level2" maxLength={MAX_LENGTH.short} {...text('city_of_residence')} />
          </label>

          <h2 className="sp-form-section">School</h2>
          <label>Level of study <Req />
            <Select options={LEVELS_OF_STUDY} value={form.level_of_study} onChange={v => update('level_of_study', v)} />
          </label>
          <div className="sp-field">
            <label className="sp-field-label" htmlFor="hk-school">School <Req /></label>
            <Combobox id="hk-school" options={SCHOOLS} search={findSchools} value={form.school} onChange={v => update('school', v)} maxLength={MAX_LENGTH.short} placeholder="Start typing your school's name, or a nickname like UCSD" />
          </div>
          <label>Major <Req />
            <input required maxLength={MAX_LENGTH.short} {...text('major')} />
          </label>
          <label>Minor <span>(optional)</span>
            <input maxLength={MAX_LENGTH.short} {...text('minor')} />
          </label>
          <label>Expected graduation year <Req />
            <Select options={GRADUATION_YEARS} value={form.graduation_year} onChange={v => update('graduation_year', v)} />
          </label>

          <h2 className="sp-form-section">Experience</h2>
          <label>Hackathons you've been to <Req />
            <Select options={HACKATHON_EXPERIENCE} value={form.hackathon_experience} onChange={v => update('hackathon_experience', v)} />
          </label>
          <div className={errorClass('attended_before', 'sp-field')}>
            <span className="sp-field-label">Have you attended DataHacks before? <Req /></span>
            <YesNo id="hk-attended" name="attended_before" value={form.attended_before} onChange={v => update('attended_before', v)} />
            {fieldError('attended_before')}
          </div>
          <label className={errorClass('linkedin_url')}>LinkedIn profile <Req />
            <input id="hk-linkedin" type="url" required maxLength={MAX_LENGTH.link} placeholder="https://www.linkedin.com/in/…" {...text('linkedin_url')} {...mark('linkedin_url')} />
            {fieldError('linkedin_url')}
          </label>
          <label className={errorClass('github_url')}>GitHub profile <Req />
            <input id="hk-github" type="url" required maxLength={MAX_LENGTH.link} placeholder="https://github.com/…" {...text('github_url')} {...mark('github_url')} />
            {fieldError('github_url')}
          </label>
          <label className={errorClass('devpost_url')}>Devpost profile <span>(optional)</span>
            <input id="hk-devpost" type="url" maxLength={MAX_LENGTH.link} placeholder="https://devpost.com/…" {...text('devpost_url')} {...mark('devpost_url')} />
            {fieldError('devpost_url')}
          </label>
          <label className={errorClass('resume_url')}>Link to your resume <Req />
            <input id="hk-resume" type="url" required maxLength={MAX_LENGTH.link} placeholder="Google Drive, Dropbox or any link we can open" {...text('resume_url')} {...mark('resume_url')} />
            {fieldError('resume_url')}
          </label>

          <h2 className="sp-form-section">A few questions</h2>
          <label>What's the project you're most proud of building? <Req />
            <LimitedTextarea required rows={4} maxLength={MAX_LENGTH.essay} {...text('essay_proudest_project')} />
          </label>
          <label>What's something unique you'd bring? <Req />
            <LimitedTextarea required rows={4} maxLength={MAX_LENGTH.essay} {...text('essay_unique_thing')} />
          </label>
          <label>What would you like to get out of this event? <Req />
            <LimitedTextarea required rows={4} maxLength={MAX_LENGTH.essay} {...text('essay_goal')} />
          </label>
          <label>Funniest joke <span>(optional)</span>
            <LimitedTextarea rows={2} maxLength={MAX_LENGTH.brief} {...text('funniest_joke')} />
          </label>
          <label>A lifetime goal of yours <span>(optional)</span>
            <LimitedTextarea rows={2} maxLength={MAX_LENGTH.brief} {...text('lifetime_goal')} />
          </label>

          <h2 className="sp-form-section">Help us plan</h2>
          <label className={errorClass('suggested_food')}>Suggest a food item we should have at DataHacks <Req />
            <input id="hk-food" required maxLength={MAX_LENGTH.short} placeholder="Boba, poke bowls…" {...text('suggested_food')} {...mark('suggested_food')} />
            {fieldError('suggested_food')}
          </label>
          <label className={errorClass('suggested_activity')}>Suggest an activity we should run at DataHacks <Req />
            <input id="hk-activity" required maxLength={MAX_LENGTH.short} placeholder="Smash tournament, 5K…" {...text('suggested_activity')} {...mark('suggested_activity')} />
            {fieldError('suggested_activity')}
          </label>

          <h2 className="sp-form-section">How did you hear about DataHacks?</h2>
          <div className={errorClass('heard_about', 'sp-field')}>
            <span className="sp-field-label">Pick all that apply <Req /></span>
            <MultiSelect id="hk-heard" options={HEARD_ABOUT} value={form.heard_about} onChange={v => update('heard_about', v)} {...mark('heard_about')} />
            {fieldError('heard_about')}
          </div>

          <h2 className="sp-form-section">Event details</h2>
          <label className={errorClass('emergency_contact_name')}>Emergency contact's name <Req />
            <input id="hk-ec-name" required maxLength={MAX_LENGTH.short} {...text('emergency_contact_name')} {...mark('emergency_contact_name')} />
            {fieldError('emergency_contact_name')}
          </label>
          <label htmlFor="hk-ec-phone" className={errorClass('emergency_contact_phone')}>Emergency contact's phone number <Req />
            <PhoneInput id="hk-ec-phone" value={form.emergency_contact_phone} onChange={v => update('emergency_contact_phone', v)} {...mark('emergency_contact_phone')} />
            {fieldError('emergency_contact_phone')}
          </label>
          <label className={errorClass('emergency_contact_relation')}>How are they related to you? <Req />
            <input id="hk-ec-relation" required maxLength={MAX_LENGTH.name} placeholder="Parent, sibling, friend…" {...text('emergency_contact_relation')} {...mark('emergency_contact_relation')} />
            {fieldError('emergency_contact_relation')}
          </label>
          <label>Food allergies or dietary restrictions <span>(optional)</span>
            <LimitedTextarea rows={2} maxLength={MAX_LENGTH.brief} placeholder="Leave blank if none" {...text('dietary_restrictions')} />
          </label>
          <label className={errorClass('shirt_size')}>T-shirt size <Req />
            <Select id="hk-shirt" options={SHIRT_SIZES} value={form.shirt_size} onChange={v => update('shirt_size', v)} />
            {fieldError('shirt_size')}
          </label>
          <label className={errorClass('overnight_stay')}>Will you stay at the venue overnight? <Req />
            <Select id="hk-overnight" options={Object.keys(OVERNIGHT_STAY)} value={form.overnight_stay} onChange={v => update('overnight_stay', v)} />
            {fieldError('overnight_stay')}
          </label>
          <label className={errorClass('team_matching')}>Would you like help finding teammates? <Req />
            <Select id="hk-team" options={Object.keys(TEAM_MATCHING)} value={form.team_matching} onChange={v => update('team_matching', v)} />
            {fieldError('team_matching')}
          </label>

          <h2 className="sp-form-section">Travel</h2>
          <div className={errorClass('wants_travel_stipend', 'sp-field')}>
            <span className="sp-field-label">Would you need travel reimbursement to attend? <Req /></span>
            <YesNo id="hk-travel" name="wants_travel_stipend" value={form.wants_travel_stipend} onChange={v => update('wants_travel_stipend', v)} />
            {fieldError('wants_travel_stipend')}
            <p className="sp-form-note"><strong>Reimbursement is not guaranteed.</strong> It's decided case by case. If you're accepted to DataHacks, we'll send you the next steps for reimbursement.</p>
          </div>
          {form.wants_travel_stipend && (
            <>
              <label className={errorClass('travel_region')}>Where are you traveling from? <Req />
                <input id="hk-travel-region" required maxLength={MAX_LENGTH.short} placeholder="City, state or country" {...text('travel_region')} {...mark('travel_region')} />
                {fieldError('travel_region')}
              </label>
              <label className={errorClass('travel_method')}>How are you traveling here? <Req />
                <Select id="hk-travel-method" options={TRAVEL_METHODS} value={form.travel_method} onChange={v => update('travel_method', v)} />
                {fieldError('travel_method')}
              </label>
              <label className={errorClass('travel_distance')}>How far are you traveling? <Req />
                <Select id="hk-travel-distance" options={TRAVEL_DISTANCES} value={form.travel_distance} onChange={v => update('travel_distance', v)} />
                {fieldError('travel_distance')}
              </label>
              <label>Anything else we should know about your travel? <span>(optional)</span>
                <LimitedTextarea rows={3} maxLength={MAX_LENGTH.essay} {...text('travel_stipend_reason')} />
              </label>
            </>
          )}

          {mlh && (
            <>
              <h2 className="sp-form-section">Major League Hacking (MLH)</h2>
              <MlhCheckboxes
                idPrefix="hk"
                value={form}
                onChange={(field: MlhField, checked) => update(field, checked)}
                invalid={invalid === 'mlh_code_of_conduct' || invalid === 'mlh_data_sharing' ? invalid : null}
                error={error}
              />
            </>
          )}

          <label className={errorClass('agreed_to_terms', 'sp-check sp-agree')}>
            <input id="hk-agree" type="checkbox" required checked={form.agreed_to_terms} onChange={e => update('agreed_to_terms', e.target.checked)} {...mark('agreed_to_terms')} />
            <span>I agree that all info above is correct and I'll abide by the code of conduct. <Req /></span>
          </label>
          {fieldError('agreed_to_terms')}
        </div>

        {error && !invalid && <p className="sp-error" role="alert">{error}</p>}

        <PrivacyNotice mlh={mlh} />

        <div className="sp-form-actions">
          <button type="submit" className="sp-button primary" disabled={submitting || signedOut}>
            {submitting ? 'Submitting…' : 'Submit application'}
          </button>
        </div>
      </form>}
    </div>
  )
}
