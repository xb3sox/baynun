import { AppSegmentProviders } from "~/lib/providers/app-segment";

/** The demo page embeds the hosted chat: same providers as `/chat`. */
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <AppSegmentProviders>
      <div className="contents" data-consent-placement="chat">
        {children}
      </div>
    </AppSegmentProviders>
  );
}
