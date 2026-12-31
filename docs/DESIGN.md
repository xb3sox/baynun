# Baynun: design system

Purpose: how the look is built in code: token files, focus, direction, app layout. Last reviewed: 2026-12-31.

[BRAND.md](./BRAND.md) holds the look itself: colours, contrast, type sizes, spacing,
radius, the evidence line, components, icons and images. This page does not repeat
it. If the two disagree, BRAND.md wins.

The owner approved this look on 2026-12-30
([ADR-024](./decisions/ADR-024-design-system-2026-12-30.md)) and the home page on
2026-12-31.

## Where the tokens live

| What                                                            | File                                                                                    |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Colour tokens (light and dark), the source of truth             | `packages/ui/shared/src/styles/themes/colors/baynun.ts`                                 |
| Generated CSS variables (do not edit by hand)                   | `packages/ui/shared/src/styles/themes/variables.css`                                    |
| Tailwind mapping, radius, motion, text floor                    | `packages/ui/shared/src/styles/globals.css`                                             |
| Heading face, type scale, logo colour, elevation, mixed colours | `packages/ui/shared/src/styles/themes/brand.css`                                        |
| The website's own colours and sizes                             | `apps/web/src/modules/marketing/layout/site.module.css`                                 |
| Base layer: focus outline colour, line-height, Arabic rules     | `packages/ui/web/src/styles/globals.css`                                                |
| Fonts (next/font) and the per-locale font stack                 | `apps/web/src/modules/common/layout/base.tsx`, `apps/web/src/assets/styles/globals.css` |

After editing `baynun.ts`, regenerate the CSS:

```sh
cd packages/ui/shared && pnpm exec tsx ./src/styles/themes/build.ts
```

There is one theme, `baynun` (`ThemeColor.BAYNUN`, also the default of
`NEXT_PUBLIC_THEME_COLOR` and `EMAIL_THEME`). Users choose light, dark or system.

## Colour tokens

