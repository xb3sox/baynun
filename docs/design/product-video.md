# Baynun product video · #280

Capture plan only. Record a fresh take of the baynun dashboard in Arabic RTL, direction F, light mode. Use the real local UI throughout, with no previous footage, simulated UI or audio.

## Storyboard

| Wide loop | Portrait 15 s | Portrait 30 s | Action and edit                                                                                                                                                                                                            |
| --------- | ------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–4 s     | 0–3 s         | 0–5 s         | Open on the baynun wordmark and new agent form. Show «مساعد العطور», Arabic selected, then submit.                                                                                                                         |
| 4–8 s     | 3–6 s         | 5–10 s        | Cut to Add sources → Paste text. Show «سياسة التوصيل» and «يستغرق التوصيل إلى جدة من يومين إلى ثلاثة أيام عمل.» Submit, then cut past indexing to the same title marked «جاهز».                                            |
| 8–11 s    | 6–8.5 s       | 10–14 s       | Ask «كم يستغرق التوصيل إلى جدة؟» in the playground.                                                                                                                                                                        |
| 11–15 s   | 8.5–11 s      | 14–22 s       | Hold the answer and [1] together for the poster. Keep the offline provider’s English lead-in. Select [1] «سياسة التوصيل» and hold the full Arabic sentence in the side panel (already selected on desktop) or phone sheet. |
| 15–20 s   | 11–15 s       | 22–30 s       | Cut to a different customer in the inbox asking about sold-out oud. Show the waiting state, takeover and staff reply. Cut back on the same dashboard header.                                                               |

## Capture

Use an already configured checkout and a fresh disposable local database with synthetic accounts. Supply `SEED_PASSWORD` through the local environment for both seeding and recording. Set `SEED_EMAIL` if overriding the seed default. The recorder derives the owner’s +org-owner address.

From the repo root, run this block in **each** PowerShell terminal. Choose the same free port throughout (default 3000). The recorder accepts only a port on localhost and checks both providers in its own process. Use only the offline worker with this database.

```powershell
$env:AI_CHAT_PROVIDER = "offline"
$env:AI_EMBEDDING_PROVIDER = "offline"
$env:PORT = "3000"
$env:URL = "http://localhost:$env:PORT"
$env:NEXT_PUBLIC_URL = $env:URL
```

1. In terminal A, prepare the database and Chromium.

```powershell
pnpm services:start
pnpm with-env pnpm --filter @workspace/db db:migrate
pnpm with-env pnpm --filter @workspace/auth db:seed
pnpm with-env pnpm --filter @workspace/db db:seed
pnpm with-env pnpm --filter @workspace/db db:seed:demo
pnpm --filter web exec playwright install chromium
```

2. In terminal B, start the web app.

```powershell
pnpm with-env pnpm --filter web dev --hostname localhost --port $env:PORT
```

3. In terminal C, start the worker that indexes the pasted policy.

```powershell
pnpm with-env pnpm --filter @workspace/worker dev
```

4. Once both are ready, return to terminal A. Confirm the owner can access `baynun-demo` and `demo_conv_c07` is waiting. Record once. This creates an agent, adds the policy and sends a real inbox reply. Re-seeding alone does not reset takeover state. Login stays off camera. The recorder prints the raw WebM path under `apps/web/.playwright/product-video/`.

```powershell
pnpm with-env pnpm --filter @workspace/db exec tsx --tsconfig ../../apps/web/tsconfig.json ../../apps/web/scripts/record-product-video.ts
```

## Finish

- For portrait, reframe the wide take shot by shot around the active control, keeping the RTL text intact. Alternatively use `VIDEO_LAYOUT=portrait` on a fresh disposable seed for a 432 × 768 take. Check the citation panel and inbox controls at phone width.
- Trim loading frames and browser or development overlays. Review every frame for personal details, keys and outdated branding. Exclude the contact panel and account details. Verify the quote matches the pasted policy and the staff reply appears.
- Export muted 20 s VP9 WebM and H.264 MP4 (yuv420p, fast start) plus a WebP poster to `apps/web/public/media/product-demo.*`. Start at 960 × 540, 20 fps and 145 kb/s two-pass video. Check each file stays under 400,000 bytes and the loop reads clearly at landing-page size.
- Burn [15 s captions](./product-video-15.ar.srt) and [30 s captions](./product-video-30.ar.srt) into separate 9:16 MP4 cuts using FFmpeg's subtitles filter with libass and an Arabic font. Keep the bottom 15% clear. Check Arabic joining, reading order and line breaks against the footage. Verify lengths, frame dimensions and absence of audio with ffprobe.
