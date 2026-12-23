import { headers } from "next/headers";
import { NuqsAdapter } from "nuqs/adapters/next/app";

import {
  getLanguageDirection,
  I18nProvider,
  loadLocaleResources,
} from "@workspace/i18n";
import { DirectionProvider } from "@workspace/ui-web/direction";

import { appConfig } from "~/config/app";

import { AnalyticsProvider } from "./analytics";
import { ConsentProvider } from "./consent";
import { ROOT_NAMESPACES } from "./namespaces";
import { ThemeProvider } from "./theme";

interface ProvidersProps {
  readonly children: React.ReactNode;
  readonly locale: string;
}

export const Providers = async ({ children, locale }: ProvidersProps) => {
  // Only what every page needs; segments add theirs via SegmentTranslations.
  const resources = await loadLocaleResources(locale, ROOT_NAMESPACES);
  // Set by src/proxy.ts; next-themes stamps it on its inline theme script and
  // script-based analytics providers on their <script> tag.
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <DirectionProvider direction={getLanguageDirection(locale)}>
      <ConsentProvider locale={locale}>
        <I18nProvider
          locale={locale}
          defaultLocale={appConfig.locale}
          ns={ROOT_NAMESPACES}
          resources={resources}
        >
          {/* Session-bound providers live in AppSegmentProviders (app-segment.tsx). */}
          <NuqsAdapter>
            <AnalyticsProvider nonce={nonce}>
              <ThemeProvider nonce={nonce}>{children}</ThemeProvider>
            </AnalyticsProvider>
          </NuqsAdapter>
        </I18nProvider>
      </ConsentProvider>
    </DirectionProvider>
  );
};
