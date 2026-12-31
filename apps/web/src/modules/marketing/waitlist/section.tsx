import { HEARD_FROM_OPTIONS } from "@workspace/auth";

import { getTranslation } from "~/lib/i18n";

import type { WaitlistFormProps } from "./waitlist-form";

/** The translated signup source question, for a waitlist form. */
export const getHeardFrom = async (): Promise<
  WaitlistFormProps["heardFrom"]
> => {
  const { t } = await getTranslation({ ns: "auth" });
  return {
    label: t("register.heardFrom.label"),
    placeholder: t("register.heardFrom.placeholder"),
    items: HEARD_FROM_OPTIONS.map((value) => ({
      value,
      label: t(`register.heardFrom.options.${value}`),
    })),
  };
};
