"use client";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { RadioGroup, RadioGroupItem } from "@workspace/ui-web/radio-group";
import { Skeleton } from "@workspace/ui-web/skeleton";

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
  liveModel,
  draftModel,
  isPublished,
  value,
  onChange,
}: {
  idPrefix: string;
  catalog: AgentModels | undefined;
  hasError: boolean;
  liveModel: string | null | undefined;
  /** The stored model of the draft a save edits; the live one without it. */
  draftModel?: string;
  isPublished: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const labelId = `${idPrefix}-model-label`;
  const hintId = `${idPrefix}-model-hint`;
  const statusId = `${idPrefix}-model-status`;

  if (hasError) {
    return (
      <div className="flex flex-col gap-2">
        <span id={labelId} className="text-sm font-medium">
          {t("agents.create.settings.model.label")}
        </span>
        <FieldDescription>
          {t("agents.create.settings.model.loadError")}
        </FieldDescription>
      </div>
    );
  }
  if (!catalog) return <Skeleton className="h-24 w-full" />;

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
      <span id={labelId} className="text-sm font-medium">
        {t("agents.create.settings.model.label")}
      </span>
      <RadioGroup
        aria-labelledby={labelId}
        aria-describedby={hasChoice ? `${hintId} ${statusId}` : statusId}
        value={value}
        onValueChange={(next) => {
          if (catalog.models.some((m) => m.model === next)) onChange(next);
        }}
        className="flex flex-col gap-2"
      >
        {options.map((option) => {
          const nameId = `${idPrefix}-model-${option.model}-name`;
          const creditsId = `${idPrefix}-model-${option.model}-credits`;
          const lockedId = `${idPrefix}-model-${option.model}-locked`;
          const providerId = `${idPrefix}-model-${option.model}-provider`;
          const providerKey = providerLabelKey(option.provider);
          const locationId = `${idPrefix}-model-${option.model}-location`;
          const locationKey = dataLocationLabelKey(option.dataLocation);
          const describedBy = [
            option.isLocked && lockedId,
            locationKey && locationId,
            creditsId,
          ]
            .filter(Boolean)
            .join(" ");
          return (
            // Same pattern as LanguageField: the wrapping label forwards clicks.
            <FieldLabel
              key={option.model}
              className={
                option.isLocked
                  ? "flex min-h-10 w-full cursor-not-allowed flex-wrap items-center gap-2 rounded-md border px-3 py-2 opacity-60"
                  : "has-data-checked:border-primary has-data-checked:bg-primary/5 flex min-h-10 w-full cursor-pointer flex-wrap items-center gap-2 rounded-md border px-3 py-2"
              }
            >
              <RadioGroupItem
                value={option.model}
                disabled={option.isLocked}
                aria-labelledby={
                  providerKey ? `${nameId} ${providerId}` : nameId
                }
                aria-describedby={describedBy}
              />
              <span
                id={nameId}
                dir="ltr"
                className="font-mono text-xs whitespace-nowrap"
              >
                {modelDisplayName(option)}
              </span>
              {providerKey && (
                <span id={providerId} className="text-muted-foreground text-xs">
                  {t(providerKey)}
                </span>
              )}
              {option.isLocked && (
                <Badge id={lockedId} variant="outline">
                  {t("agents.create.settings.model.locked")}
                </Badge>
              )}
              {locationKey && (
                <span id={locationId} className="text-muted-foreground text-xs">
                  {t(locationKey)}
                </span>
              )}
              <span
                id={creditsId}
                className="text-muted-foreground ms-auto text-xs"
              >
                {t("agents.create.settings.model.credits", {
                  multiplier: option.creditMultiplier,
                })}
              </span>
            </FieldLabel>
          );
        })}
      </RadioGroup>
      {hasChoice && (
        <FieldDescription id={hintId}>
          {t("agents.create.settings.model.hint")}
        </FieldDescription>
      )}
      <p id={statusId} className="text-sm" role="status">
        {isReplaced
          ? t("agents.create.settings.model.replaced", {
              saved: liveModel,
              model: answering.model,
            })
          : t("agents.create.settings.model.answering", {
              model: answering.model,
            })}
        {isPendingRelease && (
          <>
            {" "}
            {t("agents.create.settings.model.afterPublish", { model: value })}
          </>
        )}
      </p>
    </div>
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
