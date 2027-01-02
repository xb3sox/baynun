"use client";

import { useParams } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import {
  FocusCard,
  FocusCardHeader,
  FocusPage,
} from "@workspace/ui-web/focus-card";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { HomeLogo } from "~/modules/marketing/focused/home-logo";

/** No such invoice, or not for this person: the page never says which. */
export default function InvoiceNotFound() {
  const { t } = useTranslation(["billing", "common"]);
  const { organization } = useParams<{ organization: string }>();

  return (
    <main>
      <FocusPage>
        <HomeLogo name={t("common:wordmark")} />
        <FocusCard>
          <FocusCardHeader title={t("invoice.document.notFound")} />
          <TurboLink
            href={
              pathsConfig.dashboard.organization(organization).settings.billing
            }
            className={buttonVariants({ variant: "outline" })}
          >
            {t("invoice.document.back")}
          </TurboLink>
        </FocusCard>
      </FocusPage>
    </main>
  );
}
