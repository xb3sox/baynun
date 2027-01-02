"use client";

import { formatDate, useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";

import { formatSar } from "~/modules/billing/invoices/format";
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
  const { t, i18n } = useTranslation("billing");

  return (
    <SettingsCard
      data-testid="billing-renewal"
      className="sm:flex-row sm:items-center sm:justify-between sm:gap-6"
    >
      <SettingsCardHeader>
        <SettingsCardTitle>{t("settings.renewal.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("settings.renewal.description", {
            amount: formatSar(renewal.amount),
            currency: renewal.currency,
            date: formatDate(renewal.periodEndsAt, i18n.language),
          })}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent className="shrink-0">
        <a
          href={renewal.url}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants({ className: "max-sm:w-full" })}
        >
          {t("settings.renewal.pay")}
        </a>
      </SettingsCardContent>
    </SettingsCard>
  );
};
