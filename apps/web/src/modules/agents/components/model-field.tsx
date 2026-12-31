"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { FieldDescription } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { RadioGroup, RadioGroupItem } from "@workspace/ui-web/radio-group";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { answeringModel, modelDisplayName } from "../lib/agent-models";

import type { AgentModelOption, AgentModels } from "../lib/agent-models";

/**
 * The AI model the agent answers with (issue #416): the plan's models with
 * their credit multiplier; models above the plan are shown but locked.
 * `liveModel` is the model of the version chat answers with; on a published
 * agent a different pick answers only after the next release. Each model
 * names its provider (issue #534) and where it processes chat data (#671).
 */
export function ModelField({
  idPrefix,
  catalog,
  hasError,
  onRetry,
  liveModel,
  draftModel,
  isPublished,
  value,
  onChange,
  onUseAnswering,
}: {
  idPrefix: string;
  catalog: AgentModels | undefined;
  hasError: boolean;
  /** Loads the models again. Without it the text says how to. */
  onRetry?: () => unknown;
  liveModel: string | null | undefined;
  /** The stored model of the draft a save edits; the live one without it. */
  draftModel?: string;
  isPublished: boolean;
  value: string;
  onChange: (value: string) => void;
  /** Stores the model that stands in for one no longer offered. */
  onUseAnswering?: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const labelId = `${idPrefix}-model-label`;
  const hintId = `${idPrefix}-model-hint`;
  const statusId = `${idPrefix}-model-status`;
  const label = (
    <span id={labelId} className="text-sm font-medium">
      {t("agents.create.settings.model.label")}
    </span>
  );

  if (hasError && !catalog) {
    return (
      <div className="flex flex-col gap-2">
        {label}
        {onRetry ? (
          <LoadErrorRow
            title={t("agents.settingsPage.modelsError")}
            retryLabel={t("agents.retry")}
            onRetry={onRetry}
          />
        ) : (
          <FieldDescription>
            {t("agents.create.settings.model.loadError")}
          </FieldDescription>
        )}
      </div>
    );
  }
  if (!catalog) {
    return (
      <div className="flex flex-col gap-2">
        {label}
        <Skeleton className="h-17 w-full rounded-lg" />
      </div>
    );
  }

  const answering = answeringModel(liveModel, catalog);
  // Saving a model that is on offer settles the notice (#1168).
  const isReplaced =
    answering.replaced && !catalog.models.some((m) => m.model === draftModel);
  const isPendingRelease = isPublished && !!value && value !== answering.model;
  const options: (AgentModelOption & { isLocked: boolean })[] = [
    ...catalog.models.map((m) => ({ ...m, isLocked: false })),
    ...catalog.lockedModels.map((m) => ({ ...m, isLocked: true })),
  ];
  // The hint compares models: with one there is nothing to compare.
  const hasChoice = options.length > 1;

  return (
    <div className="flex flex-col gap-2">
      {label}
      <RadioGroup
        aria-labelledby={labelId}
        aria-describedby={hasChoice ? `${hintId} ${statusId}` : statusId}
        value={value}
        onValueChange={(next) => {
          if (catalog.models.some((m) => m.model === next)) onChange(next);
        }}
        className={ROWS_CLASS}
      >
        {options.map((option) => (
          <ModelRow key={option.model} idPrefix={idPrefix} option={option} />
        ))}
      </RadioGroup>
      {hasChoice && (
        <FieldDescription id={hintId}>
          {t("agents.create.settings.model.hint")}
        </FieldDescription>
      )}
      <div className="flex flex-wrap items-center gap-x-3 text-sm empty:hidden">
        <p id={statusId} role="status" className="empty:hidden">
          {isReplaced
            ? t("agents.create.settings.model.replaced", {
                saved: liveModel,
                model: answering.model,
              })
            : // The checked row says it already, unless another one is picked.
              isPendingRelease &&
              t("agents.create.settings.model.answering", {
                model: answering.model,
              })}
          {isPendingRelease && (
            <>
              {" "}
              {t("agents.create.settings.model.afterPublish", { model: value })}
            </>
          )}
        </p>
        {isReplaced && onUseAnswering && (
          <Button
            type="button"
            variant="link"
            className="h-auto min-h-6 px-0 max-md:min-h-11"
            onClick={onUseAnswering}
          >
            {t("agents.settingsPage.useModel", { model: answering.model })}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The look of the shared `OptionRows`: rows in one box, split by hairlines. */
const ROWS_CLASS =
  "bg-card divide-border gap-0 divide-y overflow-hidden rounded-lg border";

function ModelRow({
  idPrefix,
  option,
}: {
  idPrefix: string;
  option: AgentModelOption & { isLocked: boolean };
}) {
  const { t } = useTranslation("dashboard");
  const id = `${idPrefix}-model-${option.model}`;
  const providerKey = providerLabelKey(option.provider);
  const locationKey = dataLocationLabelKey(option.dataLocation);
  const describedBy = [
    option.isLocked && `${id}-locked`,
    locationKey && `${id}-location`,
    `${id}-credits`,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    // The wrapping label forwards clicks; the ids name the radio itself.
    <label
      htmlFor={id}
      className={cn(
        "flex min-h-11 items-start gap-3 px-3.5 py-3 text-sm transition-colors",
        option.isLocked
          ? "cursor-not-allowed"
          : "hover:bg-muted/50 has-data-checked:bg-accent/60 cursor-pointer",
      )}
    >
      <RadioGroupItem
        id={id}
        value={option.model}
        disabled={option.isLocked}
        aria-labelledby={
          providerKey ? `${id}-name ${id}-provider` : `${id}-name`
        }
        aria-describedby={describedBy}
        className="mt-0.5"
      />
      <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-4 gap-y-0.5">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap gap-x-2">
            <bdi
              id={`${id}-name`}
              dir="ltr"
              translate="no"
              className={cn(
                "font-medium wrap-anywhere",
                option.isLocked && "text-muted-foreground",
              )}
            >
              {modelDisplayName(option)}
            </bdi>
            {providerKey && (
              <span id={`${id}-provider`} className="text-muted-foreground">
                {t(providerKey)}
              </span>
            )}
          </span>
          {locationKey && (
            <span id={`${id}-location`} className="text-muted-foreground">
              {t(locationKey)}
            </span>
          )}
        </span>
        <span className="text-muted-foreground flex flex-col gap-0.5 sm:items-end">
          <span id={`${id}-credits`} className="whitespace-nowrap">
            {t("agents.create.settings.model.credits", {
              multiplier: option.creditMultiplier,
            })}
          </span>
          {option.isLocked && (
            <span
              id={`${id}-locked`}
              className="inline-flex items-center gap-1.5"
            >
              <Icons.Lock aria-hidden className="size-3.5" />
              {t("agents.create.settings.model.locked")}
            </span>
          )}
        </span>
      </span>
    </label>
  );
}

/** The provider's label key; null for one this app does not know. */
function providerLabelKey(provider: string | undefined) {
  switch (provider) {
    case "openai":
      return "agents.create.settings.model.provider.openai";
    case "anthropic":
      return "agents.create.settings.model.provider.anthropic";
    case "google":
      return "agents.create.settings.model.provider.google";
    case "compat":
      return "agents.create.settings.model.provider.compat";
    default:
      return null;
  }
}

/** Where the provider processes chat data (issue #671); null when unknown. */
function dataLocationLabelKey(location: string | undefined) {
  switch (location) {
    case "us":
      return "agents.create.settings.model.dataLocation.us";
    case "global":
      return "agents.create.settings.model.dataLocation.global";
    case "self_hosted":
      return "agents.create.settings.model.dataLocation.self_hosted";
    default:
      return null;
  }
}
