"use client";

import { useTranslation } from "@workspace/i18n";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { ApiError } from "../lib/api-error";

/** What went wrong with a save, in words that say what to do. */
export function useBehaviourErrorText() {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  return (error: unknown) => {
    const code = error instanceof ApiError ? error.code : undefined;
    if (code === "agent.unknown_prompt_variable") {
      return t("agents.behaviour.variables.inUse");
    }
    if (code === "agent.procedure_tool_unavailable") {
      return t("agents.behaviour.procedures.errors.toolUnavailable");
    }
    return errorText(error);
  };
}
