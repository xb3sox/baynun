# Product video (#280)

A 20-second silent loop for the Arabic landing page. A shopper asks about gift
wrapping, checks whether she can speak to someone and leaves a message for the
gift card. The store owner can see which source the agent used and where Sara
took over the conversation.

## Files for owner review

Each asset lives under `apps/web/public/media/` and stays below 400,000 bytes.

| File                       |   Bytes | Format                 |
| -------------------------- | ------: | ---------------------- |
| `product-demo.webm`        | 328,066 | VP9                    |
| `product-demo.mp4`         | 390,375 | H.264 High, fast start |
| `product-demo-poster.webp` |  24,572 | Lossless WebP          |

Both video files are 1280 × 800, 24 fps, 480 frames, progressive 4:2:0,
BT.709 and 20.000 seconds long. Neither contains an audio stream.
This is a new edit for review against [#752](https://github.com/xb3sox/wasil/pull/752).
The dark theme alternate, the longer launch film and the 9:16 versions with
Arabic text are separate review assets. Only the three files above are
intended for the website.

## Story

| Seconds       | What to look for                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 0–2.25        | The opening question asks where the answer about gift wrapping came from.                                                    |
| 2.25–5.25     | The operator names the store agent مساعد عبير and clicks create.                                                             |
| 5.25–8        | The example store address is entered and the operator selects اقرأ موقعي.                                                    |
| 8–12.375      | A cut returns to the prepared inbox. At 9.625 s, the operator opens the cited sentence about a card with a personal message. |
| 12.375–14.375 | Noura explicitly asks to speak to a person about the card.                                                                   |
| 14.375–16.125 | Sara selects تولّي المحادثة and the assignment changes.                                                                      |
| 16.125–19.833 | Sara asks what to write. Noura replies with a dedication for her mother.                                                     |
| 19.833–20     | The first shot returns. The last source frame is identical to the first.                                                     |

## Provenance and limits

The footage comes from Playwright captures of the local Arabic dashboard at
`9e8840f`. The recording used an isolated development database with sample
records for عطور عبير. The people, store, policy, messages and timestamps are
fictional. The interface is labelled بيانات تجريبية. No customer messages,
real contact details, keys or landing-page mock-ups were used.

The site address uses the reserved `.example` domain. The cut from the form to
the inbox skips data preparation. The reply and citation are sample records
shown by the actual interface. No live crawl or model inference took place.
The takeover and staff reply were exercised in the local product. A prepared
shopper message supplies the dedication. Timing is editorial and does not
measure product latency.

HyperFrames and GSAP control the camera, edits, type and pointer. The UI
regions use uniform crops from the original captures. All text outside the
interface remains legible without audio.

## Verification and placement

- Both deliveries passed full decoding and frame, duration, colour, stream and
  size checks. The lossless poster matches source frames 0 and 479.
- First-to-last decoded luma SSIM was 0.993393 for VP9 and 0.997587 for H.264.
  Lossy compression explains the remaining difference.
- The owner reviews the final file under [#280](https://github.com/xb3sox/wasil/issues/280).
  [#281](https://github.com/xb3sox/wasil/issues/281) owns loading, playback,
  a keyboard-accessible pause control and the reduced-motion poster state.
  This change adds no application code or runtime package.

Suggested Arabic alternative text for the placement is
«تسأل نورة عن تغليف هدية. يفتح المتجر مصدر الردّ، ثم تتولّى سارة المحادثة بعد طلب نورة وتستقبل نصّ الإهداء. بيانات تجريبية.»
