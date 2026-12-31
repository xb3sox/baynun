import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { personal } from "../../utils/personal";
import { Button } from "../_components/button";
import { Facts } from "../_components/facts";
import { Layout } from "../_components/layout/layout";
import { Heading, Link, Text } from "../_components/text";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.WEEKLY_REPORT] &
  CommonEmailProps;

const KEY = "lifecycleEmail.weeklyReport";

/** "shipping (5)" as a row: a name reads its own way, its count stays put. */
const topicRow = (topic: string) => {
  const [, name = topic, count = ""] =
    topic.match(/^(.*) \(([^()]+)\)$/s) ?? [];
  return { label: personal(name), value: count };
};

/**
 * The weekly workspace report (issue #512): volume, resolution rate,
 * handoffs, unanswered questions and top topics of the last week, one
 * button to Analytics and where to turn it off. Numbers arrive formatted.
 */
export const WeeklyReport = async ({
  url,
  settingsUrl,
  period,
  conversations,
  previousConversations,
  resolutionRate,
  handedOff,
  unanswered,
  previous,
  topics,
  locale,
  ...props
}: Props) => {
  const workspace = personal(props.workspace);
  const { t, i18n } = await getTranslation({ locale, ns: "common" });
  const weekBefore = (value?: string) =>
    value && t(`${KEY}.facts.weekBefore`, { previous: value });

  return (
    <Layout
      origin={getOrigin(url)}
      locale={i18n.language}
      preview={t(`${KEY}.preview`, { workspace, conversations })}
    >
      <Heading className="mb-1">{t(`${KEY}.heading`, { workspace })}</Heading>
      <Text muted>{t(`${KEY}.period`, { period })}</Text>
      <Facts
        locale={i18n.language}
        items={[
          {
            label: t(`${KEY}.facts.conversations`),
            value: conversations,
            detail: weekBefore(previousConversations),
          },
          {
            label: t(`${KEY}.facts.resolutionRate`),
            value: resolutionRate || t(`${KEY}.facts.noConversations`),
            detail: weekBefore(previous?.resolutionRate),
          },
          {
            label: t(`${KEY}.facts.handedOff`),
            value: handedOff,
            detail: weekBefore(previous?.handedOff),
          },
          {
            label: t(`${KEY}.facts.unanswered`),
            value: unanswered,
            detail: weekBefore(previous?.unanswered),
          },
        ]}
      />
      <Heading as="h2" className="mb-1">
        {t(`${KEY}.topicsHeading`)}
      </Heading>
      {topics.length > 0 ? (
        <Facts locale={i18n.language} items={topics.map(topicRow)} />
      ) : (
        <Text>{t(`${KEY}.noTopics`)}</Text>
      )}
      <Button href={url}>{t(`${KEY}.cta`)}</Button>
      <Text muted>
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
