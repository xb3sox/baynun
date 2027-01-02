"use client";

import { SegmentError } from "~/modules/common/states/segment-error";

/**
 * The chat could not be opened just now: try again, on the same page. A shop's
 * customer reads this, so without Baynun's logo or a way to Baynun's site.
 */
export default function HostedChatError(
  props: React.ComponentProps<typeof SegmentError>,
) {
  return (
    <main className="flex min-h-svh flex-col items-center pt-20 sm:pt-32">
      <SegmentError {...props} />
    </main>
  );
}
