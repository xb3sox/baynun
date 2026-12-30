"use client";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { useApiErrorText } from "../hooks/use-api-error-text";

/** The agent did not load; everything else on the step needs it. */
export function LoadProblem({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  return (
    <Alert variant="destructive">
      <Icons.TriangleAlert />
      <AlertTitle>{t("agents.create.preview.loadError")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p>{errorText(error)}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          {t("agents.retry")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
