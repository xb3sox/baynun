"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@workspace/ui-web/input-group";
import { Label } from "@workspace/ui-web/label";
import { SettingRow } from "@workspace/ui-web/setting-row";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { Switch } from "@workspace/ui-web/switch";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";

import { inbox } from "../lib/api";
import { ONE_LINE } from "../lib/one-line";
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
import { LabelName } from "./label-form";
import { NEW, useManageForm } from "./manage-list-dialog";

import type {
  SlaDraft,
  SlaDraftError,
  SlaPolicyFields,
  SlaPolicyRow,
  SlaTarget,
  SlaTargetField,
} from "../lib/sla";
import type { LabelRow } from "./label-form";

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

/**
 * Response times (issue #521), for admins and owners: how fast the team
 * should reply and close, in business minutes, and which conversations each
 * rule is for. The rules come first; one opens in place of the list.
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
  const form = useManageForm();
  return (
    <Sheet open={open} {...form.windowProps(onOpenChange)}>
      <SheetContent size="sm">
        <div id={form.id} className="flex min-h-0 flex-1 flex-col">
          <ResponseTimes organizationId={organizationId} form={form} />
        </div>
      </SheetContent>
    </Sheet>
  );
}

type ManageForm = ReturnType<typeof useManageForm>;

function ResponseTimes({
  organizationId,
  form,
}: {
  organizationId: string;
  form: ManageForm;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(inbox.queries.slaPolicies(organizationId));
  const labelsQuery = useQuery(inbox.queries.labels(organizationId));
  // Until the labels load, a rule's label ids cannot be told from deleted ones.
  const labels = labelsQuery.data?.labels;
  const policies = query.data?.policies;
  const policy = policies?.find(({ id }) => id === form.editing);

  if (policy || form.editing === NEW) {
    return (
      <PolicyForm
        organizationId={organizationId}
        policy={policy}
        labels={labels}
        onClose={form.close}
      />
    );
  }

  return (
    <>
      <SheetHeader className="pe-14">
        <SheetTitle>{t("inbox.sla.manageTitle")}</SheetTitle>
        <SheetDescription>{t("inbox.sla.manageDescription")}</SheetDescription>
      </SheetHeader>
      <SheetBody className="gap-3 pb-6">
        {policies ? (
          <>
            {policies.length === 0 ? (
              <p className="text-muted-foreground">{t("inbox.sla.empty")}</p>
            ) : (
              <PolicyList
                organizationId={organizationId}
                policies={policies}
                labels={labels}
                form={form}
              />
            )}
            <div data-manage={NEW}>
              <Button
                type="button"
                variant="outline"
                onClick={() => form.open(NEW)}
              >
                <Icons.Plus aria-hidden />
                {t("inbox.sla.add")}
              </Button>
            </div>
          </>
        ) : query.isError ? (
          <ErrorRetry
            title={t("inbox.sla.loadError")}
            description={t("loadError.fix")}
            retryLabel={t("inbox.retry")}
            onRetry={() => query.refetch()}
          />
        ) : (
          <div role="status" aria-label={t("records.loading")}>
            {[36, 48].map((width) => (
              <div key={width} className="flex flex-col gap-2 py-3">
                <Skeleton className="h-4" style={{ width: `${width}%` }} />
                <Skeleton className="h-3 w-3/4" />
              </div>
            ))}
          </div>
        )}
      </SheetBody>
    </>
  );
}

function PolicyList({
  organizationId,
  policies,
  labels,
  form,
}: {
  organizationId: string;
  policies: readonly PolicyRow[];
  labels: readonly LabelRow[] | undefined;
  form: ManageForm;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const { deleteSlaPolicy } = useInboxMutations(organizationId);
  const message = useErrorMessage();
  const [deleting, setDeleting] = useState<PolicyRow | null>(null);

  return (
    <>
      <ul
        aria-label={t("inbox.sla.manageTitle")}
        className="divide-border/70 -mt-2 divide-y"
      >
        {policies.map((policy) => (
          <li key={policy.id} data-manage={policy.id} className="py-3">
            <div className="flex items-center gap-3">
              <span className="flex min-w-0 flex-1">
                <bdi
                  title={policy.name}
                  className={cn(ONE_LINE, "font-medium")}
                >
                  {policy.name}
                </bdi>
              </span>
              <StatusDot
                tone={policy.enabled ? "success" : "neutral"}
                className="text-[0.8125rem]"
              >
                {t(policy.enabled ? "inbox.sla.on" : "inbox.sla.disabled")}
              </StatusDot>
              <div className="-my-1.5 max-md:-my-3">
                <RowMenu name={policy.name}>
                  <DropdownMenuItem onClick={() => form.open(policy.id)}>
                    <Icons.Pencil aria-hidden />
                    {t("common:edit")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      deleteSlaPolicy.reset();
                      setDeleting(policy);
                    }}
                  >
                    <Icons.Trash aria-hidden />
                    {t("common:delete")}
                  </DropdownMenuItem>
                </RowMenu>
              </div>
            </div>
            <PolicySummary policy={policy} labels={labels} />
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={t("inbox.sla.deleteTitle", { name: deleting?.name ?? "" })}
        description={t("inbox.sla.deleteHint")}
        confirmLabel={t("common:delete")}
        destructive
        keepOpen
        pending={deleteSlaPolicy.isPending}
        error={deleteSlaPolicy.error ? message(deleteSlaPolicy.error) : null}
        onConfirm={() => {
          if (!deleting) return;
          deleteSlaPolicy.mutate(
            { organizationId, policyId: deleting.id },
            {
              onSuccess: () => {
                setDeleting(null);
                form.removed();
              },
            },
          );
        }}
      />
    </>
  );
}

/** How fast a rule is, and for whom. */
function PolicySummary({
  policy,
  labels,
}: {
  policy: PolicyRow;
  labels: readonly LabelRow[] | undefined;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const onlyFor = useOnlyFor(labels)(policy);
  const targets = SLA_TARGETS.flatMap((field) => {
    const minutes = policy[MINUTES_OF[field]];
    if (minutes === null) return [];
    const time = formatSlaDuration(minutes * 60_000, i18n.language);
    return [
      t("inbox.sla.status", {
        target: t(`inbox.sla.targets.${TARGET_OF[field]}`),
        time: isolate(time),
      }),
    ];
  });
  // Business hours are the usual case, so only the other one is said.
  if (!policy.businessHoursOnly) targets.push(t("inbox.sla.allHoursShort"));

  return (
    <div className="text-muted-foreground flex flex-col gap-0.5 pt-0.5 text-[0.8125rem]">
      <p>{targets.join(" · ")}</p>
      <p>
        {onlyFor
          ? `${t("inbox.sla.rulesLegend")}: ${onlyFor}`
          : t("inbox.sla.anyConversation")}
      </p>
    </div>
  );
}

/** "Urgent, High · WhatsApp": which conversations a rule is for, if not all. */
function useOnlyFor(labels: readonly LabelRow[] | undefined) {
  const { t, i18n } = useTranslation("dashboard");
  const list = new Intl.ListFormat(i18n.language, {
    type: "unit",
    style: "short",
  });
  return (rule: {
    priorities: SlaPolicyFields["priorities"];
    channels: readonly string[];
    labelIds: readonly string[];
  }): string | null => {
    const groups = [
      rule.priorities.map((priority) => t(`inbox.sla.priorities.${priority}`)),
      rule.channels
        .filter(isSlaChannel)
        .map((channel) => t(`inbox.channels.${channel}`)),
      // A label deleted since still narrows the rule (it never matches).
      labels
        ? rule.labelIds.map((id) =>
            isolate(
              labels.find((label) => label.id === id)?.name ??
                t("inbox.sla.deletedLabel"),
            ),
          )
        : rule.labelIds.slice(0, 1).map(() => t("inbox.sla.labels")),
    ].filter((group) => group.length > 0);
    return groups.length > 0
      ? groups.map((group) => list.format(group)).join(" · ")
      : null;
  };
}

function PolicyForm({
  organizationId,
  policy,
  labels,
  onClose,
}: {
  organizationId: string;
  /** Missing for a new one. */
  policy: PolicyRow | undefined;
  labels: readonly LabelRow[] | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const id = useId();
  const errorId = `${id}-error`;
  const { createSlaPolicy, updateSlaPolicy } =
    useInboxMutations(organizationId);
  const message = useErrorMessage();
  const onlyFor = useOnlyFor(labels);
  const [draft, setDraft] = useState<SlaDraft>(
    policy ? slaDraftOf(policy) : EMPTY_SLA_DRAFT,
  );
  const [draftError, setDraftError] = useState<SlaDraftError | null>(null);
  const save = policy ? updateSlaPolicy : createSlaPolicy;
  const error = draftError
    ? t(`inbox.sla.errors.${draftError}`)
    : save.error
      ? message(save.error)
      : null;
  // Labels deleted since the rule was saved stay listed, so they can be
  // unticked.
  const labelOptions = labels
    ? [
        ...labels.map((label) => ({
          value: label.id,
          label: <LabelName name={label.name} color={label.color} />,
        })),
        ...(policy?.labelIds ?? [])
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
    save.reset();
  };

  return (
    <form
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      aria-describedby={error ? errorId : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (save.isPending) return;
        const result = slaPolicyFromDraft(draft);
        if (!result.ok) {
          setDraftError(result.error);
          return;
        }
        const done = { onSuccess: onClose };
        if (policy) {
          updateSlaPolicy.mutate(
            { organizationId, policyId: policy.id, ...result.policy },
            done,
          );
        } else {
          createSlaPolicy.mutate({ organizationId, ...result.policy }, done);
        }
      }}
    >
      <SheetHeader className="flex-row items-center gap-2 pe-14">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="-ms-1.5 max-md:-my-2.5 max-md:-ms-3 max-md:size-11"
          aria-label={t("inbox.sla.back")}
          onClick={onClose}
        >
          <Icons.ArrowLeft aria-hidden className="rtl:-scale-x-100" />
        </Button>
        <SheetTitle>
          {t(policy ? "inbox.sla.editTitle" : "inbox.sla.add")}
        </SheetTitle>
      </SheetHeader>

      <SheetBody className="gap-6 pb-6">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-name`}>{t("inbox.sla.name")}</Label>
          <Input
            id={`${id}-name`}
            dir="auto"
            autoComplete="off"
            value={draft.name}
            maxLength={80}
            placeholder={t("inbox.sla.namePlaceholder")}
            aria-invalid={draftError === "name" ? true : undefined}
            onChange={(e) => update({ name: e.target.value })}
          />
        </div>

        <fieldset aria-describedby={`${id}-targets-hint`}>
          <legend className="leading-none font-medium">
            {t("inbox.sla.targetsLegend")}
          </legend>
          <p
            id={`${id}-targets-hint`}
            className="text-muted-foreground pt-1.5 text-[0.8125rem]"
          >
            {t("inbox.sla.targetsHint")}
          </p>
          <div className="flex flex-col gap-2 pt-3">
            {SLA_TARGETS.map((field) => (
              <div
                key={field}
                className="flex items-center justify-between gap-3"
              >
                <Label htmlFor={`${id}-${field}`} className="font-normal">
                  {t(`inbox.sla.targets.${TARGET_OF[field]}`)}
                </Label>
                <InputGroup className="w-40 shrink-0">
                  <InputGroupInput
                    id={`${id}-${field}`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={SLA_MAX_MINUTES}
                    step={1}
                    value={draft[field]}
                    aria-describedby={`${id}-minutes`}
                    aria-invalid={
                      draftError === "minutes" || draftError === "noTarget"
                        ? true
                        : undefined
                    }
                    onChange={(e) => update({ [field]: e.target.value })}
                  />
                  <InputGroupAddon align="inline-end">
                    {t("inbox.sla.minutes")}
                  </InputGroupAddon>
                </InputGroup>
              </div>
            ))}
            <span id={`${id}-minutes`} hidden>
              {t("inbox.sla.minutes")}
            </span>
          </div>
        </fieldset>

        <div>
          <SettingRow
            className="border-t"
            label={t("inbox.sla.businessHoursOnly")}
            description={t("inbox.sla.businessHoursHint")}
            htmlFor={`${id}-hours`}
            descriptionId={`${id}-hours-hint`}
          >
            <Switch
              id={`${id}-hours`}
              checked={draft.businessHoursOnly}
              onCheckedChange={(checked) =>
                update({ businessHoursOnly: checked })
              }
              aria-describedby={`${id}-hours-hint`}
            />
          </SettingRow>
          <Disclosure
            label={t("inbox.sla.rulesLegend")}
            summary={onlyFor(draft) ?? t("inbox.sla.everyConversation")}
            className="border-b py-1.5"
            contentClassName="flex flex-col gap-5"
          >
            <p className="text-muted-foreground text-[0.8125rem]">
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
          </Disclosure>

          <SettingRow
            label={t("inbox.sla.position")}
            description={t("inbox.sla.positionHint")}
            htmlFor={`${id}-position`}
            descriptionId={`${id}-position-hint`}
          >
            <Input
              id={`${id}-position`}
              type="number"
              inputMode="numeric"
              min={0}
              max={1000}
              step={1}
              className="w-20"
              value={draft.position}
              aria-describedby={`${id}-position-hint`}
              aria-invalid={draftError === "position" ? true : undefined}
              onChange={(e) => update({ position: e.target.value })}
            />
          </SettingRow>
          <SettingRow label={t("inbox.sla.enabled")} htmlFor={`${id}-enabled`}>
            <Switch
              id={`${id}-enabled`}
              checked={draft.enabled}
              onCheckedChange={(checked) => update({ enabled: checked })}
            />
          </SettingRow>
        </div>
      </SheetBody>

      <SheetFooter className="gap-3 border-t">
        {error ? (
          <p id={errorId} role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button type="submit" disabled={save.isPending}>
            {t(policy ? "inbox.sla.save" : "inbox.sla.create")}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("inbox.cancel")}
          </Button>
        </div>
      </SheetFooter>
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
    <fieldset>
      <legend className="leading-none font-medium">{legend}</legend>
      <div className="grid grid-cols-2 gap-x-4 pt-1.5">
        {options.map((option) => (
          <Label
            key={option.value}
            htmlFor={`${id}-${option.value}`}
            className="min-h-9 min-w-0 cursor-pointer gap-2.5 font-normal max-md:min-h-11"
          >
            <Checkbox
              id={`${id}-${option.value}`}
              checked={selected.includes(option.value)}
              onCheckedChange={() => onToggle(option.value)}
            />
            <span className="min-w-0">{option.label}</span>
          </Label>
        ))}
      </div>
    </fieldset>
  );
}
