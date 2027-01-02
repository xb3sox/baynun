# Chat widget

TypeScript source for `apps/web/public/widget.js`, the script customers embed.

```html
<script
  src="https://APP_ORIGIN/widget.js"
  data-agent-id="AGENT_ID"
  defer
></script>
```

| Attribute (optional) | Values                  | Default                                                   |
| -------------------- | ----------------------- | --------------------------------------------------------- |
| `data-lang`          | `ar`, `en`              | host page `<html lang>`, then browser language, then `ar` |
| `data-theme`         | `light`, `dark`, `auto` | the agent's saved appearance, then `light`                |
| `data-host`          | API origin              | the script's own origin                                   |

`window.BaynunWidgetConfig = { agentId, host, lang, theme }` works too (the
attributes win). `auto` follows the device's `prefers-color-scheme`. The agent's `branding` from `/api/widget/:id/config` sets the
launcher side (`bottom-left` = inline start, so it mirrors in RTL), the brand
colour and the "Powered by" line.

**Logged-in users (#514):** sign the user id on your server with the
workspace's identity secret (Deploy tab → Identity verification):
`hex(HMAC-SHA256(secret, userId))`. Pass it as
`BaynunWidgetConfig.identity = { userId, signature }` (or `data-user-id` /
`data-user-signature`). Every conversation request then carries
`X-Widget-User-Id` (percent-encoded, so any Unicode id works) and
`X-Widget-User-Signature`. A missing or bad signature chats anonymously. A
conversation verified as one user answers 409 `widget.identity_mismatch` to
anyone else, and the widget then starts a new conversation.

**On login and logout, reload the page, or update `BaynunWidgetConfig.identity`
(delete it on logout) and call `window.BaynunWidget.reset()`.** That drops the
previous user's conversation, call, draft and pre-chat answers at once.
Switching users on a single-page site without one of these steps is not
supported. The widget does re-read the identity before each request as a
safety net, but a reset is the contract.

## Build

```sh
pnpm widget:build   # or: pnpm --filter web build:widget
```

esbuild bundles and minifies `src/index.ts`; `src/styles.css` is minified and
inlined. The script fails if the output is over **20 KB gzip** and prints the
measured size. CI rebuilds and fails when the committed `public/widget.js`
differs from the source, so always commit both.

## Design notes

- **Look:** the twin of the hosted chat page (`hosted-*.tsx` in
  `src/modules/agents/components`): change both together. One surface, hairline
  borders, no text under 13 px, 44 px targets on touch. From top to bottom:
  header (logo, name, AI tag, call, close), the conversation, one line on who
  answers or on opening hours, the message box, then "Ask for a person" and
  "Powered by". Suggestions, the vote and the rating stand in the conversation,
  under the message they belong to.
- **Launcher:** hidden while the chat is open; the header's X closes it. It
  still answers a scripted `click()` (`support-widget-presence.tsx` uses it).
- **Brand colour:** only ever a fill (launcher, logo mark, visitor bubble, send
  and start buttons), never text or an outline. `brandFill` darkens it by 6%
  when neither white nor ink reads on it, `textOn` picks the text, and a border
  appears where it would melt into the panel (white on light, near-black on
  dark). With a brand colour set, focus rings use the text colour.
- **Phones:** opening the chat or tapping a suggestion does not open the
  keyboard; a tap on the message box does.
- **Isolation:** an _open_ shadow root on a fixed, zero-size host element.
  The shadow boundary is what blocks host CSS; closing it would only hide the
  tree from assistive tech tooling and tests. `:host { all: initial !important }`
  resets inherited styles (`direction` is not reset by `all`, so the widget
  sets `dir` on its own root). Only `px` units are used, so a host root font
  size cannot scale the widget.
- **Strict CSP friendly:** no `eval`, no inline handlers, no `innerHTML`.
  Styles go in a constructed stylesheet (`adoptedStyleSheets`), with a single
  `<style>` in the shadow root as the fallback. Inline sizes use the CSSOM.
  No fonts or third-party requests: only the configured API origin.
- **Loading:** the config request runs when the browser is idle. The panel is
  not built until the launcher is clicked. A visitor with a stored
  conversation costs one more small request (see Session).
- **Messages:** the limited markdown the agent returns is built as DOM nodes;
  links are `http`, `https`, `mailto` or `tel` only, with
  `rel="noopener noreferrer" target="_blank"`. Every block has `dir="auto"` and
  bubbles use `unicode-bidi: isolate` for mixed Arabic/English/numbers.
- **Session:** conversation id and visitor token in `localStorage`
  (`baynun_session_<agentId>`), dropped after 30 idle days or when the server
  answers 401/404. Sending a message renews the 30 days; reading renews them
  only once 15 have passed, so a visitor who only reads can lose the
  conversation after 15 to 30 idle days. A random visitor id
  (`baynun_vis_<agentId>`) stays until the site's data is cleared. Staff replies arrive by polling the messages endpoint
  while the panel is open and visible (5 s, backing off to 30 s; 10 s while
  a teammate is asked for or answering). The line above the message box
  follows the conversation status: `waiting` (a teammate was asked for),
  `human_handling` / `escalated` (a teammate answers).
- **Closed chat (#1025):** the launcher shows the number of staff replies the
  visitor has not seen, and says so in its name and once to screen readers.
  The count comes from `GET …/conversations/:id/unread` (no message text): 5 s
  after a page load, a close or a return to the tab, then again only while a
  person is asked for or answering, from 5 s up to one request a minute, and
  one every 5 minutes after an hour. Returning to the tab restarts the pace. A
  hidden tab, an offline device or a refused token stops it. Known limit: when
  a teammate takes over a chat the AI was answering, the mark waits for the
  next of those first checks. Loading the messages with the panel open
  and visible marks them as seen in the inbox; other reads send `seen=0`.
- **Unsent messages:** a message that could not go out stays on screen and is
  sent again by itself once the connection returns, by Try again, or ahead of
  the next message, oldest first. Each carries a random `messageKey`, the same
  every time, so the server stores it once. Known limit: unsent messages live
  on the page only, so a reload loses them.
- **Opening hours:** while the business is closed (`businessHoursStatus` in the
  config), its own out-of-hours text stands above the message box, or the
  built-in one in the widget's language. It leaves once the latest answer says
  the same, or a person is asked for. Every AI turn
  says again whether it is closed (`X-Out-Of-Hours`), so a page left open keeps
  up (`tail.ts`).
- **Was this helpful?** Two thumbs under the newest stored AI answer
  (`POST …/messages/:id/feedback`). The server does not send a vote back, so
  after a reload the answer can be rated again; the last vote counts.
- **CSAT:** once the team resolves the conversation (`closed`), the panel asks
  "Did you get the help you needed?" with two `aria-pressed` buttons; the answer
  is stored on the conversation (`POST …/conversations/:id/csat`) and comes back
  on reload.

## Contrast (WCAG 2)

`units.test.ts` reads the tokens from `styles.css` and holds these pairs to 4.5
(text) and 3 (field border, focus ring).

| Pair                                 | Light | Dark  |
| ------------------------------------ | ----- | ----- |
| Text on the panel (`--fg` on `--bg`) | 17.86 | 15.67 |
| Text on an AI bubble (`--ai`)        | 15.84 | 13.45 |
| Muted text on the panel (`--mfg`)    | 6.22  | 7.17  |
| Muted text on the AI tag             | 5.52  | 6.15  |
| Text on the default brand (`--p`)    | 12.01 | 7.48  |
| Number on the unread mark            | 5.97  | 8.77  |
| Offline line (`--warn`)              | 5.85  | 9.73  |
| Error text (`--err`)                 | 5.97  | 8.77  |
| Field border (`--in`)                | 3.29  | 4.01  |
| Focus ring, no brand set (`--ring`)  | 6.80  | 6.88  |
