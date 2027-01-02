import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";

import { cn } from "@workspace/ui";

/**
 * Two to five numbers in one card, split by hairlines; rows on a phone. Never
 * a grid of separate boxes.
 */
function StatStrip({ className, ...props }: React.ComponentProps<"dl">) {
  return (
    <dl
      data-slot="stat-strip"
      className={cn(
        "bg-card text-card-foreground divide-border grid divide-y overflow-hidden rounded-xl border md:auto-cols-fr md:grid-flow-col md:divide-x md:divide-y-0",
        className,
      )}
      {...props}
    />
  );
}

interface StatProps extends Omit<useRender.ComponentProps<"div">, "children"> {
  readonly label: React.ReactNode;
  readonly value: React.ReactNode;
  /** What the number is compared with, or where it comes from. */
  readonly hint?: React.ReactNode;
}

/** On a phone the label sits beside its number, on desktop above it. */
function Stat({ label, value, hint, className, render, ...props }: StatProps) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(
          "relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 px-4 py-3 md:flex md:flex-col md:items-start md:px-5 md:py-4",
          className,
        ),
        children: (
          <>
            <dt className="text-muted-foreground min-w-0 text-sm">{label}</dt>
            <dd className="text-xl leading-7 font-semibold tracking-tight proportional-nums md:text-2xl md:leading-8">
              {value}
            </dd>
            {hint ? (
              <dd className="text-muted-foreground col-span-2 min-w-0 text-xs">
                {hint}
              </dd>
            ) : null}
          </>
        ),
      },
      props,
    ),
    render,
    state: { slot: "stat" },
  });
}

export { StatStrip, Stat };
export type { StatProps };
