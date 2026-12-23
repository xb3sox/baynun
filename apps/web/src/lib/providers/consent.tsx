import { ConsentBanner, ConsentDialog, ConsentRoot } from "@c15t/nextjs";
import { resolveConsent } from "@c15t/nextjs/server";

import { getConsentMessages } from "~/lib/consent-messages";

interface ConsentProviderProps {
  readonly children: React.ReactNode;
  readonly locale: string;
}

export const ConsentProvider = async ({
  children,
  locale,
}: ConsentProviderProps) => {
  return (
    <ConsentRoot
      state={resolveConsent({ language: locale })}
      options={{
        // Keep the banner immediate. Fetch preference controls on focus,
        // hover or open instead of spending idle time on every visit.
        preloadDialog: "intent",
        // ConsentRoot merges options shallowly, so this i18n replaces the one
        // in c15t.config.ts: pass the messages or the banner stays English.
        // Only the active locale's bundle, to keep the other out of the payload.
        i18n: {
          locale,
          detectBrowserLanguage: false,
          messages: getConsentMessages(locale),
        },
      }}
    >
      {children}
      <ConsentBanner
        hideBranding
        legalLinks={["privacyPolicy", "cookiePolicy"]}
        layout={["customize", ["reject", "accept"]]}
      />
      <ConsentDialog
        hideBranding
        legalLinks={["privacyPolicy", "cookiePolicy"]}
      />
    </ConsentRoot>
  );
};
