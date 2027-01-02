# Reader benchmark

This benchmark compares the reader the glasses app used until December 29
with the pipeline in `src/reader`. It uses synthetic wallet passes as the
glasses would see them. Everything is deterministic and runs offline. All
names and codes are fake.

```sh
cd packages/glasses-checkin
bun tools/bench/bench.ts 40 12        # old vs new: 40 clips per video size, 12 frames each (about 10 min)
bun tools/bench/bench.ts 16 8 light   # light passes only
bun tools/bench/explore.ts 40 2       # every box attempt on every frame (how BOX_ATTEMPTS was chosen)
tools/bench/ocr-bench.sh 20           # the printed-code fallback (Tesseract, runs under Node)
bun tools/bench/peek.ts /tmp/peek     # a few frames as PNGs, to eyeball the simulation
```

## The camera model (`render.ts`, `scenes.ts`)

Each frame is built in five steps:

1. **The pass.** Drawn with Apple's layout (`tools/phone-passes.html`): a
   150 pt QR code in its white box. Dark pass = green card on black; light
   pass = light-gray card on a light screen.
2. **Projection.** Pinhole camera, 62° across 1280 px, about 2 ft away
   (±15%). Yaw and pitch up to ±25°, roll up to ±15°.
3. **Screen light.** A screen at full brightness in a dim room, then:
   - overexposure ×1 to ×4 (auto-exposure doesn't help: the screen is a
     small part of the frame);
   - lens blur, and bloom around bright areas;
   - glare (in 30% of scenes) and a little motion blur.
4. **Clipping and output.** Clipped to 8 bits, with sensor noise. Then
   resized to the stream size and JPEG-compressed (quality 55 to 85).
5. **Clips.** Each frame of a clip gets new noise and a little head movement.

At 2 ft a module is about 2 px at 1280x720, 1.5 px at 960x540 and 1 px at
640x360. Overexposure and blur together lift the dark modules toward white,
the way the photos from the glasses look.

The model was tuned until the old reader read about as often as it did on
the glasses (TESTING.md, round 3): well at 1280x720, rarely below. It's a
model, not the glasses. Trust the gaps between old and new more than the
absolute numbers.

## Results (December 29)

`bench.ts 40 12`: 40 clips per video size, 12 frames each (1.5 s at the
phone's 8 reads a second). The old reader reports its first read. The new one
reports a code once two frames agree.

| Video | Old: read in the clip | New: read in the clip | Wrong codes (old / new) | Frames read (old / new) | Median time to a code (old / new) | Median decode ms a frame, laptop (old / new) |
|---|---|---|---|---|---|---|
| 1280x720 | 58% (23/40) | **68% (27/40)** | 0 / 0 | 16% / 58% | 625 / **250 ms** | 11.8 / 5.3 (p90 15 / 35) |
| 960x540 | 8% (3/40) | **45% (18/40)** | 0 / 0 | 1% / 22% | 625 / **375 ms** | 7.4 / 18.6 (p90 12 / 28) |
| 640x360 | 0% | 0% | 0 / 0 | 0% / 0% | – | 3.1 / 13.5 (p90 4 / 19) |

By pass style:

| Video | Dark pass (old / new, of 30) | Light pass (old / new, of 10) |
|---|---|---|
| 1280x720 | 20 / 22 | 3 / 5 |
| 960x540 | 3 / 15 | 0 / 3 |

What this says:

- **Biggest gain at 960x540.** The stream drops to 960x540 when bandwidth is
  short. The old reader almost never read there; the new one reads about
  half the clips.
- **At 1280x720 the new reader is faster.** It reads 58% of frames instead of
  16%, so two agreeing frames come sooner than the old reader's one lucky
  frame.
- **640x360 is out of reach** at 2 ft: a module is about 1 px.
- **Timing.** The laptop times are per frame, in Bun. A phone is perhaps 3 to
  5 times slower. The pipeline stops starting attempts after 60 ms a frame,
  and the read loop waits twice the read time between frames.

### Printed-code fallback (`ocr-bench.sh 20`)

20 dark passes per distance at 1280x720. Each one gets up to 4 frames, about
0.7 s apart. Two frames must agree on the code and the name. Then the
function's name check (`nameMatches`) runs against a fake roster of 400.

| Distance | Correct check-in | Rejected (nothing happens) | Wrong check-in | Median OCR ms a frame, laptop |
|---|---|---|---|---|
| 2 ft | 0 | 20 | 0 | 23 |
| 1.5 ft | 0 | 20 | 0 | 32 |
| 1 ft | 0 | 20 | 0 | 35 |
| 9 in | 6 | 14 | 0 | 47 |

- **No wrong check-ins at any distance.** Across all 159,600 pairs of
  different fake people, no two different names pass the name check.
- **It only reads close up.** At 2 ft the printed name and code are 2 to 3
  pixels tall at 1280x720, too small for Tesseract. At about 9 inches they're
  about 8 pixels tall and it starts to read.
- **What it's for:** a pass whose QR code won't read at all (glare right on
  it, a cracked screen), held up close.

## How the attempts were chosen

`explore.ts` ran 15 candidate treatments of the rectified box on the same
frames. The candidates:

- gamma 2, 3, 4 and 6;
- contrast stretch;
- CLAHE-style local normalisation;
- Sauvola thresholding at several windows;
- a fixed threshold just under the code's white;
- thickening dark modules;
- ZXing's three binarizers;
- jsQR.

Then a greedy pick: the treatment that read the most frames, then the one
that read the most frames the earlier picks missed, and so on.

At 1280x720 (80 frames) the old reader's turns read 25 frames. All box
treatments together read 34.

- **Gamma 3 with ZXing's local binarizer** read the most frames on its own,
  at every size.
- **Near-white threshold, plain, gamma 6 and jsQR** each added frames.
- **Thickening dark modules hurt:** the problem is blur, not thin modules.

At 960x540 the old reader read 2 frames; the box treatments read 14. At
640x360 nothing read: a module is about 1 px.

Tested and left out:

- **Averaging three aligned frames** (rectified boxes, registered and
  averaged). It added one scene in 40 at each size, not worth the time a
  frame.
- **Super-resolution models** (WeChat's, OpenCV's). These aren't
  deterministic image processing, and there's no maintained browser build.
