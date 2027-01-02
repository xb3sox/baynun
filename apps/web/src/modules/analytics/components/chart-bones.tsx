import { Bone } from "~/modules/common/states/skeletons";

const BARS = [
  "h-2/5",
  "h-3/5",
  "h-1/3",
  "h-4/5",
  "h-1/2",
  "h-3/4",
  "h-2/5",
] as const;

/** A bar chart and the line under it, as tall as the real ones. */
export function ChartBones() {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      <div className="flex h-56 items-end gap-4 px-4 pb-8 sm:gap-8">
        {BARS.map((height, index) => (
          <Bone key={index} className={`flex-1 rounded-sm ${height}`} />
        ))}
      </div>
      <div className="flex h-5 items-center">
        <Bone className="h-3 w-48 max-w-full rounded-full" />
      </div>
    </div>
  );
}
