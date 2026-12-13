"use client";

import { useTranslation } from "@workspace/i18n";

import { errorKeyOf, RecordsApiError } from "~/modules/common/records/errors";

import { contactErrorKey } from "./state";

/** A translated message for a failed contacts call (contact codes first). */
export function useContactError() {
  const { t } = useTranslation("dashboard");
  return (error: unknown) => {
    const key = contactErrorKey(
      error instanceof RecordsApiError ? error.code : undefined,
    );
    return key
      ? t(`contacts.errors.${key}`)
      : t(`records.${errorKeyOf(error)}`);
  };
}
