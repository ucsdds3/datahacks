# Waiver inbox listener

DocuSign's PowerForm doesn't tell the portal who signed, and the campus account
gives us no API or webhook. DocuSign does email the PowerForm's owner a
"Completed: ..." notice for each signature. A script in that mailbox reads the
notices and records the waiver, usually within a minute.

The CSV import (console > Waivers) and the desk's manual mark still work and are
the fallback.

## Pieces

| Piece | Where |
| --- | --- |
| Email subject | The DocuSign template's subject is `DataHacks 2027: sign your liability waiver ([[Participant_Email]])`, so each notice carries its signer's email. Kept short: DocuSign subjects have a 100-character limit. |
| Script | `scripts/waiver-inbox/Code.gs`, a Google Apps Script project in the owner's mailbox, run every minute. |
| Database | `record_waiver_from_inbox` (migration `*_waiver_inbox.sql`). Records source `docusign_inbox`. |

## What gets recorded

Only a notice that Gmail verified as sent by docusign.net (DKIM or SPF pass),
whose subject starts with "Completed:" and ends with `(email)`. UC San Diego's mail filter rewrites links, which breaks DKIM, so the check that passes in practice is Gmail's SPF result for a docusign.net envelope sender. The email
is the one DocuSign verified by code before signing. The portal records it only
when exactly one account at the event uses that email: an accepted person
(application or login email) or an organizer (login email). With no account,
a volunteer on the event's list, then a walk-in, is the fallback. Anything else gets the Gmail label `dh-waiver/needs-review`;
recorded ones get `dh-waiver/recorded`.

## Set up

1. In DocuSign, edit the template's email subject as above. Sign once to check
   the notice's subject carries the name and email.
2. Create an Apps Script project in the owner's mailbox, paste `Code.gs`.
3. Project Settings > Script Properties: `SUPABASE_URL`, `SUPABASE_KEY` (the
   site's public key), `INBOX_TOKEN`, `EVENT_CODE` (`DH27`), `SUBJECT_MARK`
   (`DataHacks 2027`).
4. Run `selfTest`, then `install` (asks for Gmail and external-request access).

## The token

`INBOX_TOKEN` is 256 random bits. Only its SHA-256 is in the database
(`waiver_inbox_keys`), so the hash in the migration is safe to publish. To
rotate: make a new token, replace the row with its hash, update the script
property.

## The team: organizers and volunteers

Organizers sign the same PowerForm from the banner at the top of the organizer
console, which stays until their waiver is on file. The link fills in their
Google name and login email, with no `datahacks_id` (they have no application),
so the completion email is matched by that login email
(migration `*_team_waivers.sql`).

Volunteers don't get the console. An organizer adds them in Console > Waivers >
Team (email and name), which gives them nothing but a place on that list, then
sends each one their own link (Copy link). It fills in their name and email; the
completion email is matched to their row by that email, so they have to sign
with it (DocuSign checks it by code). No portal account is needed.

The Team card lists both with their waivers. An organizer can mark a teammate
signed after seeing their DocuSign completion email, but never themselves. The
CSV import covers applicants only.

A notice that arrived before the team was matched carries the
`dh-waiver/needs-review` label and is skipped from then on. Remove the label
from that thread and the script records it within a minute.
