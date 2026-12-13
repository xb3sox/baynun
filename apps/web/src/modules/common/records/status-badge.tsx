import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";

/** The colour a status reads as; every records status maps to one. */
export type StatusTone = "info" | "warning" | "success" | "danger" | "neutral";

/**
 * One tinted pill for every records status (#289): a dot, the label, and a
 * tone mixed into the card colour, so lead, appointment and contact statuses
 * share one style instead of solid, outline and tinted badges side by side.
 */
const TONE_CLASS = {
  info: "text-primary bg-[color-mix(in_oklab,var(--primary)_10%,var(--card))] dark:bg-[color-mix(in_oklab,var(--primary)_18%,var(--card))]",
  warning:
    "text-warning bg-[color-mix(in_oklab,var(--warning)_10%,var(--card))] dark:bg-[color-mix(in_oklab,var(--warning)_15%,var(--card))]",
  success:
    "text-success bg-[color-mix(in_oklab,var(--success)_8%,var(--card))] dark:bg-[color-mix(in_oklab,var(--success)_15%,var(--card))]",
  danger:
    "text-destructive bg-[color-mix(in_oklab,var(--destructive)_8%,var(--card))] dark:bg-[color-mix(in_oklab,var(--destructive)_15%,var(--card))]",
  neutral: "text-muted-foreground bg-muted",
} satisfies Record<StatusTone, string>;

export function StatusBadge({
  tone,
  children,
  className,
}: {
  tone: StatusTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Badge
      variant="secondary"
      data-tone={tone}
      className={cn("shrink-0 border-transparent", TONE_CLASS[tone], className)}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </Badge>
  );
}
