# Baynun product video · #280

Capture plan only. Recording awaits both local env files. Use a fresh Arabic RTL take of the approved direction F dashboard in light mode. No previous footage, simulated UI or audio.

## Storyboard

| Wide loop | Portrait 15 s | Portrait 30 s | Action and edit                                                                                                                                              |
| --------- | ------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0–4 s     | 0–3 s         | 0–5 s         | Open on the Baynun wordmark and new agent form. Show «مساعد العطور», Arabic selected, then submit.                                                           |
| 4–8 s     | 3–6 s         | 5–10 s        | Show the store URL. Cut from submit to the successful page count, removing crawl time.                                                                       |
| 8–11 s    | 6–8.5 s       | 10–14 s       | Ask «كم يستغرق التوصيل إلى جدة؟» in the playground.                                                                                                          |
| 11–15 s   | 8.5–11 s      | 14–22 s       | Hold the delivery answer and citation together. Open [1] on the quoted sentence. Use the answer frame for the poster.                                        |
| 15–20 s   | 11–15 s       | 22–30 s       | Cut to a different customer in the inbox asking about sold-out oud. Show the waiting state, takeover and staff reply. Cut back on the same dashboard header. |

## Capture

1. Confirm `.env` and `apps/web/.env.local` exist. Use a disposable local demo workspace with synthetic account details only. Set `AI_CHAT_PROVIDER=offline` and `AI_EMBEDDING_PROVIDER=offline` in every terminal before starting services. The recorder checks its own environment only.
2. Run `pnpm services:start`, then `pnpm with-env pnpm -F @workspace/db db:migrate`. On a fresh database run `db:seed` for `@workspace/auth` and `@workspace/db` through the same wrapper. Run `pnpm with-env pnpm -F @workspace/db db:seed:demo` last. Confirm the seeded org owner can access `baynun-demo` and the perfume conversation `demo_conv_c07` is waiting.
3. Start `pnpm --filter web dev` on localhost port 3000 and `pnpm with-env pnpm --filter @workspace/worker dev` separately. Install Chromium with `pnpm --filter web exec playwright install chromium` if needed.
4. Set `VIDEO_SITE` to a public, crawlable HTTPS page you control with the single demo fact «يستغرق التوصيل إلى جدة من يومين إلى ثلاثة أيام عمل.» The seed's reserved example domain cannot be crawled. Use a clean URL without credentials, tracking or customer information.
5. Run the command below from the repo root with the seeded password supplied through the local environment. The recorder signs in off camera and writes raw WebM under ignored `apps/web/.playwright/product-video/`. It creates an agent and sends a real reply in the local demo inbox. Re-seeding alone does not reset takeover state.

```sh
pnpm with-env pnpm --filter @workspace/db exec tsx --tsconfig ../../apps/web/tsconfig.json ../../apps/web/scripts/record-product-video.ts
```

## Finish

- For portrait, reframe the wide take shot by shot around the active control, keeping the RTL text intact. Alternatively use `VIDEO_LAYOUT=portrait` on a fresh disposable seed for a 432 × 768 take. Check the citation panel and inbox controls at phone width.
- Trim loading frames and browser or development overlays. Review every frame for personal details, keys and outdated branding. Exclude the contact panel and account details. Verify the quote matches the site and the staff reply appears.
- Export muted 20 s VP9 WebM and H.264 MP4 (yuv420p, fast start) plus a WebP poster to `apps/web/public/media/product-demo.*`. Start at 960 × 540, 20 fps and 145 kb/s two-pass video. Check each file stays under 400,000 bytes and the loop reads clearly at landing-page size.
- Burn [15 s captions](./product-video-15.ar.srt) and [30 s captions](./product-video-30.ar.srt) into separate 9:16 MP4 cuts using FFmpeg's subtitles filter with libass and an Arabic font. Keep the bottom 15% clear. Check Arabic joining, reading order and line breaks against the footage. Verify lengths, frame dimensions and absence of audio with ffprobe.
