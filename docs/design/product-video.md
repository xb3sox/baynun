# Product video (#280)

Short muted loop of the real dashboard for the landing page. #281 places it in the page.

## Files

| File                                             | Size   | Use                                        |
| ------------------------------------------------ | ------ | ------------------------------------------ |
| `apps/web/public/media/product-demo.webm`        | 345 KB | VP9, 1280×800, 24 fps, 20 s loop, muted    |
| `apps/web/public/media/product-demo.mp4`         | 357 KB | H.264 fallback, same cut                   |
| `apps/web/public/media/product-demo-poster.webp` | 33 KB  | First frame, so the loop starts seamlessly |

The 9:16 cuts for Reels, TikTok and Snapchat (15 s and 30 s, Arabic captions
burned in, Saudi register per `docs/marketing/launch-calendar.md`) are
social-only. They are not served by the site, so they are not in this repo.
They are attached to the PR for the owner's review.

## Story (20 s)

1. Create an agent: pick "online store", name it, create (0–7.4 s).
2. Add the website on the knowledge step, then the website source shown as
   ready on the agent's knowledge page (7–9.8 s).
3. An inbox answer with its cited source opened (9.4–13 s).
4. Handoff: a conversation waiting for staff, a teammate takes over and replies
   (12.7–20 s). The camera ends wide so the loop cuts back to the start cleanly.

## How it was made

- Data: `db:seed` + `db:seed:demo` (fictional store "عطور عبير" and contacts).
  For the recording only, the local workspace was renamed to "عطور عبير" and the
  seed owner to "سارة", so no Latin placeholder names appear on screen. No real
  people, keys or personal data are shown.
- AI: offline provider (`AI_CHAT_PROVIDER=offline`). No paid API was called.
- Capture: Playwright driving the local dev server, recorded with a CDP
  screencast at device pixels (desktop 1280×800 @1.5x, phone 432×768 @2.5x).
  Dev overlays (Next.js, TanStack devtools) are hidden. A soft dot shows the
  cursor.
- Cut: HyperFrames (`hyperframes@0.10.41`): trims, playback speed, punch-ins,
  short crossfades. Web files encoded two-pass with ffmpeg.

## Known limits

- The website crawl can't reach a fictional domain from a local machine, so
  scene 2 shows the URL entered on the onboarding step, then the seeded website
  source on the knowledge page (a hard cut between two agents with the same
  name).
- The offline provider shows a "no AI model" banner in the playground, so the
  cited answer comes from a seeded inbox conversation, not a live playground
  question.
- Recorded in light mode, Arabic only.
