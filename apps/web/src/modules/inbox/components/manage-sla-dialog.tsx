"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { inbox } from "../lib/api";
import {
  EMPTY_SLA_DRAFT,
  formatSlaDuration,
  isSlaChannel,
  SLA_CHANNELS,
  SLA_MAX_MINUTES,
  SLA_PRIORITIES,
  SLA_TARGETS,
  slaDraftOf,
  slaPolicyFromDraft,
  toggleIn,
} from "../lib/sla";
import { useErrorMessage, useInboxMutations } from "../lib/use-inbox-mutations";
import { LabelChip } from "./label-chip";

import type {
  SlaDraft,
  SlaDraftError,
  SlaPolicyFields,
  SlaPolicyRow,
  SlaTarget,
  SlaTargetField,
} from "../lib/sla";

const TARGET_OF = {
  firstResponse: "first_response",
  nextResponse: "next_response",
  resolution: "resolution",
} as const satisfies Record<SlaTargetField, SlaTarget>;

const MINUTES_OF = {
  firstResponse: "firstResponseMinutes",
  nextResponse: "nextResponseMinutes",
  resolution: "resolutionMinutes",
} as const satisfies Record<SlaTargetField, keyof SlaPolicyFields>;

interface PolicyRow extends SlaPolicyRow {
  id: string;
}

interface LabelOption {
  id: string;
  name: string;
  color: string;
}

/**
 * Inbox SLA policies (issue #521), for admins and owners: response and
 * resolution targets in business minutes, and the priority, channel and
 * label rules that pick a policy when a conversation reaches the team.
 */
