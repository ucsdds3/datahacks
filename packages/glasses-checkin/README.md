# DataHacks check-in on smart glasses

A [Mentra Live](https://mentra.glass) miniapp for organizers at the check-in desk.
The glasses stream what they see to the phone, and the phone checks people in
the moment a pass is in view: no button to press. The glasses say who it was,
and the phone shows the same result card as the check-in desk, with its sounds.

| Light | What you hear |
| --- | --- |
| green | `Checked in: Ana Lee.` (roles other than hacker are said too: `…, mentor.`) |
| orange | the same plus `No waiver.` or `Under 18.`, or `Already checked in: Ana Lee, by Evan.` |
| red | `That code isn't on the list.`, `No QR code. Try again closer.`, `No connection. Try again.` and the like |

The phone plays the desk's sounds: a rising chirp for checked in, two blips for
already in, a low buzz for no. A quiet tick plays the moment a pass is read.
The first tap on the screen turns sound on (phones need a tap first).

The button still works: press it for a single scan, hold it to hear the last
result again.

## Live view

Once the glasses are paired, they stream their camera to the phone (WHIP,
through Mentra and Cloudflare, under a second behind). The phone plays it and
reads QR codes in every frame it can, about 8 a second. A pass counts once
while it stays in view, and again only after it has been out of view for 10
seconds.

- **The phone needs mobile data on.** The glasses send the stream over their
  own Wi-Fi hotspot to the phone, and the phone sends it on over mobile data.
  If the live view doesn't start, the screen says so and has Try again.
- About 550 MB of mobile data an hour (720p, 15 fps). **Stop** on the live view
  turns the stream off; **Start** turns it back on.
- If the phone screen is closed, or the stream won't play on the phone, the
  glasses read codes themselves: they send a stream frame to the function
  about 1.5 times a second and stay quiet unless someone is checked in. That's
  slower and sends more requests, so keep the screen open when you can.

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
- **This app**: the background (`src/background`) runs the stream, sends codes
  to the function, and handles the button, speaker and light; the phone screen
  (`src/ui`) plays the stream (`whep.ts`), reads codes in it (`reader.ts`), and shows the result card,
  recent scans and pairing. `src/shared/live.ts` has the timing both use.

## Reader

On iPhone the screen reads each frame with the pipeline in `src/reader`
(Android uses the phone's own BarcodeDetector):

1. **Find the barcode box.** The white box around the code is the brightest
   patch in the frame (`locate.ts`). On a light pass, where box and card clip
   to the same white, it looks for the densest dark texture instead.
2. **Rectify and enlarge it** to about 8 pixels a module (perspective
   corrected, bicubic).
3. **Try a few enhancements** with ZXing (zxing-wasm), then jsQR, in a fixed
   order, within 60 ms a frame (`pipeline.ts`):
   - gamma 3 plus a contrast stretch;
   - a stretch alone;
   - a threshold just under the code's white, for blown-out screens;
   - the box as it is;
   - gamma 6;
   - gamma 3 with ZXing's global-histogram binarizer;
   - jsQR;
   - Sauvola's adaptive threshold.

   With no box in view, it reads the whole frame and its middle, as before.
4. **Two frames must agree** before a code counts (`agree.ts`).
5. **Printed-code fallback.** If a pass has been in view for 3 s with no
   barcode read, Tesseract.js reads the printed NAME and CODE fields
   (`printed.ts`, `src/ui/ocr.ts`). The phone sends `{ code, name }`. The
   function checks the person in only if that name is the roster's name for
   that code; otherwise nothing happens.

   This only works close up. At 2 ft the printed text is 2 to 3 pixels tall
   in a 1280x720 frame, too small to read. At about 9 inches it reads.

`tools/bench` has the synthetic benchmark behind these choices. Its
[README](tools/bench/README.md) has the results.

## Try it on your glasses

Needs [Bun](https://bun.sh) and the Mentra app on a phone on the same Wi-Fi as
your computer.

```sh
cd packages/glasses-checkin
bun install
./node_modules/.bin/mentra-miniapp dev --qr-output /tmp/glasses-qr.png   # builds, serves, reloads on changes
```

In the Mentra app: **Settings → Miniapp Developer Settings → Scan Miniapp QR
Code**, and scan the QR code (in the terminal, or open `/tmp/glasses-qr.png`).
Keep the terminal running: the app loads from your computer. For an install
that stays after you close the terminal, use `bun run release` instead.

Then pair the glasses: in the console, **Day of → Glasses → Add glasses**, look
at the pairing code with the glasses and press the button (or copy the code and
paste it on the phone). They say `Connected: Glasses 1.` and the live view
starts.

If gallery mode is on for the glasses' button, every press also saves a photo
to the gallery; turn it off in the Mentra app.

## Things to find out with real glasses

Most of these were answered in hands-on tests, December 2026: see
[TESTING.md](TESTING.md) for read distances, bright screens, photos and video
size. What's left is listed there under "Not tested yet".

- Whether the live view plays in the Mentra app's WebView on both iPhone and
  Android, and how far away a pass still reads in a 720p frame.
- Whether `takePhoto` during the stream returns the stream's frame at once on
  your Mentra app version (Mentra's docs say it does for WHIP streams). The
  glasses' own reading and the button depend on it while streaming.

- How far away a phone's QR code still reads, and whether **High** photo size
  reads farther (it's slower to send). The function halves photos over 2048 px
  wide before it looks.
- Whether a bright phone screen washes out. The function also tries a copy
  with only the bright parts, which reads most washed-out test photos.
- On the Mentra app version you have, whether the photo stays on the phone or
  goes through Mentra's servers first (older versions upload it and give the
  app a link for about 30 minutes). The app handles both.

## Tests

- [TESTING.md](TESTING.md): what was tested on real glasses, and the test page
  `tools/phone-passes.html` for running the scan test again.

- `bun test` here: the glasses side with a fake camera, stream and server;
  the live timing and result card; WHEP playback with a fake peer connection.
- From the repo root: `npx vitest run src/organizer/glasses` (photo reading,
  what the glasses say, the console card) and
  `supabase/tests/run.sh` (the database part is `glasses_checkin.test.sql`).
