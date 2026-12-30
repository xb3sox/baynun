import { cn } from "@workspace/ui";

const DOT_TONES = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  info: "bg-primary",
  neutral: "bg-muted-foreground/60",
} as const;

type StatusDotTone = keyof typeof DOT_TONES;

/**
 * A state in a row or a header: a dot and its word. The word always shows, so
 * the colour is never the only sign. A filled chip is `StatusBadge`.
 */
function StatusDot({
  tone = "neutral",
  className,
  children,
  ...props
}: React.ComponentProps<"span"> & { readonly tone?: StatusDotTone }) {
  return (
    <span
      data-slot="status-dot"
      data-tone={tone}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-sm",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", DOT_TONES[tone])}
      />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

export { StatusDot };
export type { StatusDotTone };
