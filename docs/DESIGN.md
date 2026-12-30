# Baynun: design system

Purpose: how the look is built in code: token files, focus, direction, app layout. Last reviewed: 2026-12-24.

[BRAND.md](./BRAND.md) holds the look itself: colours, contrast, type sizes, spacing,
radius, the evidence line, components, icons and images. This page does not repeat
it. If the two disagree, BRAND.md wins.

The owner approved direction A, "Evidence", on 2026-12-24. The tokens and shared
parts follow in #1056 and the landing page in #1057. Where this page describes older
code that is still running, it says so.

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
`NEXT_PUBLIC_THEME_COLOR` and `EMAIL_THEME`). Users choose light, dark or system.

## Colour tokens

The main roles, their values and their ratios are in [BRAND.md](./BRAND.md#41-colour).
The rest reuse those roles:

| Token                                               | Light                                                              | Dark                        |
| --------------------------------------------------- | ------------------------------------------------------------------ | --------------------------- |
| `card`                                              | same as `background`                                               | #1C1C20                     |
| `popover`                                           | same as `background`                                               | #242429                     |
| `accent-foreground`, `ai-foreground`                | same as `primary`                                                  | #CFCEFF                     |
| `ring`, `info`                                      | same as `primary`                                                  | same as `primary`           |
| `success` / `warning` / `destructive` `-foreground` | #F7F5F0                                                            | #0F2219 / #2B1F08 / #3D1512 |
| `chart-1..5`                                        | `primary`, `success`, `warning`, `destructive`, `muted-foreground` | same roles                  |
| `sidebar`                                           | same as `muted`                                                    | #101012                     |
| `sidebar-accent`                                    | same as `secondary`                                                | #242429                     |

`card` equals `background` in light, so cards separate by border, not fill.

### Contrast

Ratios for the pairs that BRAND.md does not list, computed the same way:

| Pair                                                   | Light                               | Dark                                |
| ------------------------------------------------------ | ----------------------------------- | ----------------------------------- |
| `muted-foreground` on `card`                           | 6.39:1                              | 7.26:1                              |
| `muted-foreground` on `accent`                         | 5.90:1                              | 6.00:1                              |
| `accent-foreground` on `accent`                        | 10.17:1                             | 9.32:1                              |
| `ai-foreground` on `ai`                                | 10.17:1                             | 9.94:1                              |
| `-foreground` on `success` / `warning` / `destructive` | 6.68 / 5.42 / 5.93:1                | 8.66 / 8.50 / 9.41:1                |
| `sidebar-foreground` on `sidebar`                      | 15.88:1                             | 17.44:1                             |
| `sidebar-accent-foreground` on `sidebar-accent`        | 14.77:1                             | 14.18:1                             |
| `ring` on `card`                                       | 11.02:1                             | 7.42:1                              |
| `chart-1..5` on `card`                                 | 11.02 / 6.68 / 5.42 / 5.93 / 6.39:1 | 7.42 / 8.84 / 8.95 / 10.00 / 7.26:1 |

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

| Family               | Variable         | Loading                         |
| -------------------- | ---------------- | ------------------------------- |
| IBM Plex Sans Arabic | `--font-arabic`  | `display: optional`, no preload |
| Commissioner         | `--font-latin`   | `display: optional`, no preload |
| Source Code Pro      | `--font-mono`    | `display: swap`, no preload     |
| Albert Sans          | `--font-display` | `display: optional`, no preload |

- `optional` avoids a late font swap that re-wraps the large headline (CLS 0.18 on a
  slowed phone). A slow first visit keeps the fallback for that view.
- `font-heading` reads `--heading-face`, which names the real faces first, so the
  next/font Arial fallback does not draw Arabic headings.
- `--font-sans` is one stack for both languages: Commissioner, then Plex. Commissioner
  has no Arabic letters, so Arabic text falls to Plex while digits and Latin names stay
  in Commissioner.
- Sizes with a role are utilities: `type-h1`, `type-h2`, `type-band`, `type-closing`,
  `type-quote`, `type-record`, `type-lead`, `type-body`, `type-title`, `type-message`.
  Each sets size, line height and weight for the page's language. They are not named
  `text-*` because `cn` would drop them as unknown colours. `type-message` sits in the
  components layer, so a text size set on a bubble wins. Do not mix the other roles
  with a `text-*` size.
- Messages use `type-message` everywhere, the inbox too (#1058): 18 px on desktop, 16 px
  on a phone (BRAND §4.2).
- `data-surface="site"` on a region sets the site line height; the app is the default.
- `[dir="rtl"]` resets `letter-spacing` to 0 and overrides `tracking-*`. Left-to-right
  islands such as phone and code fields keep theirs.
- `text-xs`, `text-2xs` and `text-3xs` are all the brand minimum, 0.8125rem. Use
  `text-xs` in new work.
- Numbers are tabular everywhere, from the base layer.

## Shape, elevation, motion

- **Radius:** the base is `--radius: 0.375rem` (6 px, `rounded-lg`). BRAND.md says where
  [each radius](./BRAND.md#43-spacing-and-radius) is used. `rounded-sm` is 4 px (tags);
  `rounded-md` to `rounded-4xl` are all 6 px. Use `rounded-full` for round controls.
  Chat bubbles use `rounded-bubble` with `bubble-corner-start` or `bubble-corner-end`:
  the corner follows the page, not the direction of the message.
- **Elevation:** `shadow-sm` and `shadow-lg` are hairlines, not drop shadows
  (`--elevation-sm`, `--elevation-lg` in `themes/brand.css`).
- **Scrim:** dialogs, sheets and drawers use `bg-(--scrim)`, 40% black in both themes.
- **Motion:** `--duration-micro` 120 ms (hover, press), `--duration-enter` 200 ms
  (popover, dialog), `--duration-sheet` 280 ms (sheets, drawers), all with
  `ease-baynun` = `cubic-bezier(0.2, 0.8, 0.2, 1)`. Write
  `duration-(--duration-enter) ease-baynun`. The one exception is the evidence line,
  which has [its own timing](./BRAND.md#46-icons-images-and-motion).
- Animate opacity and transform only. Never delay the largest content on the page.
  `prefers-reduced-motion` is honoured globally.

## Landing page

Built in #1057, in `apps/web/src/modules/marketing/home/`. Copy: [BRAND.md](./BRAND.md#12-message).

1. **Header:** logo, links, language, sign in, "Request an invite".
2. **Opening:** headline, text, two buttons, then the picture: four customer messages
   joined to the home panel. All four rows show on the first phone screen.
3. **Inbox:** one large product view on an indigo band.
4. **Four abilities:** answers, appointment request, your steps, no answer. Each shows
   the chat and what the team sees, and each has its own layout.
5. **Prices:** ruled rows, not cards. Wording follows
   [MARKETING_HONESTY.md](./MARKETING_HONESTY.md#prices-without-online-payment-121).
6. **Questions.**
7. **Invite form** (`#waitlist`). Every "Request an invite" button on the marketing pages leads
   here, whether sign-up is open or invite-only. Signed-in visitors get the dashboard instead.
8. **Closing** indigo band with the button, then the footer.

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

One component: `EvidenceLine`, `EvidenceWords` and `EvidenceLanding`
(`@workspace/ui-web/evidence-line`), drawn in `packages/ui/web/src/styles/evidence.css`.
When and how to use it: [BRAND.md](./BRAND.md#44-the-evidence-line).

- `place` picks the layout: `section`, `picture`, `no-source` or `inbox`.
- `relation` is required: it is the sentence screen readers get. The drawing is CSS only.
- Set `hasWordsAfter` when other words follow the last kept one.
- The line is cut at the component's own edges. Do not put it in a scrolling row.
- When the message wraps and the kept words are not on its last line, the fall starts at
  the foot of the bubble, under the start of those words. It never crosses the text.

Not in the component. The landing page draws the first three for itself, in
`home/landing.module.css`; move them here when a second page needs them:

- **Several fields from one message:** in the component, every kept phrase shares one run
  and one record.
- **The whole conversation:** the elbow from the first message past the replies.
- **The closing band:** the last phrase running into the button.
- **The inbox:** no record field stores which customer words it came from (leads and
  appointments point at the AI's reply), so the inbox draws no line. It needs a stored link
  first.
- **Words after the last kept one outside the inbox:** `hasWordsAfter` works only with
  `place="inbox"`, from 1024 px. Elsewhere the kept words must end the message.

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
  The main action stays visible, one more from 1280 px and two from 1440 px, and the rest
  is in the menu. Their icons show from 1536 px; the main one also from 640 to 1023 px. The
  record column (316 px) is inline from 1440 px, a sheet below.
- **Waiting state in the header:** below 1440 px the words have their own line and the time
  is beside the name; from 1440 px they share the line. Labels show from 1440 px. The words
  keep 16 px or more to spare with text 10% wider, because fonts differ between systems.
- **Phone:** an open conversation hides the dashboard's top bar, so messages get at least
  60% of the screen. The same test thread shows 5 whole messages at 390 px (2 before) and
  4 at 1440 px (3 before), with the larger text.
- **Status:** `HandlingStatus`, a word in the status colour with an icon, not a badge.
- **Sources:** a pill for each stored passage or web page. An AI answer without one has
  no pill and no label.

## Brand surfaces

The indigo band uses `--stage-indigo` with `--stage-indigo-ink`, flat. The older night, glow
and pattern surfaces are gone (#1057); do not bring them back.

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
- **Spacing:** `gap-6` for blocks, `gap-4` for sections, `gap-2` for groups,
  as in the [spacing rule](./BRAND.md#43-spacing-and-radius).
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
  Suggested prompts and follow-ups are chips; sources use
  `SourcePill` (page icon and name; the number stays in its accessible name). The widget (vanilla,
  ≤ 20 KB gz) mirrors this in its own CSS: AI chip in the header, the same
  greeting, source pills. Auth is `login-04`: the form, and the brand
  promise with a sample chat beside it (lg+).
- **Empty states:** `EmptyState` (`@workspace/ui-web/empty-state`). The action
  is "create" for a fresh list and "clear filters" for a filtered one. Errors use the same shape with a retry action.
- **Controls:** default and `sm` buttons are 40 px, `lg` 48 px, all at least 44 px on
  phones. `xs` (32 px) is only for dense toolbars. Filters and suggestions use `Chip`,
  counts use `Count`.
- **Status:** in tables, `Badge` with one tinted style per meaning (`success`,
  `destructive`, `secondary` for neutral). In rows and headers, coloured text.
- **Filters:** a search field plus a chip row that scrolls sideways with a
  fade hint. Dates use `DateRangePicker` (`@workspace/ui-web/date-range-picker`,
  a Calendar in a Popover, localized, Latin digits), never a native
  `mm/dd/yyyy` input. A single date (e.g. rescheduling an appointment) uses
  `DatePicker` from the same entry, next to a `type="time"` field when a time
  is needed. Filter state lives in the URL (`nuqs`).
- **Numbers:** show "No data
  yet" rather than a zero that only means nothing was recorded.
