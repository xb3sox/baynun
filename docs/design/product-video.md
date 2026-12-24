# Baynun product video · #280 and #967

The landing page has no video since #1057. The next one is #1084. The steps below stay for
that recording. The editor still writes the website loop to `apps/web/public/media/`,
which nothing on the site uses today.

Record the Arabic RTL dashboard in direction F. The website uses separate light and dark takes of the real app. Keep each frame a single crop, with no compositing, recolouring or audio. Social cuts stay light.

## Storyboard

| Wide loop | Portrait 15 s | Portrait 30 s | Action and edit                                                                                                                                                              |
| --------- | ------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–4 s     | 0–3 s         | 0–5 s         | Open on the baynun wordmark and new agent form. Show «مساعد العطور», Arabic selected, then submit.                                                                           |
| 4–8 s     | 3–6 s         | 5–10 s        | Cut directly to «لصق نص» in step 2. Hold «سياسة التوصيل» and «يستغرق التوصيل إلى جدة من يومين إلى ثلاثة أيام عمل.» Cut past indexing to the same title marked «جاهز».        |
| 8–11 s    | 6–7.5 s       | 10–14 s       | Ask «كم يستغرق التوصيل إلى جدة؟» in the playground.                                                                                                                          |
| 11–15 s   | 7.5–11 s      | 14–22 s       | Hold the Arabic answer and [1] together for the poster. Show the matching passage alongside it on desktop. On portrait, select [1] «سياسة التوصيل» to open the source sheet. |
| 15–20 s   | 11–15 s       | 22–30 s       | Cut to a different customer in the inbox asking about sold-out oud. Show the waiting state, takeover and staff reply. Only the wide loop returns to the dashboard header.    |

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

After seeding, apply the fictional names to the disposable database only. With the default local ports and credentials, run the following from the repo root. Check for two `UPDATE 1` results. The script targets the default owner email.

```powershell
$env:PGCLIENTENCODING = "UTF8"
psql -h localhost -p 54329 -U baynun -d baynun -v ON_ERROR_STOP=1 -f apps/web/scripts/product-video-names.sql
```

2. In terminal B, use the rebuilt production app.

```powershell
pnpm with-env pnpm --filter web start --hostname localhost --port $env:PORT
```

3. In terminal C, start the worker that indexes the pasted policy.

```powershell
pnpm with-env pnpm --filter @workspace/worker dev
```

4. Once both are ready, return to terminal A. Confirm the owner can access `baynun-demo` and `demo_conv_c07` is waiting. Record once. This creates an agent, adds the policy and sends a real inbox reply. Re-seeding alone does not reset takeover state. Login stays off camera. The recorder prints the raw WebM path under `apps/web/.playwright/product-video/`.

```powershell
$env:VIDEO_LAYOUT = "wide"
$env:VIDEO_THEME = "light"
pnpm with-env pnpm --filter @workspace/db exec tsx --tsconfig ../../apps/web/tsconfig.json ../../apps/web/scripts/record-product-video.ts
```

## Finish

- For the dark website take, restore the same clean seeded snapshot with fictional names before recording again. Keep `VIDEO_LAYOUT=wide` and set `$env:VIDEO_THEME = "dark"` in terminal A. Reset it to `"light"` before portrait capture.
- In `apps/web/scripts/edit-product-video.ts`, update the corresponding take path and select frames on the normalized 20 fps timeline. Match the shared shot lengths and crops. End the dark submit shot before the spinner. Check the waiting question and reply before the inbox scrolls. Use the same opening frame at both ends.
- Run `node apps/web/scripts/edit-product-video.ts loop-dark` for dark only or `node apps/web/scripts/edit-product-video.ts loop` for light only. Review `apps/web/.playwright/product-video/review/final-loop-dark.png` alongside `final-loop.png` and inspect the shorter cuts separately.
- The player follows the theme class on `html`, including system changes. It reserves the frame before hydration, requests only the matching poster and adds sources on Play. A theme change stops playback and returns to the new poster.
- For portrait, restore a clean seeded snapshot with the names applied, or prepare a fresh database and repeat the name updates. Run the same command with `$env:VIDEO_LAYOUT = "portrait"`. The new take is 1080 × 1920 at 25 fps. It opens the agent and thread directly and scrolls to the customer's question.
- Rebuild each social cut independently with `node apps/web/scripts/edit-product-video.ts 15` or `node apps/web/scripts/edit-product-video.ts 30`. Both keep the native pixel width. Use one contiguous crop per frame. Hold the enabled «أنشئ الوكيل» button and cut before the spinner.
- Show the source sheet at 9–11 s and 18–22 s respectively. Keep the customer question under the preceding caption. Start the takeover caption on the staff status at 12.5 s and 26 s respectively, then show the filled composer and sent reply. The internal note is synthetic.
- The recorder uses a daytime browser time zone without changing the clock. Trim the default website tab, toast transitions and loading frames. Keep the inbox cut distinct from the private test.
- Trim loading frames and browser or development overlays. Review every frame for personal details, keys and outdated branding. Exclude the contact panel and account details. Verify the quote matches the pasted policy and the staff reply appears.
- Export silent 20 s VP9 WebM and H.264 MP4 (yuv420p, fast start) at 960 × 540 and 20 fps, plus a WebP poster at 13 s. Use `apps/web/public/media/product-demo.*` and `product-demo-dark.*`. Pad dark shots with the page colour (#141416). Check each file stays under 400,000 bytes and the loop reads clearly at landing-page size.
- Burn [15 s captions](./product-video-15.ar.srt) and [30 s captions](./product-video-30.ar.srt) into separate 9:16 MP4 cuts using FFmpeg's subtitles filter with libass and an Arabic font. Keep the bottom 15% clear. Check Arabic joining, reading order and line breaks against the footage. Verify lengths, frame dimensions and absence of audio with ffprobe.
