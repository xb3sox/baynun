import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { weekStart } from "../utils/period";
import { ltr, personal } from "../utils/personal";
import { Button } from "./_components/button";
import { Facts } from "./_components/facts";
import { Layout } from "./_components/layout/layout";
import { Heading, Text } from "./_components/text";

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
    <Layout
      origin={getOrigin(url)}
      locale={i18n.language}
      preview={t(`${KEY}.preview`)}
    >
      <Heading className="mb-1">{t(`${KEY}.heading`)}</Heading>
      <Text muted>
        {t(`${KEY}.week`, { date: weekStart(week, i18n.language) })}
      </Text>
      <Text>
        {workspaces.length > 0
          ? // The list is cut to the riskiest when many need help.
            t(`${KEY}.${workspaces.length < needHelp ? "intro" : "introAll"}`, {
              needHelp,
              total,
            })
          : t(`${KEY}.allHealthy`)}
      </Text>
      {workspaces.length > 0 && (
        <Facts
          locale={i18n.language}
          items={workspaces.map(({ name, url: store, score, reasons }) => ({
            label: personal(name),
            labelHref: store,
            value: ltr(`${score}/100`),
            // The points each reason cost, under the score they add up to.
            notes: reasons.map((entry) => ({
              text: t(`healthReasons.${entry.signal}.${entry.reason}`, {
                ...entry.values,
                defaultValue: entry.reason,
              }),
              value: t(`${KEY}.points`, { points: entry.points }),
            })),
          }))}
        />
      )}
      <Button href={url}>{t(`${KEY}.cta`)}</Button>
      <Text muted>{t(`${KEY}.note`)}</Text>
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
  needHelp: 2,
  total: 40,
  workspaces: [
    {
      name: "Al Reef Store",
      score: 25,
      reasons: [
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
          signal: "payments",
          reason: "failed",
          points: 20,
          values: { count: 1 },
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
      score: 70,
      reasons: [
        {
          signal: "handover",
          reason: "high",
          points: 15,
          values: { percent: 60, count: 12, total: 20 },
        },
        {
          signal: "conversations",
          reason: "dropped",
          points: 10,
          values: { count: 20, previous: 52 },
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
