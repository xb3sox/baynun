"use client";

import { useTranslation } from "@workspace/i18n";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { Textarea } from "@workspace/ui-web/textarea";

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
  SettingsForm,
} from "~/modules/common/layout/dashboard/settings-card";
import { SettingsSkeleton } from "~/modules/common/states/skeletons";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { useAgentSettings } from "../hooks/use-agent-settings";
import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import {
  AgentSettingsDetails,
  AgentSettingsReadOnly,
} from "./agent-settings-read-only";
import { LanguageField } from "./language-field";
import { ModelField } from "./model-field";
import { ReplyStyleField } from "./reply-style-field";

import type { AgentDetail } from "../lib/api";
import type { ReactNode } from "react";

const ID = "agent-settings";

/**
 * "General": the agent's name, language and how it replies. The agent's own
 * frame loads it, and says so when that fails.
 */
export function AgentSettingsView() {
  const { detail } = useAgentWorkspace();
  const canEdit = usePermission({ agent: ["update"] });

  if (!detail || canEdit.isLoading) return <SettingsSkeleton sections={2} />;
  if (!canEdit.allowed) return <AgentSettingsReadOnly detail={detail} />;
  return (
    <SettingsForm>
      <AgentSettingsForm key={detail.agent.id} detail={detail} />
      <AgentSettingsDetails detail={detail} />
    </SettingsForm>
  );
}

function AgentSettingsForm({ detail }: { detail: AgentDetail }) {
  const { t } = useTranslation("dashboard");
  const { values, change, errors, save, isDirty, models } =
    useAgentSettings(detail);

  return (
    <form
      method="post"
      noValidate
      className="flex min-w-0 flex-col gap-6"
      // Enter in the name saves too.
      onSubmit={(event) => {
        event.preventDefault();
        if (isDirty) void save();
      }}
    >
      <SettingsCard>
        <SettingsCardHeader>
          <SettingsCardTitle>
            {t("agents.settingsPage.identity")}
          </SettingsCardTitle>
        </SettingsCardHeader>
        <SettingsCardContent className="flex flex-col gap-6">
          <Field data-invalid={!!errors.name}>
            <FieldLabel htmlFor={`${ID}-name`}>
              {t("agents.nameLabel")}
            </FieldLabel>
            <Input
              id={`${ID}-name`}
              dir="auto"
              autoComplete="off"
              maxLength={100}
              required
              value={values.name}
              aria-invalid={!!errors.name}
              aria-describedby={`${ID}-name-hint`}
              onChange={(event) => change("name", event.target.value)}
              className="max-w-md"
            />
            <Hint id={`${ID}-name-hint`} error={errors.name}>
              {t("agents.settingsPage.nameHint")}
            </Hint>
          </Field>
          <LanguageField
            idPrefix={ID}
            value={values.language}
            onChange={(language) => change("language", language)}
            hint={t("agents.create.settings.languageHint")}
          />
        </SettingsCardContent>
      </SettingsCard>

      <SettingsCard>
        <SettingsCardHeader>
          <SettingsCardTitle>
            {t("agents.settingsPage.replies")}
          </SettingsCardTitle>
          <SettingsCardDescription>
            {t("agents.settingsPage.wait")}
          </SettingsCardDescription>
        </SettingsCardHeader>
        <SettingsCardContent className="flex flex-col gap-6">
          <ReplyStyleField
            idPrefix={ID}
            value={values.replyStyle}
            onChange={(style) => change("replyStyle", style)}
          />
          <Field data-invalid={!!errors.refusalPhrase}>
            <FieldLabel htmlFor={`${ID}-refusalPhrase`}>
              {t("agents.refusalPhraseLabel")}
            </FieldLabel>
            <Textarea
              id={`${ID}-refusalPhrase`}
              dir="auto"
              maxLength={500}
              required
              value={values.refusalPhrase}
              aria-invalid={!!errors.refusalPhrase}
              aria-describedby={`${ID}-refusalPhrase-hint`}
              onChange={(event) => change("refusalPhrase", event.target.value)}
              className="min-h-18 md:text-sm"
            />
            <Hint id={`${ID}-refusalPhrase-hint`} error={errors.refusalPhrase}>
              {t("agents.settingsPage.fallbackHint")}
            </Hint>
          </Field>
          <ModelField
            idPrefix={ID}
            catalog={models.catalog}
            hasError={models.hasError}
            onRetry={models.retry}
            liveModel={
              detail.activeModelName ?? detail.latestVersion?.modelName
            }
            draftModel={detail.latestVersion?.modelName}
            isPublished={!!detail.agent.currentReleaseId}
            value={values.modelName}
            onChange={(model) => change("modelName", model)}
            onUseAnswering={models.useAnswering}
          />
        </SettingsCardContent>
      </SettingsCard>
    </form>
  );
}

/** The error takes the hint's place: it says the same and more. */
function Hint({
  id,
  error,
  children,
}: {
  id: string;
  error: string | undefined;
  children: ReactNode;
}) {
  return error ? (
    <FieldError id={id}>{error}</FieldError>
  ) : (
    <FieldDescription id={id}>{children}</FieldDescription>
  );
}
