import { AppSegmentProviders } from "~/lib/providers/app-segment";
import { SessionGuard } from "~/modules/common/session/session-guard";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <AppSegmentProviders>
      {/* First: it is in place before the pages ask for anything. */}
      <SessionGuard />
      <div className="contents" data-consent-placement="dashboard">
        {children}
      </div>
    </AppSegmentProviders>
  );
}
