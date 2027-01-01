import { cn } from "@workspace/ui";
import { Stat, StatStrip } from "@workspace/ui-web/stat-strip";

import { Bone } from "~/modules/common/states/skeletons";

/** Three short cells side by side on a phone, so the list below stays in view. */
export const STRIP =
  "max-md:grid-cols-[1fr_1fr_1.35fr] max-md:divide-x max-md:divide-y-0";
/**
 * On a phone the longest label sets the height and the values share one line.
 * The outer cells start and end where the cards below do.
 */
export const STAT =
  "max-md:flex max-md:flex-col max-md:items-start max-md:gap-0.5 max-md:px-2.5 max-md:py-2 max-md:first:ps-4 max-md:first:pe-1.5 max-md:last:ps-3 max-md:last:pe-4 max-md:[&>dt]:grow max-md:[&>dt]:text-xs max-md:[&>dt]:leading-4 max-md:[&>dd]:leading-6 max-md:[&>dd:last-child]:leading-4";

const NAMES = ["w-32", "w-24", "w-40", "w-28", "w-36"] as const;

/** A bar inside a line of text, so the line is as tall as the text will be. */
const Line = ({
  className,
  box,
}: {
  readonly className: string;
  /** The text's own size, when its parent does not set it. */
  readonly box?: string;
}) => (
  <div className={box}>
    <Bone
      className={cn(
        "inline-block max-w-full rounded-full align-middle",
        className,
      )}
    />
  </div>
);

/** Home's own shape while it loads: the numbers, then a list of people. */
export function HomeSkeleton() {
  return (
    <div
      className="flex w-full flex-col gap-4 md:gap-6"
      aria-busy="true"
      data-testid="home-skeleton"
    >
      {/* The room of `PageHeader`: its title, its line, its two controls. */}
      <div
        aria-hidden
        className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <Line className="h-5 w-28" box="text-xl sm:text-2xl" />
          <Line className="h-3 w-32" box="text-sm" />
        </div>
        <div className="flex items-center justify-between gap-2 sm:-mt-1.5 md:-mt-0.5">
          <Bone className="h-9 w-37 rounded-lg max-md:h-11 rtl:w-33" />
          <Bone className="h-9 w-38 rounded-md max-md:h-11 rtl:w-29" />
        </div>
      </div>
      <StatStrip aria-hidden className={STRIP}>
        {["w-20 max-md:w-14", "w-28 max-md:w-16", "w-24 max-md:w-20"].map(
          (width, index) => (
            <Stat
              key={index}
              className={STAT}
              label={
                // On a phone the longest label takes two lines.
                <div className="max-md:min-h-8">
                  <Line className={`h-3 ${width}`} />
                </div>
              }
              value={<Line className="h-5 w-10" />}
              hint={
                <Line
                  className="h-2.5 w-36 max-md:w-14"
                  box="text-[0.8125rem] max-md:text-xs"
                />
              }
            />
          ),
        )}
      </StatStrip>
      <div
        aria-hidden
        className="bg-card w-full overflow-hidden rounded-xl border pb-2"
      >
        <div className="flex min-h-11 items-center px-4 pt-1 md:px-5">
          <Bone className="h-3 w-44 rounded-full" />
        </div>
        {NAMES.map((width) => (
          <div
            key={width}
            className="flex min-h-12 items-center gap-3 px-4 md:px-5"
          >
            <Bone className="size-7 shrink-0 rounded-full" />
            <Bone className={`h-3 rounded-full ${width}`} />
            <Bone className="ms-auto h-3 w-16 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
