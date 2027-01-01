"use client";

import { useState } from "react";

import { cn } from "@workspace/ui";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { Switch } from "@workspace/ui-web/switch";

import { AppliesTag } from "~/modules/common/forms/applies-tag";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";

import { useBehaviourErrorText } from "./use-behaviour-error-text";
import { useSaveBehaviour } from "./use-save-behaviour";

import type { BehaviourPatch } from "./use-save-behaviour";

/** One section of the page: its name, when a change reaches customers. */
export function BehaviourSection({
  id,
  title,
  description,
  applies,
  isWaiting,
  className,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  /** Left out where nobody can change it. */
  applies?: "saved" | "published";
  /** It holds a change that is not published yet. */
  isWaiting?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <SettingsCard aria-labelledby={`${id}-title`}>
      <SettingsCardHeader>
        <div className="flex flex-wrap items-center gap-x-3">
          <SettingsCardTitle id={`${id}-title`}>{title}</SettingsCardTitle>
          {applies ? <AppliesTag when={applies} isWaiting={isWaiting} /> : null}
        </div>
        {description ? (
          <SettingsCardDescription id={`${id}-hint`}>
            {description}
          </SettingsCardDescription>
        ) : null}
      </SettingsCardHeader>
      {/* The section's own room follows the last row, not the row's as well. */}
      <SettingsCardContent
        className={cn(
          "[&>[data-slot=setting-row]:last-child]:min-h-0 [&>[data-slot=setting-row]:last-child]:pb-0",
          className,
        )}
      >
        {children}
      </SettingsCardContent>
    </SettingsCard>
  );
}

/** A switch that saves by itself, and goes back when that fails. */
export function BehaviourSwitch({
  id,
  orgId,
  agentId,
  label,
  hint,
  saved,
  toPatch,
  onTurnOn,
}: {
  id: string;
  orgId: string;
  agentId: string;
  label: string;
  hint: string;
  saved: boolean;
  toPatch: (isOn: boolean) => BehaviourPatch;
  /** Turning on needs more than a switch: opens its form instead. */
  onTurnOn?: () => void;
}) {
  const errorText = useBehaviourErrorText();
  const save = useSaveBehaviour({ orgId, agentId });
  const [target, setTarget] = useState(saved);

  return (
    <SettingRow
      label={label}
      htmlFor={id}
      descriptionId={`${id}-hint`}
      description={
        <>
          {hint}
          {save.error ? (
            <span role="alert" className="text-destructive mt-1 block">
              {errorText(save.error)}
            </span>
          ) : null}
        </>
      }
    >
      <Switch
        id={id}
        checked={save.isPending ? target : saved}
        aria-describedby={`${id}-hint`}
        onCheckedChange={(isOn) => {
          if (save.isPending) return;
          if (isOn && onTurnOn) return onTurnOn();
          setTarget(isOn);
          save.mutate(toPatch(isOn));
        }}
      />
    </SettingRow>
  );
}
