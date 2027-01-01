import { SegmentNotFound } from "~/modules/common/states/segment-not-found";

/** Sits beside the section list, so the other sections stay reachable (#292). */
export default function NotFound() {
  return <SegmentNotFound />;
}
