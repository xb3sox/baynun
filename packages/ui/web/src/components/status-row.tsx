import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";
import { Spinner } from "#components/spinner";

type StatusRowState = "idle" | "busy" | "done" | "warning" | "failed";

const STATE_ICONS = {
  idle: <Icons.Circle className="text-muted-foreground" />,
  busy: <Spinner className="text-primary" />,
  done: <Icons.CircleCheck className="text-success" />,
  warning: <Icons.TriangleAlert className="text-warning" />,
  failed: <Icons.CircleX className="text-destructive" />,
} satisfies Record<StatusRowState, React.ReactNode>;

interface StatusRowProps extends React.ComponentProps<"div"> {
  readonly state: StatusRowState;
  readonly description?: React.ReactNode;
  readonly actions?: React.ReactNode;
}

/**
 * One real fact about running work: "Read 18 pages from rosecorner.sa". The
 * sentence carries the state; the icon only repeats it.
 */
function StatusRow({
  state,
  description,
  actions,
  children,
  className,
  ...props
}: StatusRowProps) {
  return (
    <div
      data-slot="status-row"
      data-state={state}
      className={cn("flex gap-3 py-3 text-sm not-last:border-b", className)}
      {...props}
    >
      <span
        aria-hidden
        className="flex h-5 shrink-0 items-center [&_svg]:size-4"
      >
        {STATE_ICONS[state]}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="wrap-anywhere">{children}</div>
        {description ? (
          <div className="text-muted-foreground">{description}</div>
        ) : null}
        {actions ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {actions}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export { StatusRow };
export type { StatusRowProps, StatusRowState };
