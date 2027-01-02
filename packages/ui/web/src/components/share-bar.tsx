import { cn } from "@workspace/ui";

interface ShareBarProps extends Omit<React.ComponentProps<"div">, "children"> {
  readonly label: React.ReactNode;
  /** The number as people read it, already formatted. */
  readonly value: React.ReactNode;
  /** 0 to 100, a share of the whole and never of the largest row. */
  readonly percent: number;
}

/** One line of a breakdown: a name, its number, and its share of the whole. */
function ShareBar({
  label,
  value,
  percent,
  className,
  ...props
}: ShareBarProps) {
  const width = Math.min(100, Math.max(0, percent));
  return (
    <div
      data-slot="share-bar"
      className={cn("flex min-w-0 flex-col gap-1.5 text-sm", className)}
      {...props}
    >
      <div className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 truncate">{label}</span>
        <span className="text-muted-foreground shrink-0 tabular-nums">
          {value}
        </span>
      </div>
      <div aria-hidden className="bg-muted h-1.5 overflow-hidden rounded-full">
        <div
          className="bg-primary h-full rounded-full"
          style={{ width: `${width}%` }}
        />
      </div>
    </div>
  );
}

export { ShareBar };
export type { ShareBarProps };
