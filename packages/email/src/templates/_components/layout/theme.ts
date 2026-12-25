import { formatHex, oklch } from "culori";

import { mapValues } from "@workspace/shared/utils";
import { themes, ThemeMode } from "@workspace/ui";

// One theme only. Reading it directly (not via env.EMAIL_THEME) keeps a stale or
// unvalidated value from crashing every email at import.
const hex = (mode: "light" | "dark") =>
  mapValues(themes.baynun[mode], ([l, c, h, alpha]) =>
    formatHex(oklch({ mode: "oklch", l, c, h, alpha })),
  );

/** Tailwind colours, written inline: every client shows these. */
export const colors = hex(ThemeMode.LIGHT);

const dark = hex(ThemeMode.DARK);

/**
 * Dark colours for clients that follow `prefers-color-scheme` (Apple Mail,
 * some Outlook). `!important` beats the inline light colours. The logo is a
 * PNG on its own paper tile, so it needs no rule.
 */
export const darkStyles = `@media (prefers-color-scheme:dark){
.e-page{background-color:${dark.background}!important}
.e-card{background-color:${dark.card}!important;color:${dark["card-foreground"]}!important}
.e-muted{color:${dark["muted-foreground"]}!important}
.e-box{background-color:${dark.secondary}!important;border-color:${dark.input}!important;color:${dark["card-foreground"]}!important}
.e-rule{border-color:${dark.border}!important}
.e-button{background-color:${dark.primary}!important;color:${dark["primary-foreground"]}!important}
}`;
