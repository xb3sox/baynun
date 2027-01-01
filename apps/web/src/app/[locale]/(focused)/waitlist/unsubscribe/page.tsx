import { getMetadata } from "~/lib/metadata";
import { WaitlistLinkPage } from "~/modules/marketing/waitlist/link-page";

/** Emailed waitlist link (issue #582): never indexed. */
export const generateMetadata = getMetadata({
  title: "marketing:waitlist.unsubscribe.title",
  robots: "noindex",
});

export default function WaitlistUnsubscribePage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <WaitlistLinkPage kind="unsubscribe" searchParams={props.searchParams} />
  );
}
