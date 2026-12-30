import { noindexMetadata } from "~/lib/metadata";
import { AppSegmentProviders } from "~/lib/providers/app-segment";
import { SkipLink } from "~/modules/common/skip-link";

/** Private area: never indexed (also disallowed in robots.txt). */
export const metadata = noindexMetadata;

export default function SetupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AppSegmentProviders>
      <SkipLink />
      <div
        data-slot="focus-page"
        className="bg-sidebar flex min-h-svh w-full flex-1 flex-col"
        data-consent-placement="setup"
      >
        {children}
      </div>
    </AppSegmentProviders>
  );
}
