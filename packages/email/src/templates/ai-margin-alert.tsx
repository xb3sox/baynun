import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { ltr, personal } from "../utils/personal";
import { Button } from "./_components/button";
import { Layout } from "./_components/layout/layout";
import { Heading, Text } from "./_components/text";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.AI_MARGIN_ALERT] &
  CommonEmailProps;

const KEY = "lifecycleEmail.aiMarginAlert";

/**
 * AI margin alert for the platform admins (issue #588): workspaces whose
 * gross margin this month fell below the alert percent and, when crossed,
 * the platform's total AI spend against its monthly cap.
 */
export const AiMarginAlert = async ({
  url,
  period,
  threshold,
  workspaces,
  totalSpend,
  spendCap,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <Layout
      origin={getOrigin(url)}
      locale={i18n.language}
      preview={t(`${KEY}.preview`, { period: ltr(period) })}
    >
      <Heading>{t(`${KEY}.heading`, { period: ltr(period) })}</Heading>
      {workspaces.length > 0 && <Text>{t(`${KEY}.intro`, { threshold })}</Text>}
      {workspaces.map((workspace) => (
        <Text key={workspace.name} className="m-0">
          {`• ${t(
            workspace.margin ? `${KEY}.workspace` : `${KEY}.workspaceNoRevenue`,
            {
              margin: workspace.margin,
              revenue: ltr(workspace.revenue),
              cost: ltr(workspace.cost),
              name: personal(workspace.name),
            },
          )}`}
        </Text>
      ))}
      {totalSpend && (
        <Text>
          {t(`${KEY}.totalSpend`, {
            total: ltr(totalSpend),
            cap: ltr(spendCap),
          })}
        </Text>
      )}
      <Text />
      <Button href={url}>{t(`${KEY}.cta`)}</Button>
      <Text muted>{t(`${KEY}.note`)}</Text>
    </Layout>
  );
};

AiMarginAlert.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t(`${KEY}.subject`);
};

AiMarginAlert.PreviewProps = {
  url: "http://localhost:3000/admin/margins?month=2026-12",
  period: "2026-12",
  threshold: "50%",
  workspaces: [
    { name: "Al Reef Store", margin: "32%", revenue: "$26.40", cost: "$17.95" },
    { name: "Noor Boutique", margin: "", revenue: "$0.00", cost: "$4.10" },
  ],
  totalSpend: "$1,240.00",
  spendCap: "$1,000.00",
  locale: "ar",
};

export default AiMarginAlert;
