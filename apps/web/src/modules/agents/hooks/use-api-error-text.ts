"use client";

import { useCallback } from "react";

import { useTranslation } from "@workspace/i18n";

import { authClient } from "~/lib/auth/client";

import { secretHostDenial } from "../actions/lib/secret-hosts";
import {
  ApiError,
  classifyApiError,
  specificApiMessage,
} from "../lib/api-error";

/** Turns any API failure into the translated sentence the create flow shows. */
export function useApiErrorText() {
  const { t } = useTranslation("dashboard");
  const { data: session } = authClient.useSession();
  return useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.code === "agent.version_changed")
        return t("agents.review.changed");
      const denial = secretHostDenial(error);
      if (denial) {
        return denial.secret && denial.host
          ? t("agents.create.errors.secretHost", denial)
          : t("agents.create.errors.secretHostUnnamed");
      }
      // Fallback: client checks mirror the API's host rules.
      if (
        error instanceof ApiError &&
        error.code === "tool.invalid_allowed_hosts"
      ) {
        return t("agents.actions.secrets.hostsError");
      }
      const kind = classifyApiError(error, {
        emailVerified: session?.user.emailVerified,
      });
      return (
        specificApiMessage(error, kind) ?? t(`agents.create.errors.${kind}`)
      );
    },
    [session?.user.emailVerified, t],
  );
}
