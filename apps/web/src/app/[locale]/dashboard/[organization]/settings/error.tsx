"use client";

import { SegmentError } from "~/modules/common/states/segment-error";

/** Sits beside the section list, so the other sections stay reachable (#292). */
export default function SettingsError(
  props: React.ComponentProps<typeof SegmentError>,
) {
  return <SegmentError {...props} />;
}
