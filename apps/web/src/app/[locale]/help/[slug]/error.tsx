"use client";

import { SegmentError } from "~/modules/common/states/segment-error";

/** The help center could not be read just now: try again, on the same page. */
export default function HelpCenterError(
  props: React.ComponentProps<typeof SegmentError>,
) {
  return (
    <main className="flex min-h-svh flex-col items-center pt-20 sm:pt-32">
      <SegmentError {...props} />
    </main>
  );
}
