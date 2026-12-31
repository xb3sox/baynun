import { Bone } from "~/modules/common/states/skeletons";

const TAB_WIDTHS = ["w-14", "w-20", "w-14"] as const;

/** The tabs, the choice of channel and the three steps, before they load. */
export function DeploySkeleton() {
  return (
    <div aria-hidden className="flex w-full max-w-180 flex-col gap-6">
      <div className="flex h-6 items-center gap-5 max-md:-my-2 max-md:h-11">
        {TAB_WIDTHS.map((width, index) => (
          <Bone key={index} className={`h-3 rounded-full ${width}`} />
        ))}
      </div>
      <Bone className="h-9 w-80 max-w-full rounded-lg max-md:h-11" />
      <DeployStepsSkeleton />
    </div>
  );
}

export function DeployStepsSkeleton() {
  return (
    <div
      aria-hidden
      data-slot="skeleton"
      className="flex w-full flex-col gap-8"
    >
      {["h-9", "h-32", "h-9"].map((height, index) => (
        <div key={index} className="flex gap-3">
          <Bone className="size-6 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-3 pt-1.5">
            <Bone className="h-3 w-40 rounded-full" />
            <Bone className={`w-full rounded-lg ${height}`} />
          </div>
        </div>
      ))}
    </div>
  );
}
