import { HeaderSkeleton } from "~/modules/common/states/skeletons";
import { ActivitySkeleton } from "~/modules/organization/activity/activity-log";

/** The title and the list, in the room they will take. */
export default function Loading() {
  return (
    <>
      <HeaderSkeleton />
      <ActivitySkeleton />
    </>
  );
}
