# DataHacks check-in on smart glasses

A [Mentra Live](https://mentra.glass) miniapp for organizers at the check-in desk.
Look at someone's check-in QR code and press the glasses' button: the glasses
check them in and say who it was.

| Light | What you hear |
| --- | --- |
| green | `Checked in: Ana Lee.` (roles other than hacker are said too: `…, mentor.`) |
| orange | the same plus `No waiver.` or `Under 18.`, or `Already checked in: Ana Lee, by Evan.` |
| red | `That code isn't on the list.`, `No QR code. Try again closer.`, `No connection. Try again.` and the like |

Hold the button to hear the last result again.

## How it fits together

- **Console, Day of → Glasses** (`src/organizer/GlassesCard.tsx`): add a pair of
  glasses and its pairing code is shown once. Each pair is listed with its scan
  count, and Remove stops it at once.
- **Database** (`supabase/migrations/*_glasses_checkin.sql`): `public.glasses`
  keeps a SHA-256 of each key, never the key. `glasses_check_in` runs the desk's
  own `check_in_by_code` as the organizer who added the glasses, so the check-in
  log shows that organizer, and the same rules apply (scan ids, dupes,
  other events). A key stops working when it's removed, when that person stops
  being an organizer, or a day after the event ends.
- **Function** `supabase/functions/glasses-checkin`: reads the QR code in the
  photo (jpeg-js and jsQR, in `scan.ts`) and calls the database. The photo is
  read in memory and never stored. Answers are listed at the top of `index.ts`.
- **This app**: the background (`src/background`) handles the button, camera,
  speaker and light; the phone screen (`src/ui`) shows the connection, a box
  to paste a pairing code, the photo size and the last 30 scans.

## Try it on your glasses

Needs [Bun](https://bun.sh) and the Mentra app on a phone on the same Wi-Fi as
your computer.

```sh
cd packages/glasses-checkin
bun install
bun run release        # builds, then shows a QR code
```

In the Mentra app: **Settings → Miniapp Developer Settings → Scan Miniapp QR
Code**, and scan it. The app stays installed after you close the terminal. For
live reload while changing the code, use `bun run dev` instead.

Then pair the glasses: in the console, **Day of → Glasses → Add glasses**, look
at the pairing code with the glasses and press the button (or copy the code and
paste it on the phone). They say `Connected: Glasses 1.`

If gallery mode is on for the glasses' button, every press also saves a photo
to the gallery; turn it off in the Mentra app.

## Things to find out with real glasses

- How far away a phone's QR code still reads, and whether **High** photo size
  reads farther (it's slower to send). The function halves photos over 2048 px
  wide before it looks.
- Whether a bright phone screen washes out. The function also tries a copy
  with only the bright parts, which reads most washed-out test photos.
- On the Mentra app version you have, whether the photo stays on the phone or
  goes through Mentra's servers first (older versions upload it and give the
  app a link for about 30 minutes). The app handles both.

## Tests

- `bun test` here: the glasses side with a fake camera and server.
- From the repo root: `npx vitest run src/organizer/glasses` (photo reading,
  what the glasses say, the console card) and
  `supabase/tests/run.sh` (the database part is `glasses_checkin.test.sql`).
