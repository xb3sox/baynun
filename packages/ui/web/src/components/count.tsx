import { cn } from "@workspace/ui";

const COUNT_TONES = {
  /** Unread. */
  primary: "bg-primary text-primary-foreground",
  /** Customers waiting. */
  warning: "bg-warning text-warning-foreground",
  /** Any other total. */
  secondary: "bg-secondary text-secondary-foreground",
  /** A quiet number beside a view's name: no circle. */
  plain: "text-muted-foreground min-w-0 px-0 font-medium",
} as const;

interface CountProps extends React.ComponentProps<"span"> {
  readonly tone?: keyof typeof COUNT_TONES;
}

/** A 22 px round count (BRAND §4.5). */
function Count({ tone = "primary", className, ...props }: CountProps) {
  return (
    <span
      data-slot="count"
      className={cn(
        "inline-flex h-5.5 min-w-5.5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs leading-none font-semibold tabular-nums",
        COUNT_TONES[tone],
        className,
      )}
      {...props}
    />
  );
}

export { Count };
export type { CountProps };
