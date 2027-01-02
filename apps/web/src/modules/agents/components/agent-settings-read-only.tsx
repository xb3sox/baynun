"use client";

import { useTranslation } from "@workspace/i18n";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Disclosure } from "@workspace/ui-web/disclosure";

import { SettingsCard } from "~/modules/common/layout/dashboard/settings-card";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { AnsweringModel } from "./answering-model";

import type { AgentDetail } from "../lib/api";
import type { ReactNode } from "react";

/** The same settings for a member: plain text, and who can change it. */
export function AgentSettingsReadOnly({ detail }: { detail: AgentDetail }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const version = detail.latestVersion;

  return (
    <div className="flex w-full max-w-180 min-w-0 flex-col gap-6 pt-2">
      <p className="text-muted-foreground text-sm">
        {t("agents.settingsPage.readOnly")}
      </p>
      <dl className="flex flex-col gap-6 text-sm">
        <Value label={t("agents.nameLabel")}>{detail.agent.name}</Value>
        {detail.language && (
          <Value label={t("agents.create.language.label")}>
            {t(`agents.create.language.${detail.language}`)}
          </Value>
        )}
        {version && (
          <>
            <Value label={t("agents.create.settings.replyStyle.label")}>
              {t(`agents.create.settings.replyStyle.${version.replyStyle}`)}
            </Value>
            <Value label={t("agents.refusalPhraseLabel")}>
              {version.refusalPhrase}
            </Value>
            <Value label={t("agents.create.settings.model.label")}>
              <AnsweringModel
                orgId={activeOrganization?.id ?? ""}
                stored={version.modelName}
              />
            </Value>
          </>
        )}
      </dl>
      <AgentSettingsDetails detail={detail} />
    </div>
  );
}

function Value({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="font-medium">{label}</dt>
      <dd className="text-muted-foreground max-w-prose wrap-anywhere whitespace-pre-line">
        <bdi>{children}</bdi>
      </dd>
    </div>
  );
}

/** What nobody changes here, for the day somebody asks. */
export function AgentSettingsDetails({ detail }: { detail: AgentDetail }) {
  const { t } = useTranslation("dashboard");
  const version = detail.latestVersion;

  return (
    <SettingsCard className="pt-4">
      <Disclosure label={t("agents.settingsPage.details")}>
        <DetailList>
          <DetailRow label={t("agents.health.slug")}>
            <bdi dir="ltr" translate="no">
              {detail.agent.slug}
            </bdi>
          </DetailRow>
          {version && (
            <>
              <DetailRow label={t("agents.temperatureLabel")}>
                <bdi>{version.temperature}</bdi>
              </DetailRow>
              <DetailRow label={t("agents.review.length")}>
                {t("agents.review.lengthValue", { number: version.maxTokens })}
              </DetailRow>
            </>
          )}
        </DetailList>
      </Disclosure>
    </SettingsCard>
  );
}
