"use client";

import { useEffect, useTransition } from "react";

import { Trans, useTranslation } from "@workspace/i18n";
import { captureException } from "@workspace/monitoring-web";
import { BRAND } from "@workspace/shared/constants";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { Logo } from "~/modules/common/wordmark";

/**
 * Laid out as `EmptyState`, with the h1 a whole page needs and the logo, since
 * the header is gone with the page. The way on comes first; support, and the
 * code it asks for, is for when that did not help.
 */
export default function Error({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const { t, i18n } = useTranslation("common");
  const [isRetrying, startRetry] = useTransition();
  const title = t("error.page.title");

  useEffect(() => {
    captureException(error);
  }, [error]);

  return (
    <main className="flex flex-1 flex-col items-center px-4 pt-8 pb-10 sm:pt-10">
      <Logo name={t("wordmark")} className="h-8" />

      <div className="flex flex-1 flex-col items-center justify-center gap-4 py-10 text-center">
        <Icons.TriangleAlert
          aria-hidden
          className="text-muted-foreground size-5"
        />
        <h1 className="text-xl font-semibold text-balance">{title}</h1>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            disabled={isRetrying}
            focusableWhenDisabled
            onClick={() => startRetry(retry)}
          >
            {isRetrying && <Spinner aria-hidden />}
            {t("error.page.retry")}
          </Button>
          <TurboLink
            href={pathsConfig.index}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("goBackHome")}
          </TurboLink>
        </div>

        {/* Never render error.message: it can leak internals and is not localized. */}
        <div className="text-muted-foreground flex max-w-md flex-col gap-1 text-sm text-pretty">
          {error.digest ? (
            <p>
              {t("error.reference")} <code dir="ltr">{error.digest}</code>
            </p>
          ) : null}
          <p>
            <Trans
              t={t}
              i18n={i18n}
              i18nKey={
                error.digest ? "error.page.sendCode" : "error.page.description"
              }
              components={{
                support: (
                  <SupportLink
                    subject={
                      error.digest ? `${title} · ${error.digest}` : title
                    }
                  />
                ),
              }}
            />
          </p>
        </div>
      </div>
    </main>
  );
}

/** An email with the reference in its subject, so nobody has to copy it. */
const SupportLink = ({
  subject,
  children,
}: {
  readonly subject: string;
  readonly children?: React.ReactNode;
}) => (
  <a
    href={`mailto:${BRAND.supportEmail}?subject=${encodeURIComponent(subject)}`}
    // Below the letters: Arabic ones hang under the line and would be cut.
    className="text-primary underline underline-offset-2 [text-underline-position:under]"
  >
    {children}
  </a>
);
