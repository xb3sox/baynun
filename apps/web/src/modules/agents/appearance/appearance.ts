import * as z from "zod";

import { brandFill, contrastRatio, textOn } from "../../../../widget/src/color";

/** The widget's own default (`--p` in apps/web/widget/src/styles.css). */
export const DEFAULT_WIDGET_COLOR = "#2B2788";

export const WIDGET_POSITIONS = ["bottom-right", "bottom-left"] as const;
export type WidgetPosition = (typeof WIDGET_POSITIONS)[number];

/**
 * The widget changes sides on an Arabic page, so the saved corner is the one
 * of an English page. Turns it into the corner seen on `page`, and back.
 */
export function cornerOnPage(
  position: WidgetPosition,
  page: "ar" | "en",
): WidgetPosition {
  if (page === "en") return position;
  return position === "bottom-right" ? "bottom-left" : "bottom-right";
}

export const WIDGET_THEMES = ["light", "dark", "auto"] as const;
export type WidgetTheme = (typeof WIDGET_THEMES)[number];

/** The saved `agent.branding` fields this editor owns (others are kept). */
export const brandingSchema = z
  .object({
    primaryColor: z.string().optional(),
    avatarUrl: z.string().optional(),
    position: z.enum(WIDGET_POSITIONS).optional(),
    theme: z.enum(WIDGET_THEMES).optional(),
    showPoweredBy: z.boolean().optional(),
  })
  .nullish();

export type SavedBranding = z.infer<typeof brandingSchema>;

export interface AppearanceDraft {
  primaryColor: string;
  position: WidgetPosition;
  theme: WidgetTheme;
  /** Empty when there is no logo. */
  avatarUrl: string;
  showPoweredBy: boolean;
}

/** What PATCH /agents/:id accepts under `branding` (null clears the logo). */
export interface BrandingPatch {
  primaryColor?: string;
  position?: WidgetPosition;
  theme?: WidgetTheme;
  avatarUrl?: string | null;
  showPoweredBy?: boolean;
}

export type BrandingPatchResult =
  | { ok: true; patch: BrandingPatch }
  | { ok: false; error: "color" | "logo" };

/** Mirrors agentBrandingSchema in packages/api agents/router.ts. */
export const isHexColor = (value: string): boolean =>
  /^#[0-9a-f]{6}$/i.test(value);

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function toAppearanceDraft(saved: SavedBranding): AppearanceDraft {
  return {
    primaryColor:
      saved?.primaryColor && isHexColor(saved.primaryColor)
        ? saved.primaryColor.toLowerCase()
        : DEFAULT_WIDGET_COLOR,
    position: saved?.position ?? "bottom-right",
    theme: saved?.theme ?? "light",
    avatarUrl: saved?.avatarUrl ?? "",
    showPoweredBy: saved?.showPoweredBy !== false,
  };
}

/** Validates the draft and returns only the fields that changed. */
export function buildBrandingPatch(
  saved: AppearanceDraft,
  draft: AppearanceDraft,
): BrandingPatchResult {
  const color = draft.primaryColor.trim().toLowerCase();
  if (!isHexColor(color)) return { ok: false, error: "color" };
  const logo = draft.avatarUrl.trim();
  if (logo && !isHttpUrl(logo)) return { ok: false, error: "logo" };

  const patch: BrandingPatch = {};
  if (color !== saved.primaryColor.toLowerCase()) patch.primaryColor = color;
  if (draft.position !== saved.position) patch.position = draft.position;
  if (draft.theme !== saved.theme) patch.theme = draft.theme;
  if (logo !== saved.avatarUrl) patch.avatarUrl = logo || null;
  if (draft.showPoweredBy !== saved.showPoweredBy) {
    patch.showPoweredBy = draft.showPoweredBy;
  }
  return { ok: true, patch };
}

/** The widget's own surfaces and text (apps/web/widget/src/styles.css). */
const WIDGET_COLORS = {
  light: {
    "--bg": "#ffffff",
    "--fg": "#17171c",
    "--mfg": "#5f606c",
    "--bd": "#e6e6eb",
    "--pe": "#e6e6eb",
    "--in": "#8c8d99",
    "--ai": "#f1f1f4",
    "--p": "#2b2788",
    "--op": "#ffffff",
  },
  dark: {
    "--bg": "#19191e",
    "--fg": "#f2f2f5",
    "--mfg": "#a4a5b1",
    "--bd": "#2a2a32",
    "--pe": "#4a4a54",
    "--in": "#777885",
    "--ai": "#26262d",
    "--p": "#a3a2ff",
    "--op": "#0d006a",
  },
} as const;

/**
 * The colours the widget will use, by its own rules (widget/src/index.ts).
 * Without a chosen colour (`null`) it has one of its own for each theme.
 */
export function widgetColors(
  color: string | null,
  isDark: boolean,
): Record<`--${string}`, string> {
  const base = WIDGET_COLORS[isDark ? "dark" : "light"];
  if (!color) return { ...base, "--edge": "transparent" };
  const fill = brandFill(color);
  return {
    ...base,
    "--p": fill,
    "--op": textOn(fill),
    // An edge where the colour would melt into the surface.
    "--edge":
      contrastRatio(fill, base["--bg"]) < 1.5 ? base["--in"] : "transparent",
  };
}

/** `GET /billing/entitlements`, only the part this editor reads. */
export const badgeEntitlementSchema = z.object({
  limits: z.object({ allowHidePoweredBy: z.boolean().optional() }),
});

/**
 * Whether the plan may hide the "Powered by" badge. Unknown means no: the
 * API refuses it anyway (Growth plan only, #350).
 */
export function canHidePoweredBy(
  entitlements: z.infer<typeof badgeEntitlementSchema> | null | undefined,
): boolean {
  return entitlements?.limits.allowHidePoweredBy === true;
}

export interface SavedAppearance {
  readonly draft: AppearanceDraft;
  /** Without one the widget uses its own colour, another one in dark. */
  readonly hasOwnColor: boolean;
}

/** Own key: other views fill the shared ["agent", …] cache without `branding`. */
export const appearanceKey = (orgId: string, agentId: string) => [
  "agent-appearance",
  orgId,
  agentId,
];
