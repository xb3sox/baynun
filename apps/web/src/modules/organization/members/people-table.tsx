import { cn } from "@workspace/ui";

import { Bone } from "~/modules/common/states/skeletons";

import { COMPACT_TABLE_ROWS } from "../lib/compact-table";

/** On a phone the rows run from edge to edge, as in every other list. */
const EDGE_TO_EDGE =
  "max-md:-mx-4 max-md:w-auto max-md:rounded-none max-md:border-x-0 sm:max-md:-mx-6";

/**
 * For the `DataTable` of members and of invitations: the first column takes
 * the room that is left and its long names and addresses wrap.
 */
export const PEOPLE_TABLE =
  "[&_td:first-child]:w-full [&_td:first-child]:max-w-0 [&_td:first-child]:whitespace-normal max-lg:[&_td]:px-3 max-lg:[&_th]:px-3 max-md:[&>ul]:-mx-4 max-md:[&>ul]:w-auto max-md:[&>ul]:rounded-none max-md:[&>ul]:border-x-0 sm:max-md:[&>ul]:-mx-6";

/** Members have only two more values: half for the name, and the rest shared. */
export const MEMBERS_TABLE = `${PEOPLE_TABLE} md:[&_td:first-child]:w-1/2 md:[&_td:nth-child(2)]:w-1/4 md:[&_td:nth-child(3)]:w-1/4`;

/**
 * Around a list with nothing between it and the tabs: on a phone the line
 * under the tabs is its top edge, so there are not two lines in a row.
 */
export const UNDER_TABS = "max-md:-mt-4 max-md:[&_ul]:border-t-0";

const NAME_WIDTHS = ["w-32", "w-24", "w-40", "w-28"] as const;
const ROWS_WHEN_UNKNOWN = 5;
/** The two values of a member share the half beside the name. */
const HALF = "w-1/2 shrink-0 *:not-last:flex-1";

/** The list while it loads, row for row in its final shape. */
export function PeopleSkeleton({
  total,
  avatar = false,
}: {
  /** How many there are, as far as known: no more rows than one page has. */
  readonly total: number | undefined;
  /** Members have a picture and three lines on a phone, invitations two. */
  readonly avatar?: boolean;
}) {
  const rows = Math.min(total ?? ROWS_WHEN_UNKNOWN, COMPACT_TABLE_ROWS);
  return (
    <ul
      aria-hidden
      className={cn(
        "bg-card divide-border w-full divide-y overflow-hidden rounded-xl border",
        EDGE_TO_EDGE,
      )}
    >
      <li className="flex h-10 items-center gap-8 px-4 max-md:hidden">
        <LineBone width="w-12" className="flex-1" />
        <div className={cn("flex items-center gap-8", avatar && HALF)}>
          <LineBone width="w-9" />
          <LineBone width="w-14" />
          <span className="w-6" />
        </div>
      </li>
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className={cn(
            "flex items-center gap-3 px-4 max-md:items-start max-md:py-3",
            avatar ? "md:h-14.25" : "max-md:py-4 md:max-lg:py-2 lg:h-12.25",
          )}
        >
          {avatar ? <Bone className="size-9 shrink-0 rounded-full" /> : null}
          <div className="flex min-w-0 flex-1 flex-col text-[0.8125rem]">
            <LineBone
              width={NAME_WIDTHS[row % NAME_WIDTHS.length]}
              className="text-sm"
            />
            {avatar ? (
              <>
                <LineBone width="w-44" />
                <LineBone width="w-36" className="md:hidden" />
              </>
            ) : (
              <LineBone
                width="w-44"
                className="mt-1.5 h-5.5 md:mt-0 md:h-lh lg:hidden"
              />
            )}
          </div>
          <div
            className={cn(
              "flex items-center gap-8 max-md:hidden",
              avatar && HALF,
            )}
          >
            <LineBone width="w-12" />
            <LineBone width="w-20" />
            <span className="w-6" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** A bar in the middle of one line of text, as tall as that line will be. */
export function LineBone({
  width,
  className,
}: {
  readonly width?: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("flex h-lh min-w-0 items-center", className)}>
      <Bone className={cn("h-3 max-w-full rounded-full", width)} />
    </div>
  );
}
