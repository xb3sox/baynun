import { TurboLink } from "~/modules/common/turbo-link";

/**
 * A record's picture and name. The name is the row's only link and answers a
 * click anywhere on the row, so the row has to be `relative`.
 */
export function NameCell({
  href,
  name,
  picture,
  children,
}: {
  href?: string;
  name: string;
  picture: React.ReactNode;
  /** "You", "Banned": only what sets this one apart. */
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3 whitespace-normal">
      {/* One width on a phone, so the lines below know where the name starts. */}
      <span data-slot="row-picture" className="flex shrink-0 max-md:w-8">
        {picture}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 max-md:flex-1 max-md:flex-nowrap">
        {href ? (
          <TurboLink
            href={href}
            className="focus-visible:after:outline-ring min-w-0 font-medium wrap-anywhere outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-solid max-md:truncate"
          >
            <bdi>{name}</bdi>
          </TurboLink>
        ) : (
          <span className="min-w-0 font-medium wrap-anywhere max-md:truncate">
            <bdi>{name}</bdi>
          </span>
        )}
        {children}
      </div>
    </div>
  );
}

/**
 * For a table with dates: their column (its header carries `data-fit`) and the
 * one of the "..." are as wide as what they hold, so a date starts where its
 * header does and still ends the row.
 */
export const FIT_COLUMNS = "[&_th:empty]:w-px [&_th:has([data-fit])]:w-px";

export function DateCell({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-muted-foreground block whitespace-nowrap tabular-nums">
      {children}
    </span>
  );
}
