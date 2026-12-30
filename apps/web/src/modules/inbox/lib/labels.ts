/**
 * Label colours are design-token names (the API accepts exactly these).
 * Classes are spelled out so Tailwind sees them; nothing is interpolated.
 */
export const LABEL_COLORS = [
  "primary",
  "success",
  "warning",
  "destructive",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];

/**
 * The colours to choose from. The theme draws chart-1 to chart-4 like the
 * first four, so offering those too would show the same dot twice. A label
 * saved with one keeps it, and the form marks its look-alike as chosen.
 */
export const LABEL_SWATCHES = [
  "primary",
  "success",
  "warning",
  "destructive",
  "chart-5",
] as const satisfies readonly LabelColor[];
export type LabelSwatch = (typeof LABEL_SWATCHES)[number];

const SWATCH_OF: Record<LabelColor, LabelSwatch> = {
  primary: "primary",
  success: "success",
  warning: "warning",
  destructive: "destructive",
  "chart-1": "primary",
  "chart-2": "success",
  "chart-3": "warning",
  "chart-4": "destructive",
  "chart-5": "chart-5",
};

export const labelSwatch = (color: LabelColor): LabelSwatch => SWATCH_OF[color];

const DOT_CLASS: Record<LabelColor, string> = {
  primary: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  "chart-1": "bg-chart-1",
  "chart-2": "bg-chart-2",
  "chart-3": "bg-chart-3",
  "chart-4": "bg-chart-4",
  "chart-5": "bg-chart-5",
};

export function isLabelColor(color: string): color is LabelColor {
  return Object.hasOwn(DOT_CLASS, color);
}

/** Background class of a label's colour dot; unknown values fall back to primary. */
export function labelDotClass(color: string): string {
  return isLabelColor(color) ? DOT_CLASS[color] : DOT_CLASS.primary;
}

/** The workspace's role may manage labels and canned replies (API: admin and up). */
export function canManageInbox(role: string | undefined | null): boolean {
  return role === "admin" || role === "owner";
}
