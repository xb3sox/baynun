"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { Switch } from "@workspace/ui-web/switch";

import { useTestDraft } from "../hooks/use-test-draft";
import { AgentHealthGroup } from "./agent-health-group";
import { LanguageField } from "./language-field";

import type { PlaygroundChat } from "../hooks/use-playground-chat";
import type { AgentLanguage } from "../lib/create-flow";

/** Beside the test chat: the open source, how to test, how the agent does. */
export function PlaygroundPanel({
  agentId,
  idPrefix,
  chat,
  hasDraft,
  customerLanguage,
  onCustomerLanguageChange,
  className,
  groupClassName,
}: {
  agentId: string;
  /** Shown beside the chat and in a sheet: ids need a prefix. */
  idPrefix: string;
  chat: PlaygroundChat;
  hasDraft: boolean;
  customerLanguage: AgentLanguage;
  onCustomerLanguageChange: (language: AgentLanguage) => void;
  className?: string;
  /** Each of the two groups: this chat, and the agent as a whole. */
  groupClassName?: string;
}) {
  const { t } = useTranslation("dashboard");
  const [wantsDraft, setWantsDraft] = useTestDraft();
  const source = chat.selectedSource;

  return (
    <div className={className}>
      <div
        data-slot="card"
        className={cn("flex flex-col *:shrink-0", groupClassName)}
      >
        {source && (
          <section
            aria-labelledby={`${idPrefix}-sources`}
            className="mb-4 flex flex-col gap-2 border-b pb-4 text-sm"
          >
            <h2 id={`${idPrefix}-sources`} className="font-semibold">
              {t("agents.citationsHeading")}
            </h2>
            <SourcePassage source={source} />
          </section>
        )}
        <h2 className="text-sm font-semibold">{t("agents.dock.settings")}</h2>
        {hasDraft && (
          <SettingRow
            label={t("agents.draftToggle")}
            description={t("agents.draftHint")}
            htmlFor={`${idPrefix}-draft`}
            descriptionId={`${idPrefix}-draft-hint`}
            className="flex-nowrap border-0!"
          >
            <Switch
              id={`${idPrefix}-draft`}
              aria-describedby={`${idPrefix}-draft-hint`}
              checked={wantsDraft}
              disabled={chat.isBusy}
              onCheckedChange={(checked) => void setWantsDraft(checked)}
            />
          </SettingRow>
        )}
        <SettingRow
          label={t("agents.strictToggle")}
          description={t("agents.strictHint")}
          htmlFor={`${idPrefix}-strict`}
          descriptionId={`${idPrefix}-strict-hint`}
          className="flex-nowrap border-0!"
        >
          <Switch
            id={`${idPrefix}-strict`}
            aria-describedby={`${idPrefix}-strict-hint`}
            checked={chat.isStrict}
            onCheckedChange={chat.setIsStrict}
          />
        </SettingRow>
        <div className="pt-3">
          <LanguageField
            idPrefix={`${idPrefix}-visitor`}
            value={customerLanguage}
            onChange={onCustomerLanguageChange}
            label={t("agents.playgroundLanguage.label")}
            hint={t("agents.playgroundLanguage.hint")}
          />
        </div>
      </div>

      <div data-slot="card" className={groupClassName}>
        <AgentHealthGroup agentId={agentId} idPrefix={idPrefix} />
      </div>
    </div>
  );
}

/** The exact words of the source a reply used. */
export function SourcePassage({
  source,
}: {
  source: NonNullable<PlaygroundChat["selectedSource"]>;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <>
      <p className="font-medium wrap-anywhere">
        <bdi>{source.sourceName ?? t("inbox.sources.heading")}</bdi>
        {source.pageNumber !== null && (
          <span className="text-muted-foreground font-normal">
            {" · "}
            {t("agents.hostedCitationPage", { page: source.pageNumber })}
          </span>
        )}
      </p>
      <blockquote
        dir="auto"
        className="text-muted-foreground border-s-2 ps-3 wrap-anywhere whitespace-pre-wrap"
      >
        {source.quotedContent}
      </blockquote>
    </>
  );
}
