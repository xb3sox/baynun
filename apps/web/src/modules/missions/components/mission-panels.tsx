"use client";

import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Card } from "@workspace/ui-web/card";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Progress } from "@workspace/ui-web/progress";

import { formatDateTime } from "~/modules/common/records/format";
import { ChannelLabel, LtrValue } from "~/modules/common/records/values";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { SectionHeading } from "~/modules/contacts/components/contact-section";

import { MISSION_STATS } from "../lib/missions";
import { keepEnd } from "../lib/quiet-hours";
import { templateTitle } from "../lib/template-text";
import { PHONE_TOUCH } from "./mission-layout";
import { QuietLine } from "./setup/follow-ups-step";
import { useMissionSenders } from "./setup/use-mission-senders";

import type { Mission } from "../lib/api";

const CARD = "min-w-0 gap-3 p-4 shadow-none max-md:pt-1.5";

/** How far it got, then where everyone else stands. Needs at least one contact. */
export function MissionResults({
  mission: { stats },
  className,
}: {
  mission: Mission;
  className?: string;
}) {
  const { t } = useTranslation("dashboard");
  const headingId = useId();
  // Nobody there says nothing, except that nothing was sent.
  const counts = MISSION_STATS.filter(
    (stat) => stats[stat] > 0 || stat === "messagesSent",
  );
  const reached = t("missions.reachedLine", {
    reached: stats.goalReached,
    total: stats.contacts,
  });
  return (
    <section aria-labelledby={headingId} className="contents">
      <Card className={cn(CARD, className)}>
        <SectionHeading id={headingId}>{t("missions.results")}</SectionHeading>
        <div className="flex flex-col gap-2 text-sm">
          <p className="font-medium">{reached}</p>
          <Progress
            aria-label={reached}
            value={Math.round((stats.goalReached / stats.contacts) * 100)}
          />
        </div>
        <dl className="grid gap-x-6 pt-1 text-sm max-lg:grid-cols-2 max-sm:gap-x-4">
          {counts.map((stat) => (
            <div
              key={stat}
              className="flex min-h-8 items-center justify-between gap-2"
            >
              <dt className="text-muted-foreground min-w-0">
                {t(`missions.stats.${stat}`)}
              </dt>
              <dd className="tabular-nums">{stats[stat]}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </section>
  );
}

/** What was decided at the start. Nothing here can change while it runs. */
export function MissionSetupPanel({
  organizationId,
  mission,
  segmentHref,
  className,
}: {
  organizationId: string;
  mission: Mission;
  segmentHref: (segmentId: string) => string;
  className?: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const headingId = useId();
  const { channel, quietHours, startedAt, completedAt } = mission;
  // Its name only: without it the rest of the setup still reads well.
  const sender = useMissionSenders(organizationId, channel, {
    withDisabled: true,
  }).items.find(
    ({ value }) => value === (mission.connectionId ?? mission.channelId),
  );

  return (
    <section aria-labelledby={headingId} className="contents">
      <Card className={cn(CARD, className)}>
        <SectionHeading id={headingId}>{t("missions.setup")}</SectionHeading>
        <DetailList>
          <DetailRow label={t("missions.short.from")}>
            <ChannelLabel channel={channel} className="flex" />
            {sender ? (
              <bdi dir={channel === "whatsapp" ? "ltr" : undefined}>
                {sender.label}
              </bdi>
            ) : null}
          </DetailRow>
          <DetailRow label={t("missions.short.segment")}>
            {mission.segmentId && mission.segmentName ? (
              <Link
                href={segmentHref(mission.segmentId)}
                className={cn(
                  PHONE_TOUCH,
                  "focus-visible:outline-ring rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid",
                )}
              >
                <bdi>{mission.segmentName}</bdi>
              </Link>
            ) : (
              t("missions.segmentDeleted")
            )}
          </DetailRow>
          {mission.templateName ? (
            <DetailRow label={t("missions.short.template")}>
              <LtrValue>
                {templateTitle(mission.templateName)}
                {mission.templateLanguage
                  ? ` (${mission.templateLanguage})`
                  : null}
              </LtrValue>
            </DetailRow>
          ) : null}
          {mission.parameters.length > 0 ? (
            <DetailRow label={t("missions.values")}>
              <ul>
                {mission.parameters.map((value, index) => (
                  <li key={index} dir="auto">
                    {value}
                  </li>
                ))}
              </ul>
            </DetailRow>
          ) : null}
          {mission.message ? (
            <DetailRow label={t("missions.fields.message")}>
              <p dir="auto" className="whitespace-pre-wrap">
                {mission.message}
              </p>
            </DetailRow>
          ) : null}
          <DetailRow label={t("missions.short.approval")}>
            {t(`missions.approval.${mission.approval}`)}
          </DetailRow>
          <DetailRow label={t("missions.short.messages")}>
            {t("missions.pace", {
              max: mission.maxAttempts,
              count: mission.followUpAfterHours,
            })}
          </DetailRow>
          <DetailRow label={t("missions.fields.quietHours")}>
            <QuietLine
              draft={{
                quietStart: String(quietHours.start),
                quietEnd: String(quietHours.end),
                timezone: mission.timezone,
              }}
            />
          </DetailRow>
          {startedAt ? (
            <DetailRow label={t("missions.columns.started")}>
              <time dateTime={startedAt}>
                {keepEnd(formatDateTime(startedAt, i18n.language))}
              </time>
            </DetailRow>
          ) : null}
          {completedAt ? (
            <DetailRow label={t("missions.finished")}>
              <time dateTime={completedAt}>
                {keepEnd(formatDateTime(completedAt, i18n.language))}
              </time>
            </DetailRow>
          ) : null}
        </DetailList>
      </Card>
    </section>
  );
}
