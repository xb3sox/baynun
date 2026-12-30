import { cn } from "@workspace/ui";

interface PageHeaderProps {
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode;
  /** A status badge (or similar) shown after the description. */
  readonly status?: React.ReactNode;
  /** Shown before the title, e.g. the agent's icon. */
  readonly leading?: React.ReactNode;
  /** The page's actions, at the inline end; put the primary one last. */
  readonly actions?: React.ReactNode;
  /** Tabs or a sub-nav, always below the title. */
  readonly children?: React.ReactNode;
  readonly className?: string;
}

/**
 * The one header every dashboard page uses (#287): title, optional
 * description and status, actions at the inline end, tabs below. Stacks on
 * small screens; on wide ones the actions stand level with the title, or with
 * what leads it, whether or not there is a line below.
 */
export const PageHeader = ({
  title,
  description,
  status,
  leading,
  actions,
  children,
  className,
}: PageHeaderProps) => (
  <header
    data-slot="page-header"
    className={cn("flex flex-col gap-4", className)}
  >
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        {leading}
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="font-heading text-xl font-semibold tracking-tight text-balance wrap-anywhere sm:text-2xl">
            {title}
          </h1>
          {(description || status) && (
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-pretty">
              {description && <p>{description}</p>}
              {status}
            </div>
          )}
        </div>
      </div>
      {actions && (
        <div
          className={cn(
            "flex flex-wrap items-center gap-2",
            // Level with the 44 px avatar, or with the title's line, which is
            // lower than a button by twice this margin.
            leading ? "sm:min-h-11" : "sm:-mt-1.5 md:-mt-0.5",
          )}
        >
          {actions}
        </div>
      )}
    </div>
    {children}
  </header>
);
