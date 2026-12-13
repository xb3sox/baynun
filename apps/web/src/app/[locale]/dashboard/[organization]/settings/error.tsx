"use client";

import { SettingsTabsSlot } from "~/modules/common/layout/dashboard/settings-tabs";
import { SegmentError } from "~/modules/common/states/segment-error";

/** A failed settings section keeps the section tabs, so others stay reachable (#292). */
export default function SettingsError(
  props: React.ComponentProps<typeof SegmentError>,
) {
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <SettingsTabsSlot />
      <SegmentError {...props} />
    </div>
  );
}
