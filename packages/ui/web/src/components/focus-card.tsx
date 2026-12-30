import { cn } from "@workspace/ui";

/**
 * One task on an empty page: sign in, accept an invitation, unsubscribe.
 * A 400 px card on the grey canvas; on a phone the card falls away and the
 * content starts at the top, so the keyboard never moves it.
 */
function FocusPage({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="focus-page"
      className={cn(
        "bg-card sm:bg-sidebar flex min-h-svh flex-1 flex-col items-center gap-8 px-6 pt-8 pb-10 sm:pt-10",
        className,
      )}
      {...props}
    />
  );
}

function FocusCard({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="focus-card"
      className={cn(
        "bg-card text-card-foreground flex w-full max-w-100 flex-col gap-6 sm:rounded-xl sm:border sm:p-8 sm:shadow-sm",
        className,
      )}
      {...props}
    />
  );
}

interface FocusCardHeaderProps extends Omit<
  React.ComponentProps<"div">,
  "title" | "children"
> {
  readonly icon?: React.ReactNode;
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly titleId?: string;
}

/** The page's h1. */
function FocusCardHeader({
  icon,
  title,
  description,
  titleId,
  className,
  ...props
}: FocusCardHeaderProps) {
  return (
    <div
      data-slot="focus-card-header"
      className={cn("flex flex-col gap-1.5", className)}
      {...props}
    >
      {icon ? (
        <span aria-hidden className="text-muted-foreground mb-2 [&_svg]:size-5">
          {icon}
        </span>
      ) : null}
      <h1 id={titleId} className="text-2xl font-semibold tracking-tight">
        {title}
      </h1>
      {description ? (
        <p className="text-muted-foreground text-sm">{description}</p>
      ) : null}
    </div>
  );
}

export { FocusPage, FocusCard, FocusCardHeader };
export type { FocusCardHeaderProps };