The main roles, their values and their ratios are in [BRAND.md](./BRAND.md#41-colour).
The rest reuse those roles:

| Token                                               | Light                                           | Dark                                            |
| --------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------- |
| `accent-foreground`                                 | #312BA6                                         | #CFCDFF                                         |
| `ai-foreground`                                     | #28238C                                         | #DCDBFF                                         |
| `ring`                                              | #4A44D6                                         | same as `primary`                               |
| `info`                                              | same as `primary`                               | same as `primary`                               |
| `success` / `warning` / `destructive` `-foreground` | #FFFFFF                                         | #08251A / #2B1C04 / #3B0D0C                     |
| `chart-1..5`                                        | #4A44D6 / #1D8A5A / #C9781A / #C0232C / #8C8D99 | #9A97FF / #6FD3A2 / #F0B765 / #FF9D97 / #A4A5B1 |
| `sidebar-accent`                                    | #E7E7EC                                         | #1F1F25                                         |
| `sidebar-border`                                    | #E2E2E8                                         | #232329                                         |

`card` is white on a slightly grey `background`; a hairline and a faint shadow separate them.

### Contrast

Ratios for the pairs that BRAND.md does not list, computed the same way:

| Pair                                                   | Light                              | Dark                               |
| ------------------------------------------------------ | ---------------------------------- | ---------------------------------- |
| `muted-foreground` on `card`                           | 6.22:1                             | 7.17:1                             |
| `muted-foreground` on `accent`                         | 5.42:1                             | 6.01:1                             |
| `ai-foreground` on `ai`                                | 10.70:1                            | 10.92:1                            |
| `-foreground` on `success` / `warning` / `destructive` | 5.85 / 5.85 / 5.97:1               | 8.93 / 9.18 / 8.43:1               |
| `sidebar-accent-foreground` on `sidebar-accent`        | 14.49:1                            | 14.67:1                            |
| `ring` on `card`                                       | 6.80:1                             | 6.88:1                             |
| `chart-1..5` on `card`                                 | 6.80 / 4.34 / 3.40 / 5.97 / 3.29:1 | 6.88 / 9.60 / 9.73 / 8.77 / 7.17:1 |

- `input` draws the edge of every control, so it meets 3:1 on every surface a control
  sits on (WCAG 1.4.11, #946). `theme-contrast.test.ts` in `packages/ui/web` enforces it.
- Translucent tints such as `bg-primary/10` are not covered. Check them with axe.
- Never use a translucent hover (`bg-primary/80`) on a filled button: it lowers the
  label's contrast. Use `bg-primary-hover`.
- `warning-tint` and `panel-edge` are mixed from the tokens above in `themes/brand.css`,
  so they follow each theme. `bg-primary-hover` is mixed in the class itself
  (`globals.css`), so it also follows a customer's brand colour set on one element, as in
  hosted chat. The same test covers their pairs.
- Forced colours drop fills. Filled buttons draw an edge there, and a selected chip or
  source pill takes the system's selection colours.

## Typography

Typefaces, weights and sizes: [BRAND.md](./BRAND.md#42-type). In code:

| Family               | Variable                             | Loading                                        |
| -------------------- | ------------------------------------ | ---------------------------------------------- |
| Geist                | `--font-latin`                       | `display: optional`, preloaded                 |
| IBM Plex Sans Arabic | named in the stack                   | `display: optional`, preloaded on Arabic pages |
| Source Code Pro      | `--font-mono`                        | `display: swap`, no preload                    |
| Alan Sans            | named in `--head`, website headlines | `display: optional`, preloaded                 |

- All font files are in the project, so a build that cannot reach Google Fonts looks the same.
- `optional` avoids a late font swap that re-wraps the large headline (CLS 0.18 on a
  slowed phone). A slow first visit keeps the fallback for that view.
- `font-heading` reads `--heading-face`, which names the real faces first, so the
  next/font Arial fallback does not draw Arabic headings.
- One stack serves both languages: Geist, then Plex. Geist has no Arabic letters, so
  Arabic text falls to Plex while digits and Latin names stay in Geist.
- Sizes with a role are utilities: `type-h1`, `type-h2`, `type-band`, `type-closing`,
  `type-quote`, `type-record`, `type-lead`, `type-body`, `type-title`, `type-message`.
  Each sets size, line height and weight for the page's language. They are not named
  `text-*` because `cn` would drop them as unknown colours. `type-message` sits in the
  components layer, so a text size set on a bubble wins. Do not mix the other roles
  with a `text-*` size.
- Messages use `type-message` everywhere, the inbox too. Sizes: BRAND §4.2.
- `data-surface="site"` on a region sets the site line height; the app is the default.
- `[dir="rtl"]` resets `letter-spacing` to 0 and overrides `tracking-*`. Left-to-right
  islands such as phone and code fields keep theirs.
- `text-xs`, `text-2xs` and `text-3xs` are all the brand minimum, 0.8125rem. Use
  `text-xs` in new work.
- Numbers are tabular everywhere, from the base layer.

## Shape, elevation, motion

- **Radius:** the base is `--radius: 0.5rem` (8 px). `rounded-sm` is 4 px (tags, menu
  items), `rounded-md` 8 px (buttons, fields), `rounded-lg` 10 px (tiles, menus),
  `rounded-xl` 14 px (cards, dialogs) and `rounded-2xl` 18 px (large pictures).
  Use `rounded-full` for round controls. Chat bubbles use `rounded-bubble` with
  `bubble-corner-start` or `bubble-corner-end`: the corner follows the page, not the
  direction of the message.
- **Elevation:** `shadow-sm` is the faint shadow of cards and controls, `shadow-lg` the
  real one of what floats (`--elevation-sm`, `--elevation-lg` in `themes/brand.css`).
- **Scrim:** dialogs, sheets and drawers use `bg-(--scrim)`, 40% black in both themes.
- **Motion:** `--duration-micro` 120 ms (hover, press), `--duration-enter` 200 ms
  (popover, dialog), `--duration-sheet` 280 ms (sheets, drawers), all with
  `ease-baynun` = `cubic-bezier(0.2, 0.8, 0.2, 1)`. Write
  `duration-(--duration-enter) ease-baynun`. The home page
  films and scenes have their own timing, in `home.module.css`.
- Animate opacity and transform only. Never delay the largest content on the page.
  `prefers-reduced-motion` is honoured globally.

## Home page

In `apps/web/src/modules/marketing/home/`, approved 2026-12-31. Copy: [BRAND.md](./BRAND.md#12-message).

1. **Header:** `apps/web/src/modules/marketing/layout/header/`, shared by every marketing page.
2. **Opening:** headline, text, two buttons, then a row of four example shops, one film open
   at a time.
3. **Try it on your shop:** the visitor's shop link starts the real demo.
4. **Four scenes:** answers, no answer, appointment request, a person takes over.
5. **Prices.** Wording follows
   [MARKETING_HONESTY.md](./MARKETING_HONESTY.md#prices-without-online-payment-121).
6. **Questions.** The structured data reads the same list (`faq-items.ts`).
7. **Invite form** (`#waitlist`), then the footer.

A film loads only when the page is idle, the row is on screen and its card is open, and
never by itself with reduced motion or data saving. Keep each film file under 500 KB.

Rules:

- Every example carries «مثال توضيحي» / "Example".
- No invented logos, quotes or numbers (until `hasCustomerProof`), and no compliance
  badges or "compliant" wording.
- No English interface text on Arabic pages. Set emails and version numbers in
  `<bdi dir="ltr">`.
- Every link and button in the header and footer is at least 44 px tall.
- The page renders in its finished state on the server. Motion only adds to it.
- Review flags never work in production.

## Evidence line

No screen uses it today ([BRAND.md](./BRAND.md#44-the-evidence-line)). The component stays,
with its test: `EvidenceLine`, `EvidenceWords` and `EvidenceLanding`
(`@workspace/ui-web/evidence-line`), drawn in `packages/ui/web/src/styles/evidence.css`.

## Inbox

- **Order:** the server puts waiting customers first, longest wait on top. The wait starts
  at the latest handoff message (`WAIT_START_SYSTEM_MESSAGES`), or when the conversation
  began if there is none. Pins only order the rest.
- **Notices never cover the reply box**: toasts sit above it (`--composer-height`), so a
  failed send can be tried again at once. Offline, a phone's open conversation starts
  below the notice (`--offline-height`).
- **Rows keep their place** while the pointer presses, moves or scrolls or keys are used in
  the list, and 5 seconds after (`useHeldOrder`), so a tap opens the row it pressed. Opening a row ends it. New text shows at once. A button
  under the list applies the new places, and says when a customer is waiting.
- **Header:** one 64 px row; larger text may wrap it. The way back to the list is there in
  every state (`ThreadBar`): loading, error, not found, no permission.
  The main action stays visible and the rest, Resolve included, is in the "..." menu. The
  record column is inline from 1440 px, a sheet below.
- **Waiting state in the header:** below 1440 px the words have their own line and the time
  is beside the name; from 1440 px they share the line. Labels show from 1440 px. The words
  keep 16 px or more to spare with text 10% wider, because fonts differ between systems.
- **Phone:** an open conversation hides the dashboard's top bar, so messages get at least
  60% of the screen. The same test thread shows 5 whole messages at 390 px (2 before) and
  4 at 1440 px (3 before), with the larger text.
- **Status:** `HandlingStatus`, a word in the status colour with an icon, not a badge.
- **Sources:** a pill for each stored passage or web page. An AI answer without one has
  no pill and no label.

## Focus

Button, input, select, tabs and switch show the
[brand focus outline](./BRAND.md#45-components) on `:focus-visible`
(`focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`).
No translucent focus rings. On a field (input, textarea, select, code box) the same
outline lies on the border, which turns to `--ring` (`-outline-offset-1`): one frame, not two.

## Direction

`<html>` gets `lang` and `dir` from the locale (`rtl` for Arabic), and
Base UI's `DirectionProvider` wraps the app providers. Use logical utilities
only (`ms-*`, `pe-*`, `text-start`, `border-s`); `pnpm lint:rtl` guards this.
Which icons mirror: [BRAND.md](./BRAND.md#46-icons-images-and-motion).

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
  `SettingsHeading`; the list of sections sits beside them (`SettingsFrame`), above the
  title where the page is narrow. Exceptions: the inbox list pane (its `h1` sits in the
  pane) and the hosted chat.
  `page-header.test.ts` fails when a dashboard route renders no
  `PageHeader` (redirect-only pages and the listed exceptions are skipped).
- **Surfaces:** two card weights only.
  - `raised` (default `Card`): `bg-card` plus a border, for a section.
  - `flat` (`<Card variant="flat">`): `bg-muted/60`, no border, for a tile
    inside or beside a section, such as a metric.
  - Never put a raised card inside a raised card. A grid of cards fills its
    columns: no full-width card with an empty half.
- **Spacing:** `gap-6` for blocks, `gap-4` for sections, `gap-2` for groups,
  as in the [spacing rule](./BRAND.md#43-spacing-and-radius).
- **Actions:** primary = `default` (filled), secondary = `outline`, tertiary
  = `ghost`, one primary per view. A primary action is never a text link;
  `link` is for inline prose only. The same action keeps the same style on
  every page.
- **Settings (#292):** labelled sections (`SettingsCard`) and one save bar per page
  (`UnsavedChanges`), which asks before leaving. Switches save at once. One `DangerZone` per
  page, last: a quiet bordered list, each action a `destructive-outline`
  button behind a confirm dialog; never a tinted box. A blocked action shows
  why, with a link, instead of a disabled red button. Settings tables under
  10 rows drop their filters and pager. Time zones show the localized city
  and zone name, never the raw IANA id.
- **Customer-facing (#293):** the hosted chat is full height: a slim bar
  (the business's logo or brand colour, its name, the "وكيل ذكي" chip),
  then the chat, with the empty state pinned just above the composer.
  Suggested prompts and follow-ups are chips; sources use
  `SourcePill` (page icon and name; the number stays in its accessible name). The widget (vanilla,
  ≤ 20 KB gz) mirrors this in its own CSS: AI chip in the header, the same
  greeting, source pills. Auth is `login-04`: the form, and the brand
  promise with a sample chat beside it (lg+).
- **Empty states:** `EmptyState` (`@workspace/ui-web/empty-state`). The action
  is "create" for a fresh list and "clear filters" for a filtered one. Errors use the same shape with a retry action.
- **Controls:** default buttons are 36 px, `sm` 32 px, `lg` 48 px, all at least 44 px on
  phones. `xs` (28 px) is only for dense toolbars. Filters and suggestions use `Chip`,
  counts use `Count`.
- **Status:** in tables, `Badge` with one tinted style per meaning (`success`,
  `destructive`, `secondary` for neutral). In rows and headers, coloured text.
- **Filters:** `ListToolbar`: a search field, one Filter button and a chip per active filter.
  Dates use `DateRangePicker` (`@workspace/ui-web/date-range-picker`,
  a Calendar in a Popover, localized, Latin digits), never a native
  `mm/dd/yyyy` input. A single date (e.g. rescheduling an appointment) uses
  `DatePicker` from the same entry, next to a `type="time"` field when a time
  is needed. Filter state lives in the URL (`nuqs`).
- **Numbers:** show "No data
  yet" rather than a zero that only means nothing was recorded.
