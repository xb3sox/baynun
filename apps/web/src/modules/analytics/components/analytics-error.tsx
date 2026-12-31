"use client";

import { useRouter } from "next/navigation";

import { Trans, useTranslation } from "@workspace/i18n";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { RetryButton } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

/**
 * What did not load, a retry, and support for when that does not help.
 * Without its own `onRetry` it asks the server again, in place.
 */
export function AnalyticsError({
  title,
  onRetry,
}: {
  title: string;
  onRetry?: () => unknown;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const router = useRouter();
  return (
    <EmptyState role="alert" icon={<Icons.TriangleAlert />} title={title}>
      <div className="flex flex-col items-center gap-4">
        <RetryButton
          label={t("analytics.error.retry")}
          // Inside the button's own transition: it stays busy until the page is back.
          onRetry={onRetry ?? (() => router.refresh())}
        />
        <p className="text-muted-foreground text-sm text-pretty">
          <Trans
            t={t}
            i18n={i18n}
            i18nKey="analytics.error.support"
            components={{ support: <SupportLink /> }}
          />
        </p>
      </div>
    </EmptyState>
  );
}

function SupportLink({ children }: { children?: React.ReactNode }) {
  return (
    <TurboLink
      href={pathsConfig.marketing.contact}
      // Below the letters: Arabic ones hang under the line and would be cut.
      className="text-primary focus-visible:outline-ring relative rounded-sm underline underline-offset-2 outline-none [text-underline-position:under] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:after:absolute max-md:after:-inset-x-2 max-md:after:-inset-y-3"
    >
      {children}
    </TurboLink>
  );
}
