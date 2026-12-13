"use client";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Icons } from "@workspace/ui-web/icons";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { ApiError } from "../lib/api-error";

/** A failed save of the flows, with the API's flow-specific refusals named. */
export function FlowSaveError({ error }: { error: unknown }) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const message =
    error instanceof ApiError && error.code === "agent.flow_tool_unavailable"
      ? t("agents.flows.problems.toolUnavailable")
      : errorText(error);
  return (
    <Alert variant="destructive">
      <Icons.TriangleAlert />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