export function ManageSlaDialog({
  organizationId,
  open,
  onOpenChange,
}: {
  organizationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    ...inbox.queries.slaPolicies(organizationId),
    enabled: open,
  });
  const labelsQuery = useQuery({
    ...inbox.queries.labels(organizationId),
    enabled: open,
  });
  const labels = labelsQuery.data?.labels ?? [];
  // Until the labels load, a policy's label ids cannot be told from deleted ones.
  const labelsLoaded = labelsQuery.isSuccess;
  const { createSlaPolicy } = useInboxMutations(organizationId);
  const message = useErrorMessage();
  const [adding, setAdding] = useState(false);
  const policies = query.data?.policies ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("inbox.sla.manageTitle")}</DialogTitle>
          <DialogDescription>
            {t("inbox.sla.manageDescription")}
          </DialogDescription>
        </DialogHeader>
        {adding ? (
          <PolicyForm
            labels={labels}
            labelsLoaded={labelsLoaded}
            submitLabel={t("inbox.sla.create")}
            pending={createSlaPolicy.isPending}
            apiError={
              createSlaPolicy.error ? message(createSlaPolicy.error) : null
            }
            onChange={() => createSlaPolicy.reset()}
            onCancel={() => setAdding(false)}
            onSubmit={(policy) =>
              createSlaPolicy.mutate(
                { organizationId, ...policy },
                { onSuccess: () => setAdding(false) },
              )
            }
          />
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            onClick={() => setAdding(true)}
          >
            <Icons.Plus aria-hidden />
            {t("inbox.sla.add")}
          </Button>
        )}
        {query.isPending ? (
          <Skeleton className="h-9 w-full" />
        ) : query.isError ? (
          <LoadErrorRow
            title={t("inbox.sla.loadError")}
            retryLabel={t("inbox.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : policies.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("inbox.sla.empty")}
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {policies.map((policy) => (
              <PolicyItem
                key={policy.id}
                organizationId={organizationId}
                policy={policy}
                labels={labels}
                labelsLoaded={labelsLoaded}
              />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PolicyItem({
  organizationId,
  policy,
  labels,
  labelsLoaded,
}: {
  organizationId: string;
  policy: PolicyRow;
  labels: LabelOption[];
  labelsLoaded: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const { updateSlaPolicy, deleteSlaPolicy } =
    useInboxMutations(organizationId);
  const message = useErrorMessage();

  if (mode === "edit") {
    return (
      <li className="py-3">
        <PolicyForm
          initial={slaDraftOf(policy)}
          labels={labels}
          labelsLoaded={labelsLoaded}
          submitLabel={t("inbox.sla.save")}
          pending={updateSlaPolicy.isPending}
          apiError={
            updateSlaPolicy.error ? message(updateSlaPolicy.error) : null
          }
          onChange={() => updateSlaPolicy.reset()}
          onCancel={() => setMode("view")}
          onSubmit={(values) =>
            updateSlaPolicy.mutate(
              { organizationId, policyId: policy.id, ...values },
              { onSuccess: () => setMode("view") },
            )
          }
        />
      </li>
    );
  }

  const list = (items: string[]) =>
    new Intl.ListFormat(i18n.language, { type: "unit", style: "short" }).format(
      items,
    );
  const targets = SLA_TARGETS.flatMap((field) => {
    const minutes = policy[MINUTES_OF[field]];
    return typeof minutes === "number"
      ? [
          `${t(`inbox.sla.targets.${TARGET_OF[field]}`)} ${formatSlaDuration(
            minutes * 60_000,
            i18n.language,
          )}`,
        ]
      : [];
  });
  // A label deleted since still narrows the policy (it never matches).
  const labelNames = labelsLoaded
    ? policy.labelIds.map(
        (labelId) =>
          labels.find((label) => label.id === labelId)?.name ??
          t("inbox.sla.deletedLabel"),
      )
    : [];
  const priorities = policy.priorities.map((priority) =>
    t(`inbox.sla.priorities.${priority}`),
  );
  const channels = policy.channels
    .filter(isSlaChannel)
    .map((channel) => t(`inbox.channels.${channel}`));
  const rules = [
    priorities.length > 0
      ? `${t("inbox.sla.priority")}: ${list(priorities)}`
      : null,
    channels.length > 0 ? `${t("inbox.sla.channel")}: ${list(channels)}` : null,
    labelNames.length > 0
      ? `${t("inbox.sla.labels")}: ${list(labelNames)}`
      : null,
  ].filter((rule): rule is string => rule !== null);
  const hasRules =
    policy.priorities.length > 0 ||
    policy.channels.length > 0 ||
    policy.labelIds.length > 0;

  return (
    <li className="flex flex-col gap-2 py-3">
      {mode === "delete" ? (
        <>
          <span dir="auto" className="text-sm">
            {t("inbox.sla.confirmDelete", { name: policy.name })}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={deleteSlaPolicy.isPending}
              onClick={() =>
                deleteSlaPolicy.mutate({ organizationId, policyId: policy.id })
              }
            >
              {t("inbox.sla.delete")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMode("view")}>
              {t("inbox.cancel")}
            </Button>
          </div>
          {deleteSlaPolicy.error ? (
            <p role="alert" className="text-destructive text-sm">
              {message(deleteSlaPolicy.error)}
            </p>
          ) : null}
        </>
      ) : (
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span dir="auto" className="text-sm font-medium">
                {policy.name}
              </span>
              {policy.enabled ? null : (
                <Badge variant="outline">{t("inbox.sla.disabled")}</Badge>
              )}
            </div>
            <p className="text-muted-foreground text-xs">
              {[
                ...targets,
                t(
                  policy.businessHoursOnly
                    ? "inbox.sla.businessHoursShort"
                    : "inbox.sla.allHoursShort",
                ),
              ].join(" · ")}
            </p>
            <p dir="auto" className="text-muted-foreground text-xs">
              {hasRules ? rules.join(" · ") : t("inbox.sla.anyConversation")}
            </p>
          </div>
          <div className="flex shrink-0 gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`${t("inbox.sla.edit")}: ${policy.name}`}
              onClick={() => setMode("edit")}
            >
              <Icons.Pencil aria-hidden />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`${t("inbox.sla.delete")}: ${policy.name}`}
              onClick={() => setMode("delete")}
            >
              <Icons.Trash aria-hidden />
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function PolicyForm({
  initial = EMPTY_SLA_DRAFT,
  labels,
  labelsLoaded,
  submitLabel,
  pending,
  apiError,
  onChange,
  onCancel,
  onSubmit,
}: {
  initial?: SlaDraft;
  labels: LabelOption[];
  labelsLoaded: boolean;
  submitLabel: string;
  pending: boolean;
  apiError: string | null;
  onChange: () => void;
  onCancel: () => void;
  onSubmit: (policy: SlaPolicyFields) => void;
}) {
  const { t } = useTranslation("dashboard");
  const id = useId();
  const errorId = `${id}-error`;
  const [draft, setDraft] = useState<SlaDraft>(initial);
  const [draftError, setDraftError] = useState<SlaDraftError | null>(null);
  const error = draftError ? t(`inbox.sla.errors.${draftError}`) : apiError;
  // Labels deleted since the policy was saved stay listed, so they can be
  // unticked.
  const labelOptions = labelsLoaded
    ? [
        ...labels.map((label) => ({
          value: label.id,
          label: <LabelChip name={label.name} color={label.color} />,
        })),
        ...initial.labelIds
          .filter((labelId) => !labels.some((label) => label.id === labelId))
          .map((labelId) => ({
            value: labelId,
            label: t("inbox.sla.deletedLabel"),
          })),
      ]
    : [];

  const update = (patch: Partial<SlaDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setDraftError(null);
    onChange();
  };

  return (
    <form
      className="flex flex-col gap-4 rounded-lg border p-3"
      aria-describedby={error ? errorId : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        const result = slaPolicyFromDraft(draft);
        if (!result.ok) {
          setDraftError(result.error);
          return;
        }
        onSubmit(result.policy);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-name`}>{t("inbox.sla.name")}</Label>
        <Input
          id={`${id}-name`}
          dir="auto"
          value={draft.name}
          maxLength={80}
          placeholder={t("inbox.sla.namePlaceholder")}
          aria-invalid={draftError === "name" ? true : undefined}
          onChange={(e) => update({ name: e.target.value })}
        />
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm leading-none font-medium">
          {t("inbox.sla.targetsLegend")}
        </legend>
        <p className="text-muted-foreground pt-1 text-xs">
          {t("inbox.sla.targetsHint")}
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          {SLA_TARGETS.map((field) => (
            <div key={field} className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-${field}`}>
                {t(`inbox.sla.targets.${TARGET_OF[field]}`)}
              </Label>
              <Input
                id={`${id}-${field}`}
                type="number"
                inputMode="numeric"
                min={1}
                max={SLA_MAX_MINUTES}
                step={1}
                value={draft[field]}
                placeholder={t("inbox.sla.notTracked")}
                aria-invalid={
                  draftError === "minutes" || draftError === "noTarget"
                    ? true
                    : undefined
                }
                onChange={(e) => update({ [field]: e.target.value })}
              />
            </div>
          ))}
        </div>
      </fieldset>

      <div className="flex items-start gap-2">
        <Checkbox
          id={`${id}-hours`}
          checked={draft.businessHoursOnly}
          onCheckedChange={(checked) => update({ businessHoursOnly: checked })}
          aria-describedby={`${id}-hours-hint`}
        />
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-hours`}>
            {t("inbox.sla.businessHoursOnly")}
          </Label>
          <p id={`${id}-hours-hint`} className="text-muted-foreground text-xs">
            {t("inbox.sla.businessHoursHint")}
          </p>
        </div>
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="text-sm leading-none font-medium">
          {t("inbox.sla.rulesLegend")}
        </legend>
        <p className="text-muted-foreground pt-1 text-xs">
          {t("inbox.sla.rulesHint")}
        </p>
        <CheckboxGroup
          id={`${id}-priority`}
          legend={t("inbox.sla.priority")}
          options={SLA_PRIORITIES.map((priority) => ({
            value: priority,
            label: t(`inbox.sla.priorities.${priority}`),
          }))}
          selected={draft.priorities}
          onToggle={(priority) =>
            update({ priorities: toggleIn(draft.priorities, priority) })
          }
        />
        <CheckboxGroup
          id={`${id}-channel`}
          legend={t("inbox.sla.channel")}
          options={SLA_CHANNELS.map((channel) => ({
            value: channel,
            label: t(`inbox.channels.${channel}`),
          }))}
          selected={draft.channels}
          onToggle={(channel) =>
            update({ channels: toggleIn(draft.channels, channel) })
          }
        />
        {labelOptions.length > 0 ? (
          <CheckboxGroup
            id={`${id}-label`}
            legend={t("inbox.sla.labels")}
            options={labelOptions}
            selected={draft.labelIds}
            onToggle={(labelId) =>
              update({ labelIds: toggleIn(draft.labelIds, labelId) })
            }
          />
        ) : null}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-position`}>{t("inbox.sla.position")}</Label>
          <Input
            id={`${id}-position`}
            type="number"
            inputMode="numeric"
            min={0}
            max={1000}
            step={1}
            value={draft.position}
            aria-describedby={`${id}-position-hint`}
            aria-invalid={draftError === "position" ? true : undefined}
            onChange={(e) => update({ position: e.target.value })}
          />
          <p
            id={`${id}-position-hint`}
            className="text-muted-foreground text-xs"
          >
            {t("inbox.sla.positionHint")}
          </p>
        </div>
        <div className="flex items-center gap-2 sm:pt-6">
          <Checkbox
            id={`${id}-enabled`}
            checked={draft.enabled}
            onCheckedChange={(checked) => update({ enabled: checked })}
          />
          <Label htmlFor={`${id}-enabled`}>{t("inbox.sla.enabled")}</Label>
        </div>
      </div>

      {error ? (
        <p id={errorId} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {submitLabel}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          {t("inbox.cancel")}
        </Button>
      </div>
    </form>
  );
}

/** A labelled group of checkboxes; none checked means "any". */
function CheckboxGroup<V extends string>({
  id,
  legend,
  options,
  selected,
  onToggle,
}: {
  id: string;
  legend: string;
  options: { value: V; label: React.ReactNode }[];
  selected: readonly V[];
  onToggle: (value: V) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-muted-foreground text-xs font-medium">
        {legend}
      </legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
        {options.map((option) => (
          <div key={option.value} className="flex items-center gap-2">
            <Checkbox
              id={`${id}-${option.value}`}
              checked={selected.includes(option.value)}
              onCheckedChange={() => onToggle(option.value)}
            />
            <Label htmlFor={`${id}-${option.value}`} className="font-normal">
              {option.label}
            </Label>
          </div>
        ))}
      </div>
    </fieldset>
  );
}
