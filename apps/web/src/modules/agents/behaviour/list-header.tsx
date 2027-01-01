import { cn } from "@workspace/ui";

/**
 * The top of a list page: its name, when a change applies, and its buttons.
 * On a phone the page picker right above already shows the name, so there it
 * is only read out, unless something stands between them. The line about the
 * page then comes first, and the tag and the buttons share one row under it.
 */
export function ListHeader({
  id,
  title,
  tag,
  description,
  hasPhoneTitle = false,
  children,
}: {
  id: string;
  title: string;
  tag?: React.ReactNode;
  description: string;
  /** Something stands between the page picker and this list. */
  hasPhoneTitle?: boolean;
  /** The buttons, the main one last. */
  children?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-3 md:gap-y-1">
      <h2
        id={id}
        className={cn(
          "font-heading text-base font-semibold",
          !hasPhoneTitle && "max-md:sr-only",
        )}
      >
        {title}
      </h2>
      <p
        className={cn(
          "text-muted-foreground basis-full text-sm md:order-last",
          hasPhoneTitle && "max-md:-mt-2",
        )}
      >
        {description}
      </p>
      {tag}
      {children ? (
        <div className={cn("ms-auto", !tag && "max-sm:w-full")}>{children}</div>
      ) : null}
    </header>
  );
}
