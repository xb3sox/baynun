# Baynun — Design system (v2)

Purpose: design system: tokens, type, motion, components. Last reviewed: 2026-12-15.

The design tokens and component defaults every Baynun screen builds on.
Direction: calm, precise, warm. Ink, one indigo (#2B2788) and an off-white
paper (design system approved 2026-12-18, #271/#873; it replaced brand B of
2026-12-01), designed Arabic-first and right-to-left first. Brand voice and
naming live in [BRAND.md](./BRAND.md). The reasoning behind the direction is in
[archive/audit/03-ux-design.md](./archive/audit/03-ux-design.md) section 4.

## Where the tokens live

| What                                                        | File                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Colour tokens (light and dark), the source of truth         | `packages/ui/shared/src/styles/themes/colors/baynun.ts`                                 |
| Generated CSS variables (do not edit by hand)               | `packages/ui/shared/src/styles/themes/variables.css`                                    |
| Tailwind mapping, radius, shadow, motion, micro type        | `packages/ui/shared/src/styles/globals.css`                                             |
| Base layer: focus outline colour, line-height, Arabic rules | `packages/ui/web/src/styles/globals.css`                                                |
| Fonts (next/font) and the per-locale font stack             | `apps/web/src/modules/common/layout/base.tsx`, `apps/web/src/assets/styles/globals.css` |

After editing `baynun.ts`, regenerate the CSS:

```sh
cd packages/ui/shared && pnpm exec tsx ./src/styles/themes/build.ts
```

There is one theme, `baynun` (`ThemeColor.BAYNUN`, also the default of
`NEXT_PUBLIC_THEME_COLOR` and `EMAIL_THEME`). The TurboStarter colour presets
are gone. Users still choose light, dark or system.

## Colour tokens (hex, OKLCH `L C H`)

| Token                                    | Light                                                    | Dark                                              | Use                                                     |
| ---------------------------------------- | -------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------- |
| `background`                             | #F7F5F0 (0.97 0.007 88.6)                                | #141416 (0.192 0.004 286)                         | Page canvas                                             |
| `foreground`                             | #141416 (0.192 0.004 286)                                | #F7F5F0 (0.97 0.007 88.6)                         | Body text                                               |
| `card` / `popover`                       | #F7F5F0 (0.97 0.007 88.6)                                | card #1C1C20 (0.228 0.008 285.8), popover #242429 | Raised surfaces                                         |
| `primary`                                | #2B2788 (0.349 0.155 276.5)                              | #A3A2FF (0.75 0.133 283.2)                        | Primary actions, links, active nav                      |
| `primary-foreground`                     | #F7F5F0 (0.97 0.007 88.6)                                | #0D006A (0.243 0.16 269.7)                        | Text on primary                                         |
| `secondary`                              | #EAE6DD (0.926 0.013 86.8)                               | #2E2E34 (0.304 0.011 285.7)                       | Secondary buttons                                       |
| `muted`                                  | #F1EEE7 (0.95 0.01 87.5)                                 | #1C1C20 (0.228 0.008 285.8)                       | Quiet fills                                             |
| `muted-foreground`                       | #5D5952 (0.466 0.012 81.8)                               | #ADA9A2 (0.736 0.011 81.8)                        | Secondary text, captions                                |
| `accent`                                 | #ECEBF6 (0.944 0.015 290.3)                              | #26255A (0.298 0.093 280)                         | Hover and selected rows                                 |
| `accent-foreground`                      | #2B2788 (0.349 0.155 276.5)                              | #CFCEFF (0.868 0.068 285.8)                       |                                                         |
| `success`                                | #2E6049 (0.447 0.067 162)                                | #86C9A8 (0.782 0.083 162.3)                       | Resolved, connected                                     |
| `warning`                                | #8A5A1A (0.509 0.099 69.3)                               | #E2B56E (0.798 0.103 77.8)                        | Handoff, window closing                                 |
| `destructive`                            | #BA1A1A (0.506 0.193 27.7)                               | #FFB4AB (0.838 0.089 26.8)                        | Errors, delete                                          |
| `info`                                   | #2B2788 (0.349 0.155 276.5)                              | #A3A2FF (0.75 0.133 283.2)                        | Citations, notices                                      |
| `ai`                                     | #ECEBF6 (0.944 0.015 290.3)                              | #222150 (0.278 0.084 280.4)                       | Indigo tint for AI-authored bubbles                     |
| `ai-foreground`                          | #2B2788 (0.349 0.155 276.5)                              | #CFCEFF (0.868 0.068 285.8)                       |                                                         |
| `border`                                 | #E2DDD4 (0.899 0.013 82.4)                               | #2A2A30 (0.287 0.011 285.7)                       | Hairlines                                               |
| `input`                                  | #858076 (0.6 0.016 82.8)                                 | #797983 (0.58 0.014 285.7)                        | Control boundaries (3:1)                                |
| `ring`                                   | #2B2788 (0.349 0.155 276.5)                              | #A3A2FF (0.75 0.133 283.2)                        | Focus outline (solid)                                   |
| `success/warning/destructive-foreground` | #F7F5F0                                                  | #0F2219 / #2B1F08 / #3D1512                       | Text on status fills                                    |
| `chart-1..5`                             | primary, success, warning, destructive, muted-foreground | same roles                                        | Series                                                  |
| `sidebar`                                | #F1EEE7 (0.95 0.01 87.5)                                 | #101012 (0.174 0.004 286)                         | Sidebar surface; its other tokens reuse the roles above |

The accent family (`primary`, `accent`, `ai`, `ring`, `info`) is one indigo,
hue ~276. Notes:

- **`ring` is solid** (a 2 px outline, UX-16), never translucent.
- **Dark `destructive-foreground` is ink, not white**, so the lifted red keeps
  AA (9.41:1).
- **`card` equals `background` in light**: cards separate by border, not fill.
- The night band and the landing stages are not generated colours; they live
  in `themes/brand.css` (see [Brand surfaces](#brand-surfaces)).

### Contrast (WCAG 2.x, computed)

Computed with the WCAG relative-luminance formula after converting each OKLCH
token to 8-bit sRGB (gamut-clipped, as the browser renders it). Text needs
4.5:1. Non-text (focus ring, chart marks) needs 3:1.

Light:

| Pair                                                 | Hex               | Ratio                               |
| ---------------------------------------------------- | ----------------- | ----------------------------------- |
| primary-foreground on primary                        | #F7F5F0 / #2B2788 | 11.02:1                             |
| muted-foreground on background                       | #5D5952 / #F7F5F0 | 6.39:1                              |
| muted-foreground on card                             | #5D5952 / #F7F5F0 | 6.39:1                              |
| muted-foreground on muted                            | #5D5952 / #F1EEE7 | 6.01:1                              |
| foreground on background                             | #141416 / #F7F5F0 | 16.89:1                             |
| card-foreground on card                              | #141416 / #F7F5F0 | 16.89:1                             |
| secondary-foreground on secondary                    | #141416 / #EAE6DD | 14.77:1                             |
| accent-foreground on accent                          | #2B2788 / #ECEBF6 | 10.17:1                             |
| muted-foreground on accent (selected rows)           | #5D5952 / #ECEBF6 | 5.90:1                              |
| ai-foreground on ai                                  | #2B2788 / #ECEBF6 | 10.17:1                             |
| success-foreground on success                        | #F7F5F0 / #2E6049 | 6.68:1                              |
| warning-foreground on warning                        | #F7F5F0 / #8A5A1A | 5.42:1                              |
| destructive-foreground on destructive                | #F7F5F0 / #BA1A1A | 5.93:1                              |
| info-foreground on info                              | #F7F5F0 / #2B2788 | 11.02:1                             |
| primary on background (links)                        | #2B2788 / #F7F5F0 | 11.02:1                             |
| success / warning / destructive / info on background |                   | 6.68 / 5.42 / 5.93 / 11.02:1        |
| sidebar-foreground on sidebar                        | #141416 / #F1EEE7 | 15.88:1                             |
| sidebar-primary-foreground on sidebar-primary        | #F7F5F0 / #2B2788 | 11.02:1                             |
| sidebar-accent-foreground on sidebar-accent          | #141416 / #EAE6DD | 14.77:1                             |
| ring on background / card (non-text)                 | #2B2788           | 11.02 / 11.02:1                     |
| chart-1..5 on card (non-text)                        |                   | 11.02 / 6.68 / 5.42 / 5.93 / 6.39:1 |
| input on background / muted / secondary (non-text)   | #858076           | 3.60 / 3.39 / 3.15:1                |
| border on background (decorative, below 3:1)         | #E2DDD4           | 1.24:1                              |

Dark:

| Pair                                                 | Hex               | Ratio                               |
| ---------------------------------------------------- | ----------------- | ----------------------------------- |
| primary-foreground on primary                        | #0D006A / #A3A2FF | 7.48:1                              |
| muted-foreground on background                       | #ADA9A2 / #141416 | 7.86:1                              |
| muted-foreground on card                             | #ADA9A2 / #1C1C20 | 7.26:1                              |
| muted-foreground on muted                            | #ADA9A2 / #1C1C20 | 7.26:1                              |
| foreground on background                             | #F7F5F0 / #141416 | 16.89:1                             |
| card-foreground on card                              | #F7F5F0 / #1C1C20 | 15.59:1                             |
| secondary-foreground on secondary                    | #F7F5F0 / #2E2E34 | 12.38:1                             |
| accent-foreground on accent                          | #CFCEFF / #26255A | 9.32:1                              |
| muted-foreground on accent (selected rows)           | #ADA9A2 / #26255A | 6.00:1                              |
| ai-foreground on ai                                  | #CFCEFF / #222150 | 9.94:1                              |
| success-foreground on success                        | #0F2219 / #86C9A8 | 8.66:1                              |
| warning-foreground on warning                        | #2B1F08 / #E2B56E | 8.50:1                              |
| destructive-foreground on destructive                | #3D1512 / #FFB4AB | 9.41:1                              |
| info-foreground on info                              | #0D006A / #A3A2FF | 7.48:1                              |
| primary on background (links)                        | #A3A2FF / #141416 | 8.03:1                              |
| success / warning / destructive / info on background |                   | 9.58 / 9.70 / 10.84 / 8.03:1        |
| sidebar-foreground on sidebar                        | #F7F5F0 / #101012 | 17.44:1                             |
| sidebar-primary-foreground on sidebar-primary        | #0D006A / #A3A2FF | 7.48:1                              |
| sidebar-accent-foreground on sidebar-accent          | #F7F5F0 / #242429 | 14.18:1                             |
| ring on background / card (non-text)                 | #A3A2FF           | 8.03 / 7.42:1                       |
| chart-1..5 on card (non-text)                        |                   | 7.42 / 8.84 / 8.95 / 10.00 / 7.26:1 |
| input on background / card / secondary (non-text)    | #797983           | 4.27 / 3.94 / 3.13:1                |
| border on background (decorative, below 3:1)         | #2A2A30           | 1.29:1                              |

Every text pair, focus ring, chart mark and control boundary passes.
`input` draws the edge of fields, checkboxes, radios, selects and switch
tracks, so it meets WCAG 1.4.11 (3:1) against every surface a control sits on
(background, card, popover, muted, secondary, accent, sidebar, sidebar-accent)
in both themes (#271, #946); `theme-contrast.test.ts` in `packages/ui/web`
enforces it. `border` stays a
hairline below 3:1: it only separates cards and sections, which 1.4.11 does
not cover. Never draw a control's only boundary with `border`. Translucent tints (`bg-primary/10` and the like)
are not in this table; check them with axe when a screen uses them.

Solid buttons keep these ratios on hover. The primary and destructive
buttons use their `-foreground` token and darken (light) or lighten (dark)
on hover by mixing 15 % of `foreground` into the fill, which only raises the
contrast with the label. A translucent hover (`bg-primary/80`) would drop the
light primary button to about 3.9:1, so do not use one on filled buttons.

## Typography

| Role                           | Family               | Weights                                         | Loaded as                         |
| ------------------------------ | -------------------- | ----------------------------------------------- | --------------------------------- |
| Arabic and UI                  | IBM Plex Sans Arabic | 400, 500, 600, 700 (`arabic` + `latin` subsets) | `--font-arabic`                   |
| Latin text                     | Commissioner         | variable                                        | `--font-latin`                    |
| Mono (IDs, code, token counts) | Source Code Pro      | 500                                             | `--font-mono` (not preloaded)     |
| Display (h1, h2, landing)      | Albert Sans          | variable, used at 500 and 600 (Latin only)      | `--font-display` → `font-heading` |

Plex, Commissioner and Source Code Pro load through `next/font/google`;
Plex and Commissioner use `display: optional`, Source Code Pro `swap`.
Albert Sans (SIL OFL 1.1) loads with `display: optional` and no preload
(a hero-only preload would download a second font file; not taken until
measured). A late swap re-wraps the large hero heading (CLS 0.18 on a throttled phone), so on a slow first visit
headings stay in Plex/Commissioner for that view. Albert Sans has no Arabic,
so Arabic headings draw in Plex.
`--heading-face` names the real faces first so the next/font Arial fallback
doesn't draw Arabic headings while the font loads.

`--font-sans` is a stack, not one face. Arabic pages lead with Plex Sans
Arabic, then Commissioner. Other locales lead with Commissioner and keep Plex
next in the stack for any Arabic text.

Rules:

- Body line-height 1.6 (Latin), 1.75 for Arabic (`body:lang(ar)`).
- Never letter-space Arabic. Right-to-left content (`[dir="rtl"]`) resets `letter-spacing` to 0, and it
  overrides `tracking-*` utilities on right-to-left content. LTR islands
  (`dir="ltr"`, such as phone and OTP fields) keep their tracking.
- Scale (rem, 1.2 ratio): 0.75 / 0.875 / 1 (body) / 1.125 / 1.25 / 1.5 /
  1.875 / 2.25 / 3. Marketing H1 clamps between 3.5 and 4.5.
- Display headings: weight 600, tracking -0.03em at most on Latin, none on
  Arabic; Arabic display line-height 1.3 to 1.35.
- Two-tone headline: the lead clause in ink and the continuation in
  `--brand-highlight` (indigo; the glow inside the night band). The split is
  at the first comma or full stop of the real sentence.
- No eyebrow or kicker label above a heading; the heading carries itself.
- Micro type: `text-2xs` (0.6875 rem) and `text-3xs` (0.625 rem) for
  metadata and badges. Never `text-[10px]` or `text-[11px]`.
- Tabular numbers (`tabular-nums`) for metrics.

## Shape, elevation, motion

- **Radius:** base `--radius: 0.375rem` (6 px). `rounded-sm` 2 px, `md` 4 px,
  `lg` 6 px, `xl` 10 px, `2xl` 14 px. Pills only for chips and badges.
- **Elevation:** flat and border-led. `shadow-sm` is a 1 px ink hairline
  under raised cards; `shadow-lg` is a hairline ring only (no drop) for
  popovers, the widget and stage cards. Never coloured glows. Tokens:
  `--elevation-sm`, `--elevation-lg` in `themes/brand.css`.
- **Scrim:** modal overlays (dialog, sheet, drawer) use `bg-(--scrim)`, one
  40% black value for both themes, defined in `themes/brand.css`.
- **Motion:** `--duration-micro` 120 ms (hover, press), `--duration-enter`
  200 ms (popover, dialog), `--duration-sheet` 280 ms (sheets, drawers). One
  easing, `ease-baynun` = `cubic-bezier(0.2, 0.8, 0.2, 1)`. Use them as
  `duration-(--duration-enter) ease-baynun`. Animate opacity and transform
  only, never delay LCP content, at most one ambient loop per screen.
  `prefers-reduced-motion` is honoured globally.
- **Landing motion:** the same curve and one rise distance, `--rise`
  (0.75 rem), for every entrance: headline words, chat pop-ins, section
  reveals and bento mini UIs. Reveals come from the inline start (`--dir`
  flips them in RTL: from the right). Arabic animates per word, never per
  letter. Everything is server-rendered in its final state and plays once;
  under reduced motion, or without `animation-timeline` support, the final
  state shows with no motion. Nothing loops longer than 5 s.

## Landing formula

Six sections, in this order (#94, #281); nav and footer are not counted:

1. **Hero** (#278): neutral background, real product windows, the scripted
   demo. The page's one ambient loop, with a keyboard pause control; static
   under reduced motion.
2. **Video** (#280): a static poster; playback starts only on an explicit
   Play, never beside a playing hero. Left out until the clip is approved.
3. **Feature tabs** (#279): Train → Answer → Hand off → Leads, the
   `#how-it-works` target.
4. **Saudi-ready** (night band): riyals, workspace isolation, allowed
   domains, WhatsApp "coming soon"; each line follows its claim flag
   (`config/claims.ts`). No prices on the landing.
5. **FAQ**: copy from #114, kept in step with the JSON-LD.
6. **Final CTA** on the indigo stage.

The waitlist form (#582) sits above the FAQ while signups are gated; it is a
form, not a story section. Header and footer show the horizontal lockup
(mark + live-text wordmark, BRAND §1.1); every nav and footer target is at least 24 px.

**Banned on the landing:** fake logos, quotes or numbers (until
`hasCustomerProof`); compliance badges or "compliant" wording; SAR prices;
a second autoplaying player; icon-library marks as the logo; Latin UI
strings on Arabic pages (emails and version numbers are data, set in
`<bdi dir="ltr">`); gradient blobs, grain and glass; more than 4 blurred
layers or 8 font sizes; review flags that work in production (the hero's
`?motion=force` is development-only; `?direction` never lands).

## Brand surfaces

Defined in `packages/ui/shared/src/styles/themes/brand.css`.

- **Night band** (`.night dark`): a constant ink band in both themes
  (the dark palette, #873), for the landing hero and the security beat. Text
  16.89:1, muted 7.86:1. Its primary, ring and highlight are the glow.
- **Glow** (`--glow`, `bg-glow`, `text-glow`; ink `--glow-foreground`): the
  brighter indigo for dark surfaces only, the same in both themes. Glow on
  night 8.03:1, on the night card 7.42:1; ink on glow 7.48:1. It is the
  only accent on the night; status colours (warning, success) keep their
  meaning there.
- **Paper** (`.paper`): pins the light tokens on a product surface placed on
  the night (the hero chat widget), so it reads as on a customer's site.
- **Stages** (`.stage`, `.stage stage-saffron`): saturated panels behind
  product scenes only; page chrome stays neutral. A fine 8-fold lattice (a
  hairline grid plus a 45° grid, meeting as eight-point stars) and a dot
  grain, all CSS gradients, faded towards the centre with a mask; hidden in
  forced-colours mode. Product cards on a stage keep `bg-card`.

| Stage           | Light   | Dark    | Caption ink on stage       |
| --------------- | ------- | ------- | -------------------------- |
| `stage-indigo`  | #2B2788 | #1F1D5C | paper, 11.02 / 13.88:1     |
| `stage-saffron` | #F5EDE0 | #33270F | warning ink, 5.08 / 7.70:1 |

`stage-saffron` is the warning-tint family (surface `#F5EDE0` / `#33270F`, ink
`#8A5A19` / `#E2B56E`); the approved system has no saffron hue, and the token
name stays so components keep working.

axe reports text over the lattice as "incomplete", not as a pass, so these
pairs are computed by hand. Worst case, with text directly on a lattice line
(13 % white on indigo, 12 % ink on the warning tint), light / dark: indigo 7.66 /
9.47:1 (sRGB mix), warning tint 4.33 / 5.96:1 (light is below AA on a lattice
line, so keep only large or bold text on `stage-saffron`).

## Focus

Button, input, select, tabs and switch show a solid 2 px outline in `--ring`
with a 2 px offset on `:focus-visible`
(`focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`).
No translucent focus rings. The ring measures at least 7.2:1 against the
page in both themes. Inputs and selects also turn their border to `--ring`.

## Direction

`<html>` gets `lang` and `dir` from the locale (`rtl` for Arabic), and
Base UI's `DirectionProvider` wraps the app providers. Use logical utilities
only (`ms-*`, `pe-*`, `text-start`, `border-s`); `pnpm lint:rtl` guards this.
Mirror directional icons (arrows, chevrons, send, reply) in RTL; never mirror
check, play, clock or brand marks.

## Component states

Every interactive component handles: default, hover, focus, active,
disabled, loading or skeleton, empty (with a next step), success, error,
validation error (inline), permission denied, session expired, offline,
retry, partial failure.

## App system (dashboard)

One set of parts for every dashboard page (#287). The Agents list is the
reference page.

- **Shell:** the sidebar always shows the main nav. Sections with children
  (Customers → Leads, Appointments) open as a nested sub-list, never a
  swapped-in sub-nav. It collapses to icons on desktop and becomes a sheet on
  mobile. The top bar shows the full workspace name (2 lines on mobile).
- **Page header:** `PageHeader`
  (`apps/web/src/modules/common/layout/dashboard/page-header.tsx`) on every
  page: one `h1`, an optional description and status, actions at the inline
  end (primary last), tabs or a sub-nav below. Settings pages use it through
  `SettingsHeading`, which shows the settings layout's section tabs below the
  title (`SettingsTabsProvider`; a select on phones). Exceptions: the inbox list pane (its `h1` sits in the
  pane), the hosted chat, and admin pages, which keep `DashboardHeader`.
  `page-header.test.ts` fails when a dashboard route renders no
  `PageHeader` (redirect-only pages and the listed exceptions are skipped).
- **Surfaces:** two card weights only.
  - `raised` (default `Card`): `bg-card` plus a border, for a section.
  - `flat` (`<Card variant="flat">`): `bg-muted/60`, no border, for a tile
    inside or beside a section, such as a metric.
  - Never put a raised card inside a raised card. A grid of cards fills its
    columns: no full-width card with an empty half.
- **Spacing:** `gap-6` between page blocks, `gap-4` inside a section,
  `gap-2` within a group (labels, chips, button rows).
- **Actions:** primary = `default` (filled), secondary = `outline`, tertiary
  = `ghost`, one primary per view. A primary action is never a text link;
  `link` is for inline prose only. The same action keeps the same style on
  every page.
- **Settings (#292):** labelled sections (`SettingsCard`), each with one
  save bar (`SettingsCardFooter`) kept near its fields. One `DangerZone` per
  page, last: a quiet bordered list, each action a `destructive-outline`
  button behind a confirm dialog; never a tinted box. A blocked action shows
  why, with a link, instead of a disabled red button. Settings tables under
  10 rows drop their filters and pager. Time zones show the localized city
  and zone name, never the raw IANA id.
- **Customer-facing (#293):** the hosted chat is full height: a slim bar
  (the business's logo or brand colour, its name, the "وكيل ذكي" chip),
  then the chat, with the empty state pinned just above the composer.
  Suggested prompts, follow-ups and sources are pills; a source pill is a
  book, `[n]` and the name (the landing's Source pill). The widget (vanilla,
  ≤ 20 KB gz) mirrors this in its own CSS: AI chip in the header, the same
  greeting, source pills. Auth is `login-04`: the form, and the landing's
  promise plus the chat on paper on the night stage (lg+).
- **Empty states:** `EmptyState` (`@workspace/ui-web/empty-state`): an icon,
  one sentence, and one action (create for a fresh list, "clear filters" for
  a filtered one). Errors use the same shape with a retry action.
- **Status:** `Badge` with one tinted style per meaning (`success`,
  `destructive`, `secondary` for neutral). Status is never colour alone: it
  always has a word.
- **Filters:** a search field plus a chip row that scrolls sideways with a
  fade hint. Dates use `DateRangePicker` (`@workspace/ui-web/date-range-picker`,
  a Calendar in a Popover, localized, Latin digits), never a native
  `mm/dd/yyyy` input. A single date (e.g. rescheduling an appointment) uses
  `DatePicker` from the same entry, next to a `type="time"` field when a time
  is needed. Filter state lives in the URL (`nuqs`).
- **Numbers:** Latin digits and `tabular-nums` in both locales. Show "No data
  yet" rather than a zero that only means nothing was recorded.
