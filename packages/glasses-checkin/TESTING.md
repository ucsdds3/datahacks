# What we tested on the glasses

Hands-on tests with a pair of Mentra Live glasses, December 19 to 21, 2026. All
check-ins were on staging with fake test accounts (DH27-H001 to DH27-H008).

## Summary

- **The live view works** and reads passes at about 2 ft, most in 2 to 6
  seconds, including phones at full brightness, dark mode and glare.
- **Use the live view, not photos.** A photo takes about 12 seconds on the
  glasses, so taking photos is too slow for a line.
- **ZXing made the difference** for bright screens. The phone now runs ZXing
  and jsQR in turns (see [Reader](#reader)).
- **Limits of the glasses:**
  - Video tops out at 1280x720.
  - The narrowest view is 62°.
  - They stop streaming under 15% battery.
- **Aztec codes read as well as QR**, maybe better under glare. That isn't
  settled, and it only helps if codes stay short (see
  [Aztec vs QR](#aztec-vs-qr)).

## Setup for the scan tests

- **Glasses:**
  - Distance: about 2 ft from a 14-inch MacBook Pro screen at full brightness.
  - Zoom 3× (62°).
  - Quality Medium.
  - Laptop relay: MediaMTX on the Mac, glasses on the same Wi-Fi.
- **Reader:** the Mentra app on an iPhone.
- **Passes:** the test page `tools/phone-passes.html` draws wallet passes to
  scale on that screen.
  - It has 14 phone models, from the iPhone 7/8/SE to the iPhone 16 Pro Max,
    and Android phones from the Galaxy S8 to the S24 Ultra.
  - The layout follows Apple Wallet and Google Wallet. The QR size is an
    estimate: 150 pt on iPhone, 220 dp on Android. (A real iPhone pass measured
    126 pt on January 1, and the page now uses that, so later runs are harder.)
  - Examples 1 to 20 are QR, roughly easiest first: new and big phones, then
    old and small ones, then Android, then dark mode, glare and dim screens.
  - Examples 21 to 28 are Aztec. Each one pairs with a QR example.
  - Use the arrow keys to move between examples.
- **Scoring:** a script matched each staging check-in to the example on screen
  and timed it from when the example came up. It undid each check-in so the
  next lap could read again.
  - The script isn't in the repo because it needs staging credentials.
  - The app ignores the same pass for 10 s after a check-in, so a quick
    revisit can show as a miss.

## Scan results

Each time is from when the example came up to its check-in. "No read" means no
check-in while it was on screen.

| # | Example | Round 1: jsQR | Round 2: ZXing + jsQR | Round 3: + darkened view, Aztec |
|---|---|---|---|---|
| 1 | iPhone 16 Pro Max | 14 s | 16 s, then 3 s | 4 s |
| 2 | iPhone 16 Pro | 6 s | 3 s, then 2 s | 3 s |
| 3 | iPhone 15/16 | 3 s | 4 s, then 3 s | 5 s |
| 4 | iPhone 13/14 | 3 s | 2 s, then 2 s | 4 s |
| 5 | iPhone 12 mini | 7 s | 4 s, then 5 s | 10 s |
| 6 | iPhone XR/11 | 7 s | 2 s, then 2 s | 2 s |
| 7 | iPhone X | 12 s | 2 s, then 2 s | 3 s |
| 8 | iPhone 8 Plus | 17 s | 24 s, then 3 to 9 s | 3 s |
| 9 | iPhone 7/8/SE | | no read in 8 s, then 3 to 5 s | |
| 10 | Galaxy S24 Ultra | | 2 s, then 2 s | 3 s |
| 11 | Pixel 8 | | 3 s | 6 s |
| 12 | Galaxy A15 at 75% | | 3 s | 3 s |
| 13 | Pixel 3a at 75% | | 3 s | 2 s |
| 14 | Galaxy S8 at 75% | | 2 s | 3 s |
| 15 | iPhone 15/16, dark mode | | no read in 20 s | 3 s |
| 16 | iPhone 13/14, glare | | 56 s | |
| 17 | iPhone 7/8/SE, glare | most likely read | 10 s | |
| 18 | Pixel 8 at 50% | read | 1 s | |
| 19 | Galaxy A15 at 30% | read | 3 s | read |
| 20 | iPhone 12 mini, glare + dark mode | no read in 75 s | 12 s | 8 s |

Blank cells weren't tried in that round. Each round used the reader that was
current at the time:

- **Round 1:** jsQR only, with video at 960x540.
- **Round 2:** ZXing and jsQR in turns. The video started at 1280x720.
- **Round 3:** ZXing also gets a darkened view and reads Aztec. The video
  moved between 960x540 and 1280x720 during the round.

The rounds didn't all run at the same video size (see [Video size](#video-size)),
so compare within a round, not across rounds.

### Aztec examples (round 3)

| # | Code | Example | Time | QR pair |
|---|---|---|---|---|
| 21 | Aztec 15x15 | iPhone 13/14 | 5 s (twice) | 4 |
| 22 | Aztec 15x15 | iPhone 7/8/SE | 5 s | 9 |
| 23 | Aztec 15x15 | iPhone 15/16, dark mode | 4 s | 15 |
| 24 | Aztec 15x15 | iPhone 13/14, glare | 10 s | 16 |
| 25 | Aztec 15x15 | iPhone 12 mini, glare + dark mode | 11 s | 20 |
| 26 | Aztec 19x19 | iPhone 13/14 | 4 s | 4 |
| 27 | Aztec 19x19 | iPhone 13/14, glare | 14 s | 16 |
| 28 | Aztec 19x19 | iPhone 7/8/SE | 2 s | 9 |

**Bright screens and glare were the hardest.** Dark mode wasn't the problem in
itself.

The glasses' camera meters the whole scene, so a bright screen in a dark room
comes out blown out:

- The dark squares turn gray.
- Light spreads into them.

Low brightness read easily.

## Video size

- **What the glasses send:** Mentra caps the stream at 1280x720. Asked for
  1080p, they answer 1280x720 at 10 fps, up to 3.5 Mbps.
- **What the phone receives:** 640x360, 960x540 or 1280x720, depending on how
  the connection is doing.
- **It starts small and grows.** In one run it reached 1280x720 about 35 s in,
  then fell back to 960x540 a minute later. Wait about half a minute after
  starting before judging reads.
- **Logged:** the phone logs `[dh] ui: video size WxH` whenever the size changes.

## Zoom

- **The narrowest view is 62°.** Zoom uses the camera's field of view: 1× is
  118°, 2× is 82° and 3× is 62°. Asked for 43°, the glasses answered 62°.
  Narrower settings were tried and taken out again.
- **Changing zoom restarts the camera,** which takes about 20 to 25 s.

## Photos

- **Too slow to scan with.** `takePhoto` and the camera session each took about
  12 s per photo. A burst of 20 got 11 photos in 2 minutes, at 1280x720.
- **Previews are faster but small:** 500x281, in about 2.3 s.
- **The glasses' Wi-Fi dropped** when the burst opened the camera.
- **Photo sizes:**
  - Low 640x480, Medium 1280x960, High 2560x1920, Max 4032x3024.
  - Over Bluetooth, High arrives as 1600x1200.
- **Exposure settings** (darker photos, a fixed fast shutter) apply only to
  photos. The live view has no exposure control, so the Exposure buttons do
  nothing to it.

## Battery

- **Under 15%:** the glasses refuse to start a stream ("Battery level too low
  (14%)").
- **Dropping to 14% mid-stream:** they stop the stream ("Battery too low (14%) -
  streaming stopped").
- **What the app does:** it says so and waits for Try again. Before, it
  restarted the stream in a loop.
- **Charging:** they stream while plugged in.

## Reader

The rounds above used the reader of the time: ZXing and jsQR taking turns, one
view of the frame each.

1. ZXing on the whole frame.
2. jsQR on its next view.
3. ZXing on the middle, enlarged 2×.
4. jsQR on its next view.
5. ZXing on the middle, enlarged and darkened.
6. jsQR on its next view.

**December 29: replaced by the pipeline in `src/reader`.** It finds the white
barcode box, rectifies and enlarges it, and tries a fixed set of enhancements
with ZXing and jsQR. A code counts once two frames agree. There's also a
printed-code fallback (OCR). See the README's [Reader](README.md#reader)
section. `tools/bench` compares the two on synthetic passes; the results are
in [tools/bench/README.md](tools/bench/README.md). The new reader hasn't been
tried on the glasses yet.

- **The files ship with the app, nothing comes from a CDN:**
  - ZXing, about 960 KB.
  - Tesseract.js for the fallback, about 7 MB. It loads only the first time
    the fallback runs.
- **If ZXing doesn't load** within 8 s, the pipeline runs with jsQR alone.
- **Android** uses the phone's own detector when it has one. Two frames must
  agree there too. There's no OCR fallback on Android.

### Earlier offline checks (behind the old reader)

- **Washed-out frames.** Simulated 960x540 frames of an overexposed pass at
  about 2 ft (2.2 to 3.6 pixels per square), with the dark squares lifted to
  120 to 220.
  - jsQR read 20 of 40, ZXing on the whole frame 21, and ZXing on the middle
    enlarged 22.
  - ZXing read passes with the dark squares at 170 to 200 that jsQR missed.
  - Neither read under a strong glare stripe, where the squares are pure white.
- **Fixes for over-bright screens.** Simulated light spreading from the white
  into the dark squares, at six brightness levels.
  - A strong darkening curve (gamma 5) took ZXing from 6 to 9 reads of 9 at
    moderate glow, and from 0 to 3 at strong glow. It loses passes at normal
    brightness, so it's a view of its own and doesn't replace the plain one.
  - Thickening the dark squares didn't help.
  - Stretching contrast locally helped jsQR a little.
  - Nothing reads a fully blown-out screen.
- **Speed.** Asking ZXing for Aztec as well as QR costs no measurable time per
  frame.
- **Earlier (December 20):** on synthetic blurred frames, jsQR, WeChat's
  decoder and ZXing read about the same. WeChat's upscaler helped only on clean
  frames.

## Wallets

- **Brightness:** no pass setting changes or locks it. Apple Wallet turns the
  screen to full brightness on barcode passes, so expect bright screens at the
  door.
- **QR size:** the wallet draws the code at a fixed size, so a code with more
  squares has smaller squares and reads worse from a distance. Fewer squares
  help.

## Aztec vs QR

Both wallets support Aztec, and ZXing reads it (jsQR doesn't).

**Grid sizes by code format:**

| Code | QR, EC M | QR, EC H | Aztec, 23% EC | Aztec, 33% EC |
|---|---|---|---|---|
| DH27-H012 (codes on main) | 21x21 | 21x21 | 15x15 | 19x19 |
| DH27-AB-3F9A2C (longer format the scanner also accepts) | 21x21 | 25x25 | 19x19 | 19x19 |

The wallet picks the error correction (EC), not us. 23% is the default of
Apple's Aztec generator, but nobody has checked that Wallet uses it.

**Results:**

- **Simulation:** 100 frames per code, 5 distances by 5 brightness levels, with
  every code drawn across the same width.
  - Aztec 15x15 read 72.
  - QR 21x21 read 47.
  - Aztec 19x19 read 37.
  - The 15x15 Aztec read from farther away and on brighter screens.
- **On the glasses:** all 8 Aztec examples read, in 2 to 14 s, including the
  19x19 ones.
  - Once ZXing was in, the QR examples mostly read too.
  - Under glare, Aztec read in 10 to 14 s against 56 s for QR. Those two runs
    didn't happen in the same conditions.

**Before switching passes to Aztec:**

1. Rerun QR example 16 and Aztec example 24 back to back.
2. Put a real Aztec test pass in Apple Wallet and Google Wallet and count the
   squares.
3. Keep codes short: the longer format loses the 15x15 size.
4. Teach the check-in desk's scanner to read Aztec.
5. Reissue passes already sent.

## Not tested yet

- **The new reader (December 29) on the glasses.** Run the scan test again
  with `tools/phone-passes.html` and compare it with round 3.
- **The printed-code fallback on the glasses:**
  - how close the pass has to be;
  - whether Tesseract.js's Web Worker runs in the Mentra WebView. The phone
    logs `[dh] ui: OCR didn't load` if it doesn't.

- **5 fps instead of 10.** At the same bitrate each frame gets more data, and
  the stream may hold 1280x720 more often.
- **Real phones** instead of the Mac screen, and the venue's lighting. A lit
  room should overexpose screens less than a dark one.
- **Android as the reading phone.** All of these tests read on an iPhone.

## Running the scan test again

1. **Start the app.** In this folder, run `bun run dev`, then scan the dev QR
   in the Mentra app.
2. **Start the laptop relay.** Run MediaMTX on the Mac and set the relay
   address on the app's Glasses tab.
3. **Open the test page.** Serve it from `tools/` with
   `python3 -m http.server 5196`, then open `/phone-passes.html`.
   - Set the screen to full brightness and use full screen.
   - The page is to scale on a 14-inch or 16-inch MacBook Pro. Other screens
     are only roughly to scale.
4. **Log what's on screen.** Each example requests `/mark?ex=N&code=X`, so the
   server log shows when each example came up. Match that against the
   check-ins.
