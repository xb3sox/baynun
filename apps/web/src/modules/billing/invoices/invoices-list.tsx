"use client";

import { formatDate, useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";

import { pathsConfig } from "~/config/paths";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { TurboLink } from "~/modules/common/turbo-link";

import { formatSar } from "./format";

import type { TaxInvoiceListItem } from "@workspace/api/schema";

/**
 * The workspace's tax invoices. Rendered only for owners and admins; the
 * rows are resolved on the server and passed in.
 */
export const InvoicesList = ({
  invoices,
  organizationSlug,
}: {
  invoices: TaxInvoiceListItem[];
  organizationSlug: string;
}) => {
  const { t, i18n } = useTranslation("billing");

  return (
    <SettingsCard data-testid="billing-invoices">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("invoice.list.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("invoice.list.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent>
        {invoices.length ? (
          <RecordList
            columns="minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) 8rem"
            // The section's own line closes it.
            className="max-md:border-b-0"
            headers={[
              t("invoice.list.number"),
              t("invoice.list.date"),
              t("invoice.list.total"),
            ]}
          >
            {invoices.map((invoice) => (
              <RecordRow key={invoice.id}>
                <div className="min-w-0">
                  <RecordLink
                    aria-label={t("invoice.list.viewLabel", {
                      number: invoice.invoiceNumber,
                    })}
                    render={
                      <TurboLink
                        href={pathsConfig.invoice(organizationSlug, invoice.id)}
                      />
                    }
                  >
                    <bdi dir="ltr">{invoice.invoiceNumber}</bdi>
                  </RecordLink>
                </div>
                <RecordCell
                  phone="below"
                  label={t("invoice.list.date")}
                  className="tabular-nums"
                >
                  {formatDate(invoice.issuedAt, i18n.language)}
                </RecordCell>
                <RecordCell
                  phone="end"
                  label={t("invoice.list.total")}
                  className="text-foreground tabular-nums"
                >
                  <span className="inline-flex items-center gap-2">
                    <bdi dir="ltr">
                      {formatSar(invoice.total)} {invoice.currency}
                    </bdi>
                    <Icons.ChevronRight
                      aria-hidden
                      className="text-muted-foreground size-4 md:hidden rtl:-scale-x-100"
                    />
                  </span>
                </RecordCell>
                <RecordCell aria-hidden className="text-end">
                  {t("invoice.list.view")}
                </RecordCell>
              </RecordRow>
            ))}
          </RecordList>
        ) : (
          <p
            className="text-muted-foreground text-sm"
            data-testid="billing-invoices-empty"
          >
            {t("invoice.list.empty")}
          </p>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
};
