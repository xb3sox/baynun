import { NotFound } from "~/modules/common/not-found";

/** Reached by `notFound()` outside the marketing and auth layouts (#946):
 * no layout above supplies `<main>`, so this boundary does. */
export default function SegmentNotFound() {
  return (
    <main
      id="main"
      tabIndex={-1}
      className="flex w-full flex-1 flex-col outline-none"
    >
      <NotFound />
    </main>
  );
}
