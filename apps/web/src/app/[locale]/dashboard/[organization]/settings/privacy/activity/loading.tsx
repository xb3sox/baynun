import { Bone, HeaderSkeleton } from "~/modules/common/states/skeletons";
import { ActivitySkeleton } from "~/modules/organization/activity/activity-log";

/** The way back, the title and the list, in the room they will take. */
export default function Loading() {
  return (
    <>
      <div aria-hidden className="flex flex-col gap-3">
        <div className="flex h-6 items-center">
          <Bone className="h-3 w-28 rounded-full" />
        </div>
        <HeaderSkeleton description={false} />
      </div>
      <ActivitySkeleton />
    </>
  );
}
