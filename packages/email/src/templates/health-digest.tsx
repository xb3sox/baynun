import * as React from "react";
import { Heading, Preview, Section, Text } from "react-email";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "./_components/button";
import { Layout } from "./_components/layout/layout";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.HEALTH_DIGEST] &
  CommonEmailProps;

const KEY = "lifecycleEmail.healthDigest";

/**
 * Weekly customer health digest for the platform admins (issue #586): the
 * riskiest stores this week, each with its score and the signals that cost
 * it points, so someone can reach out before they churn.
 */
export const HealthDigest = async ({
  url,
  week,
  needHelp,
  total,
  workspaces,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <Layout origin={getOrigin(url)} locale={i18n.language}>
      <Preview>{t(`${KEY}.preview`, { week })}</Preview>
      <Heading className="leading-tight tracking-tight">
        {t(`${KEY}.heading`, { week })}
      </Heading>
      <Text>
        {workspaces.length > 0
          ? t(`${KEY}.intro`, { needHelp, total })
          : t(`${KEY}.allHealthy`)}
      </Text>
      {workspaces.map((workspace, index) => (
        <Section key={`${index}-${workspace.name}`} className="mb-3">
          <Text className="m-0 font-semibold">
            {t(`${KEY}.workspace`, {
              rank: index + 1,
              name: workspace.name,
              score: workspace.score,
            })}
          </Text>
          {workspace.reasons.map((entry) => (
            <Text key={entry.signal} className="m-0">
              {`• ${t(`${KEY}.reason`, {
                reason: t(`healthReasons.${entry.signal}.${entry.reason}`, {
                  ...entry.values,
                  defaultValue: entry.reason,
                }),
                points: entry.points,
              })}`}
            </Text>
          ))}
        </Section>
      ))}
      <Text />
      <Button href={url}>{t(`${KEY}.cta`)}</Button>
      <Text className="text-muted-foreground">{t(`${KEY}.note`)}</Text>
    </Layout>
  );
};

HealthDigest.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t(`${KEY}.subject`);
};

HealthDigest.PreviewProps = {
  url: "http://localhost:3000/admin/health",
  week: "2026-W50",
  needHelp: 14,
  total: 120,
  workspaces: [
    {
      name: "Al Reef Store",
      score: 25,
      reasons: [
        {
          signal: "payments",
          reason: "failed",
          points: 20,
          values: { count: 2 },
        },
        {
          signal: "activation",
          reason: "notActivated",
          points: 20,
          values: {},
        },
        {
          signal: "conversations",
          reason: "none",
          points: 20,
          values: { count: 0, previous: 0 },
        },
        {
          signal: "ownerLogin",
          reason: "idleLong",
          points: 15,
          values: { days: 41 },
        },
      ],
    },
    {
      name: "Noor Boutique",
      score: 62,
      reasons: [
        {
          signal: "handover",
          reason: "high",
          points: 15,
          values: { percent: 60, count: 12, total: 20 },
        },
        {
          signal: "quota",
          reason: "near",
          points: 5,
          values: { percent: 86, used: 86, limit: 100 },
        },
      ],
    },
  ],
  locale: "ar",
};

export default HealthDigest;
