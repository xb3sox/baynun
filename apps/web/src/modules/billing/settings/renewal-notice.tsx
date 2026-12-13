"use client";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";

import { formatSar, riyadhDate } from "~/modules/billing/invoices/format";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";

export interface OpenRenewal {
  readonly url: string;
  readonly amount: number;
  readonly currency: string;
  readonly periodEndsAt: string;
}

/**
 * The open renewal invoice (from `/billing/entitlements`). Moyasar does not
 * send API-created invoices to the payer, so this is where the customer
 * gets the hosted payment link.
 */
export const RenewalNotice = ({ renewal }: { renewal: OpenRenewal }) => {
  const { t } = useTranslation("billing");

  return (
    <SettingsCard data-testid="billing-renewal">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("settings.renewal.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("settings.renewal.description", {
            amount: formatSar(renewal.amount),
            currency: renewal.currency,
            date: riyadhDate(renewal.periodEndsAt),
          })}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent>
        <a
          href={renewal.url}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants({ size: "sm" })}
        >
          {t("settings.renewal.pay")}
        </a>
      </SettingsCardContent>
    </SettingsCard>
  );
};
