import { notFound, redirect } from "next/navigation";

import { getTaxInvoiceResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getOrganization, getSession } from "~/lib/auth/server";
import { getLocale, getTranslation } from "~/lib/i18n";
import { InvoiceDocument } from "~/modules/billing/invoices/invoice-document";
import { InvoiceFrame } from "~/modules/billing/invoices/invoice-frame";

import type { Metadata } from "next";

/** Private document: never indexed; rendered per request with the session. */
export const generateMetadata = async (): Promise<Metadata> => {
  const { t } = await getTranslation({ ns: "billing" });
  return {
    title: t("invoice.document.title"),
    robots: { index: false, follow: false, nocache: true },
  };
};

/**
 * Printable tax invoice. Outside the dashboard shell so it prints clean.
 * Access is decided by the API (owner/admin of the workspace that bought
 * it, tenant-checked); anything else reads as not found.
 */
export default async function InvoicePage({
  params,
}: {
  params: Promise<{ organization: string; invoiceId: string }>;
}) {
  const { organization, invoiceId } = await params;
  const session = await getSession();
  if (!session?.user) return redirect(pathsConfig.auth.login);

  const activeOrganization = await getOrganization({ slug: organization });
  if (!activeOrganization) return notFound();

  const detail = await handle(api.billing.invoices[":invoiceId"].$get, {
    schema: getTaxInvoiceResponseSchema,
    throwOnError: false,
  })({
    param: { invoiceId },
    query: { referenceId: activeOrganization.id },
  });
  if (!detail) return notFound();

  // The page's own locale last: getTranslation also sets request-wide
  // formatting locale state.
  const locale = await getLocale();
  const other = locale === "ar" ? "en" : "ar";
  const second = await getTranslation({ locale: other, ns: "billing" });
  const first = await getTranslation({ locale, ns: "billing" });
  const labels =
    locale === "ar"
      ? { ar: first.t, en: second.t }
      : { ar: second.t, en: first.t };

  return (
    <InvoiceFrame
      backHref={
        pathsConfig.dashboard.organization(organization).settings.billing
      }
      backLabel={first.t("invoice.document.back")}
      printLabel={first.t("invoice.document.print")}
    >
      <InvoiceDocument detail={detail} labels={labels} />
    </InvoiceFrame>
  );
}
