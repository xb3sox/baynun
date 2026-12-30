import { cn } from "@workspace/ui";

import type { ReactNode } from "react";

interface EmptyStateProps extends Omit<React.ComponentProps<"div">, "title"> {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly description?: string;
  /** Actions: a create CTA for a fresh list, "clear filters" for a filtered one. */
  readonly children?: ReactNode;
}

/**
 * Empty, error and blocked states (BRAND §4.5): one icon, one sentence that
 * says what will appear here, one button. No card, tile or illustration.
 */
function EmptyState({
  icon,
  title,
  description,
  children,
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex flex-col items-center gap-4 px-4 py-10 text-center",
        className,
      )}
      {...props}
    >
      {icon ? (
        <span aria-hidden className="text-muted-foreground [&_svg]:size-5">
          {icon}
        </span>
      ) : null}
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold text-balance">{title}</h2>
        {description ? (
          <p className="text-muted-foreground max-w-md text-sm text-pretty">
            {description}
          </p>
        ) : null}
      </div>
      {children ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export { EmptyState };
export type { EmptyStateProps };
