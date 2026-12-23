"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Switch } from "@workspace/ui-web/switch";

import { inbox } from "../../lib/api";
import {
  ACTION_TYPES,
  blankAction,
  blankCondition,
  canSave,
  CHANNELS,
  CONDITION_TYPES,
  MAX_ACTIONS,
  parseTextValues,
  PRIORITIES,
  RULE_EVENTS,
  toggleValue,
} from "../../lib/automation";

import type {
  AutomationAction,
  AutomationCondition,
  RuleEvent,
} from "../../lib/automation";

export interface AutomationFormValues {
  name: string;
  event: RuleEvent;
  enabled: boolean;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
}

/**
 * Create or edit a rule (event, conditions, actions) or a macro (actions
 * only). Errors from the API are shown inline; the dialog closes on success.
 */
export function AutomationFormDialog({
  kind,
  organizationId,
  open,
  onOpenChange,
  initial,
  pending,
  error,
  onSubmit,
}: {
  kind: "rule" | "macro";
  organizationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial?: Partial<AutomationFormValues>;
  pending: boolean;
  error: string | null;
  onSubmit: (values: AutomationFormValues) => void;
}) {
  const { t } = useTranslation("dashboard");
  const editing = initial?.name !== undefined;
  const title =
    kind === "rule"
      ? t(editing ? "automation.rules.editTitle" : "automation.rules.new")
      : t(editing ? "automation.macros.editTitle" : "automation.macros.new");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {t(
              kind === "rule"
                ? "automation.rules.dialogDescription"
                : "automation.macros.dialogDescription",
            )}
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <AutomationForm
            kind={kind}
            organizationId={organizationId}
            initial={initial}
            pending={pending}
            error={error}
            onCancel={() => onOpenChange(false)}
            onSubmit={onSubmit}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function AutomationForm({
  kind,
  organizationId,
  initial,
  pending,
  error,
  onCancel,
  onSubmit,
}: {
  kind: "rule" | "macro";
  organizationId: string;
  initial?: Partial<AutomationFormValues>;
  pending: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (values: AutomationFormValues) => void;
}) {
  const { t } = useTranslation("dashboard");
  const nameId = useId();
  const eventId = useId();
  const enabledId = useId();
  const errorId = useId();
  const [name, setName] = useState(initial?.name ?? "");
  const [event, setEvent] = useState<RuleEvent>(
    initial?.event ?? "conversation_created",
  );
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [conditions, setConditions] = useState<AutomationCondition[]>(
    initial?.conditions ?? [],
  );
  const [actions, setActions] = useState<AutomationAction[]>(
    initial?.actions ?? [],
  );
  const refs = useAutomationRefs(organizationId);
  const draft = { name, conditions, actions };
  const ready = canSave(draft) && !pending;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        onSubmit({ name: name.trim(), event, enabled, conditions, actions });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={nameId}>{t("automation.nameLabel")}</Label>
        <Input
          id={nameId}
          dir="auto"
          value={name}
          maxLength={100}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {kind === "rule" ? (
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex min-w-48 flex-1 flex-col gap-1.5">
            <Label htmlFor={eventId}>{t("automation.rules.eventLabel")}</Label>
            <ChoiceSelect
              id={eventId}
              value={event}
              items={RULE_EVENTS.map((value) => ({
                value,
                label: t(`automation.events.${value}`),
              }))}
              onChange={setEvent}
            />
          </div>
          <div className="flex items-center gap-2 pb-2">
            <Switch
              id={enabledId}
              checked={enabled}
              onCheckedChange={setEnabled}
            />
            <Label htmlFor={enabledId}>{t("automation.rules.enabled")}</Label>
          </div>
        </div>
      ) : null}
      {kind === "rule" ? (
        <ConditionsEditor
          conditions={conditions}
          labels={refs.labels}
          onChange={setConditions}
        />
      ) : null}
      <ActionsEditor actions={actions} refs={refs} onChange={setActions} />
      {kind === "rule" && (
        <section className="bg-muted rounded-lg p-3 text-sm" aria-live="polite">
          <h3 className="font-medium">
            {t(
              enabled
                ? "automation.preview.enabled"
                : "automation.preview.disabled",
            )}
          </h3>
          <p>
            {t(`automation.events.${event}`)} ·{" "}
            {conditions.length
              ? conditions
                  .map((condition) =>
                    t(`automation.conditions.${condition.type}`),
                  )
                  .join(" + ")
              : t("automation.preview.all")}
          </p>
          <ol className="list-decimal ps-5">
            {actions.map((action, index) => (
              <li key={index}>{t(`automation.actions.${action.type}`)}</li>
            ))}
          </ol>
        </section>
      )}
      {error ? (
        <p id={errorId} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!ready}>
          {t("automation.save")}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          {t("automation.cancel")}
        </Button>
      </div>
    </form>
  );
}

interface Choice<T extends string = string> {
  value: T;
  label: string;
}

interface AutomationRefs {
  labels: Choice[];
  teams: Choice[];
  staff: Choice[];
  canned: Choice[];
}

/** The workspace's labels, teams, staff and canned replies to pick from. */
function useAutomationRefs(organizationId: string): AutomationRefs {
  const labels = useQuery(inbox.queries.labels(organizationId));
  const teams = useQuery(inbox.queries.teams(organizationId));
  const canned = useQuery(inbox.queries.cannedResponses(organizationId));
  return {
    labels: (labels.data?.labels ?? []).map((l) => ({
      value: l.id,
      label: l.name,
    })),
    teams: (teams.data?.teams ?? []).map((team) => ({
      value: team.id,
      label: team.name,
    })),
    staff: (teams.data?.staff ?? []).map((s) => ({
      value: s.userId,
      label: s.name || s.email,
    })),
    canned: (canned.data?.cannedResponses ?? []).map((c) => ({
      value: c.id,
      label: c.title,
    })),
  };
}

function ChoiceSelect<T extends string>({
  id,
  value,
  items,
  placeholder,
  ariaLabel,
  onChange,
}: {
  id?: string;
  value: T | null;
  items: Choice<T>[];
  placeholder?: string;
  ariaLabel?: string;
  onChange: (value: T) => void;
}) {
  return (
    <Select
      items={items}
      value={value || null}
      onValueChange={(next) => {
        const picked = items.find((item) => item.value === next);
        if (picked) onChange(picked.value);
      }}
    >
      <SelectTrigger
        id={id}
        size="sm"
        className="w-full min-w-0"
        aria-label={ariaLabel}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent align="start">
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <bdi>{item.label}</bdi>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Adds an item of a chosen type; types already used can be excluded. */
function AddPicker<T extends string>({
  label,
  types,
  labelOf,
  onAdd,
}: {
  label: string;
  types: readonly T[];
  labelOf: (type: T) => string;
  onAdd: (type: T) => void;
}) {
  if (types.length === 0) return null;
  return (
    <Select
      items={types.map((value) => ({ value, label: labelOf(value) }))}
      value={null}
      onValueChange={(next) => {
        const type = types.find((t) => t === next);
        if (type) onAdd(type);
      }}
    >
      <SelectTrigger size="sm" className="w-fit" aria-label={label}>
        <Icons.Plus aria-hidden />
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent align="start">
        {types.map((type) => (
          <SelectItem key={type} value={type}>
            {labelOf(type)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ConditionsEditor({
  conditions,
  labels,
  onChange,
}: {
  conditions: AutomationCondition[];
  labels: Choice[];
  onChange: (conditions: AutomationCondition[]) => void;
}) {
  const { t } = useTranslation("dashboard");
  const used = new Set(conditions.map((c) => c.type));
  const replace = (index: number, next: AutomationCondition) =>
    onChange(conditions.map((c, i) => (i === index ? next : c)));

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">
        {t("automation.conditions.title")}
      </legend>
      <p className="text-muted-foreground text-xs">
        {t("automation.conditions.hint")}
      </p>
      <ul className="flex flex-col gap-2">
        {conditions.map((condition, index) => (
          <li
            key={condition.type}
            className="bg-muted/40 flex flex-col gap-2 rounded-md p-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">
                {t(`automation.conditions.${condition.type}`)}
              </span>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t("automation.conditions.remove", {
                  name: t(`automation.conditions.${condition.type}`),
                })}
                onClick={() =>
                  onChange(conditions.filter((_, i) => i !== index))
                }
              >
                <Icons.X aria-hidden />
              </Button>
            </div>
            <ConditionValue
              condition={condition}
              labels={labels}
              onChange={(next) => replace(index, next)}
            />
          </li>
        ))}
      </ul>
      <AddPicker
        label={t("automation.conditions.add")}
        types={CONDITION_TYPES.filter((type) => !used.has(type))}
        labelOf={(type) => t(`automation.conditions.${type}`)}
        onAdd={(type) => onChange([...conditions, blankCondition(type)])}
      />
    </fieldset>
  );
}

function ConditionValue({
  condition,
  labels,
  onChange,
}: {
  condition: AutomationCondition;
  labels: Choice[];
  onChange: (next: AutomationCondition) => void;
}) {
  const { t } = useTranslation("dashboard");
  const textId = useId();
  const [text, setText] = useState(
    condition.type === "text_contains" ? condition.values.join(", ") : "",
  );

  switch (condition.type) {
    case "channel":
      return (
        <CheckboxGroup
          legend={t("automation.conditions.channel")}
          items={CHANNELS.map((value) => ({
            value,
            label: t(`automation.channels.${value}`),
          }))}
          selected={condition.channels}
          onToggle={(value) =>
            onChange({
              ...condition,
              channels: toggleValue(condition.channels, value),
            })
          }
        />
      );
    case "priority":
      return (
        <CheckboxGroup
          legend={t("automation.conditions.priority")}
          items={PRIORITIES.map((value) => ({
            value,
            label: t(`automation.priorities.${value}`),
          }))}
          selected={condition.priorities}
          onToggle={(value) =>
            onChange({
              ...condition,
              priorities: toggleValue(condition.priorities, value),
            })
          }
        />
      );
    case "label":
      return labels.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          {t("automation.conditions.noLabels")}
        </p>
      ) : (
        <CheckboxGroup
          legend={t("automation.conditions.label")}
          items={labels}
          selected={condition.labelIds}
          onToggle={(value) =>
            onChange({
              ...condition,
              labelIds: toggleValue(condition.labelIds, value),
            })
          }
        />
      );
    case "text_contains":
      return (
        <div className="flex flex-col gap-1">
          <Input
            id={textId}
            dir="auto"
            value={text}
            aria-label={t("automation.conditions.text_contains")}
            aria-describedby={`${textId}-hint`}
            onChange={(e) => {
              setText(e.target.value);
              onChange({
                ...condition,
                values: parseTextValues(e.target.value),
              });
            }}
          />
          <p id={`${textId}-hint`} className="text-muted-foreground text-xs">
            {t("automation.conditions.textHint")}
          </p>
        </div>
      );
    case "business_hours":
      return (
        <ChoiceSelect
          ariaLabel={t("automation.conditions.business_hours")}
          value={condition.within ? "within" : "outside"}
          items={[
            { value: "within", label: t("automation.conditions.within") },
            { value: "outside", label: t("automation.conditions.outside") },
          ]}
          onChange={(value) =>
            onChange({ ...condition, within: value === "within" })
          }
        />
      );
  }
}

function CheckboxGroup<T extends string>({
  legend,
  items,
  selected,
  onToggle,
}: {
  legend: string;
  items: Choice<T>[];
  selected: readonly T[];
  onToggle: (value: T) => void;
}) {
  const id = useId();
  return (
    <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
      <legend className="sr-only">{legend}</legend>
      {items.map((item) => (
        <div key={item.value} className="flex items-center gap-2">
          <Checkbox
            id={`${id}-${item.value}`}
            checked={selected.includes(item.value)}
            onCheckedChange={() => onToggle(item.value)}
          />
          <Label htmlFor={`${id}-${item.value}`} className="font-normal">
            <bdi>{item.label}</bdi>
          </Label>
        </div>
      ))}
    </fieldset>
  );
}

function ActionsEditor({
  actions,
  refs,
  onChange,
}: {
  actions: AutomationAction[];
  refs: AutomationRefs;
  onChange: (actions: AutomationAction[]) => void;
}) {
  const { t } = useTranslation("dashboard");
  const replace = (index: number, next: AutomationAction) =>
    onChange(actions.map((a, i) => (i === index ? next : a)));

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">
        {t("automation.actions.title")}
      </legend>
      <p className="text-muted-foreground text-xs">
        {t("automation.actions.hint")}
      </p>
      <ol className="flex flex-col gap-2">
        {actions.map((action, index) => (
          <li
            // Actions may repeat and reorder only by removal; the index is
            // their identity here.
            // oxlint-disable-next-line react/no-array-index-key
            key={index}
            className="bg-muted/40 flex flex-wrap items-center gap-2 rounded-md p-2"
          >
            <span className="min-w-32 text-sm font-medium">
              {index + 1}. {t(`automation.actions.${action.type}`)}
            </span>
            <div className="min-w-40 flex-1">
              <ActionValue
                action={action}
                refs={refs}
                onChange={(next) => replace(index, next)}
              />
            </div>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t("automation.actions.remove", {
                name: t(`automation.actions.${action.type}`),
                position: index + 1,
              })}
              onClick={() => onChange(actions.filter((_, i) => i !== index))}
            >
              <Icons.X aria-hidden />
            </Button>
          </li>
        ))}
      </ol>
      {actions.length < MAX_ACTIONS ? (
        <AddPicker
          label={t("automation.actions.add")}
          types={ACTION_TYPES}
          labelOf={(type) => t(`automation.actions.${type}`)}
          onAdd={(type) => onChange([...actions, blankAction(type)])}
        />
      ) : null}
      {actions.some((a) => a.type === "send_canned_reply") ? (
        <p className="text-muted-foreground text-xs">
          {t("automation.actions.replyHint")}
        </p>
      ) : null}
    </fieldset>
  );
}

function ActionValue({
  action,
  refs,
  onChange,
}: {
  action: AutomationAction;
  refs: AutomationRefs;
  onChange: (next: AutomationAction) => void;
}) {
  const { t } = useTranslation("dashboard");
  const pick = (items: Choice[], value: string, set: (v: string) => void) =>
    items.length === 0 ? (
      <p className="text-muted-foreground text-xs">
        {t("automation.actions.nothingToPick")}
      </p>
    ) : (
      <ChoiceSelect
        ariaLabel={t(`automation.actions.${action.type}`)}
        placeholder={t("automation.actions.choose")}
        value={value}
        items={items}
        onChange={set}
      />
    );

  switch (action.type) {
    case "assign_team":
      return pick(refs.teams, action.teamId, (teamId) =>
        onChange({ ...action, teamId }),
      );
    case "assign_user":
      return pick(refs.staff, action.userId, (userId) =>
        onChange({ ...action, userId }),
      );
    case "add_label":
      return pick(refs.labels, action.labelId, (labelId) =>
        onChange({ ...action, labelId }),
      );
    case "send_canned_reply":
      return pick(refs.canned, action.cannedResponseId, (cannedResponseId) =>
        onChange({ ...action, cannedResponseId }),
      );
    case "set_priority":
      return (
        <ChoiceSelect
          ariaLabel={t("automation.actions.set_priority")}
          value={action.priority}
          items={PRIORITIES.map((value) => ({
            value,
            label: t(`automation.priorities.${value}`),
          }))}
          onChange={(value) =>
            onChange({
              ...action,
              priority: value,
            })
          }
        />
      );
    case "resolve":
    case "handoff":
      return null;
  }
}
