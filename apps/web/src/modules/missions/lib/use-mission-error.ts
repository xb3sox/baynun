"use client";

import { useCallback } from "react";

import { useTranslation } from "@workspace/i18n";

import { errorKeyOf, RecordsApiError } from "~/modules/common/records/errors";

import { missionErrorKey } from "./missions";

import type { MissionErrorContext } from "./missions";

/** Turns any missions API failure into the translated sentence to show. */
export function useMissionErrorText(context: MissionErrorContext = "action") {
  const { t } = useTranslation("dashboard");
  return useCallback(
    (error: unknown) => {
      const key =
        error instanceof RecordsApiError
          ? missionErrorKey({ status: error.status, code: error.code }, context)
          : null;
      return key
        ? t(`missions.errors.${key}`)
        : t(`records.${errorKeyOf(error)}`);
    },
    [context, t],
  );
}
