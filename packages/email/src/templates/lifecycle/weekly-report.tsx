import * as React from "react";
import { Heading, Link, Preview, Text } from "react-email";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "../_components/button";
import { Layout } from "../_components/layout/layout";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.WEEKLY_REPORT] &
  CommonEmailProps;

const KEY = "lifecycleEmail.weeklyReport";

/**
 * The weekly workspace report (issue #512): volume, resolution rate,
 * handoffs, unanswered questions and top topics of the last week, one
 * button to Analytics and where to turn it off. Numbers arrive formatted.
 */
export const WeeklyReport = async ({
  url,
  settingsUrl,
  workspace,
  period,
  conversations,
  previousConversations,
  resolutionRate,
  handedOff,
  unanswered,
  topics,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <Layout origin={getOrigin(url)} locale={i18n.language}>
      <Preview>{t(`${KEY}.preview`, { workspace, conversations })}</Preview>
      <Heading className="leading-tight tracking-tight">
        {t(`${KEY}.heading`, { workspace })}
      </Heading>
      <Text className="text-muted-foreground">
        {t(`${KEY}.period`, { period })}
      </Text>
      <Text className="m-0">
        {t(`${KEY}.conversations`, {
          count: conversations,
          previous: previousConversations,
        })}
      </Text>
      <Text className="m-0">
        {resolutionRate
          ? t(`${KEY}.resolutionRate`, { rate: resolutionRate })
          : t(`${KEY}.noResolutionRate`)}
      </Text>
      <Text className="m-0">{t(`${KEY}.handedOff`, { count: handedOff })}</Text>
      <Text className="mt-0">
        {t(`${KEY}.unanswered`, { count: unanswered })}
      </Text>
      <Heading as="h2" className="text-base">
        {t(`${KEY}.topicsHeading`)}
      </Heading>
      {topics.length > 0 ? (
        topics.map((topic) => (
          <Text key={topic} className="m-0">
            {`• ${topic}`}
          </Text>
        ))
      ) : (
        <Text className="m-0">{t(`${KEY}.noTopics`)}</Text>
      )}
      <Text />
      <Button href={url}>{t(`${KEY}.cta`)}</Button>
      <Text className="text-muted-foreground">
        {t(`${KEY}.optOut`, { workspace })}{" "}
        <Link href={settingsUrl}>{t(`${KEY}.optOutLink`)}</Link>
      </Text>
    </Layout>
  );
};

WeeklyReport.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t(`${KEY}.subject`);
};

WeeklyReport.PreviewProps = {
  url: "http://localhost:3000/dashboard/al-reef/analytics?period=7",
  settingsUrl: "http://localhost:3000/dashboard/al-reef/settings",
  workspace: "Al Reef Store",
  period: "29 November to 5 December 2026",
  conversations: "128",
  previousConversations: "97",
  resolutionRate: "82%",
  handedOff: "14",
  unanswered: "6",
  topics: ["shipping (41)", "returns (22)", "sizes (9)"],
  locale: "ar",
};

export default WeeklyReport;
