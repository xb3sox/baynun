import { FocusPage } from "@workspace/ui-web/focus-card";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { noindexMetadata } from "~/lib/metadata";
import { AppSegmentProviders } from "~/lib/providers/app-segment";
import { SkipLink } from "~/modules/common/skip-link";
import { TurboLink } from "~/modules/common/turbo-link";
import { Logo } from "~/modules/common/wordmark";

/** Private area: never indexed (also disallowed in robots.txt). */
export const metadata = noindexMetadata;

export default async function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { t } = await getTranslation({ ns: "common" });

  return (
    <AppSegmentProviders>
      <SkipLink />
      <main
        id="main"
        tabIndex={-1}
        className="bg-card sm:bg-sidebar flex min-h-svh w-full flex-1 flex-col outline-none"
        data-consent-placement="auth"
      >
        <FocusPage className="min-h-0">
          <TurboLink
            href={pathsConfig.index}
            className="focus-visible:outline-ring flex min-h-11 shrink-0 items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <Logo name={t("wordmark")} className="h-8" />
          </TurboLink>
          {children}
        </FocusPage>
      </main>
    </AppSegmentProviders>
  );
}
