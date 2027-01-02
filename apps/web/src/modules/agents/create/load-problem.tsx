"use client";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { RetryButton } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

import { useApiErrorText } from "../hooks/use-api-error-text";

import type { RetryButtonProps } from "@workspace/ui-web/error-retry";

/** The agent did not load; everything else on the step needs it. */
export function LoadProblem({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: RetryButtonProps["onRetry"];
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  return (
    <Alert variant="destructive">
      <Icons.TriangleAlert />
      <AlertTitle>{t("agents.create.preview.loadError")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p>{errorText(error)}</p>
        <RetryButton label={t("agents.retry")} onRetry={onRetry} />
      </AlertDescription>
    </Alert>
  );
}
