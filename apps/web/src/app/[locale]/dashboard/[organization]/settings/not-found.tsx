import { SettingsTabsSlot } from "~/modules/common/layout/dashboard/settings-tabs";
import { SegmentNotFound } from "~/modules/common/states/segment-not-found";

export default function NotFound() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <SettingsTabsSlot />
      <SegmentNotFound />
    </div>
  );
}
