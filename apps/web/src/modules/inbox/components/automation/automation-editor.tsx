"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { FieldError } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";

import { inbox } from "../../lib/api";
import {
  ACTION_TYPES,
  blankAction,
  blankCondition,
  canSave,
  CHANNELS,
  CONDITION_TYPES,
  isActionComplete,
  isConditionComplete,
  MAX_ACTIONS,
  parseTextValues,
  PRIORITIES,
  RULE_EVENTS,
  toggleValue,
} from "../../lib/automation";
import { useRuleSentence } from "./rule-sentence";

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

type AutomationItem = Partial<AutomationFormValues> & { readonly id: string };

const NAME_MAX = 100;

const valuesOf = (item: AutomationItem | "new"): AutomationFormValues => {
  const from: Partial<AutomationFormValues> = item === "new" ? {} : item;
  return {
    name: from.name ?? "",
    event: from.event ?? "conversation_created",
    enabled: from.enabled ?? true,
    conditions: from.conditions ?? [],
    actions: from.actions ?? [],
  };
};

interface AutomationSheetProps {
  readonly kind: "rule" | "macro";
  readonly organizationId: string;
  /** What is being edited, or a new one; none closes the sheet. */
  readonly item: AutomationItem | "new" | null;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSubmit: (values: AutomationFormValues) => void;
}

/**
 * Create or edit a rule (event, conditions, actions) or a macro (actions
 * only), read from top to bottom like a sentence. The caller closes it once
 * saved; closing it with changes asks first.
 */
export function AutomationSheet({
  kind,
  item,
  onClose,
  ...props
}: AutomationSheetProps) {
  const { t } = useTranslation(["dashboard", "common"]);
  const popup = useRef<HTMLDivElement>(null);
  /** The last one stays while the sheet slides out. */
  const [shown, setShown] = useState(item);
  const [isDirty, setIsDirty] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  const [wasOpen, setWasOpen] = useState(item !== null);
  if (item && item !== shown) setShown(item);
  if (wasOpen !== (item !== null)) {
    setWasOpen(item !== null);
    setIsDirty(false);
    setIsAsking(false);
  }

  const close = () => {
    if (props.pending) return;
    if (isDirty) setIsAsking(true);
    else onClose();
  };
  const group = kind === "rule" ? "rules" : "macros";

  return (
    <Sheet open={item !== null} onOpenChange={(open) => !open && close()}>
      <SheetContent
        ref={popup}
        size="lg"
        // A new one starts with its name; an old one is read first.
        initialFocus={() =>
          shown === "new"
            ? (popup.current?.querySelector("input") ?? true)
            : popup.current
        }
      >
        {shown ? (
          <>
            <SheetHeader className="sm:px-6">
              <SheetTitle className="text-base font-semibold sm:py-1">
                {t(
                  shown === "new"
                    ? `automation.${group}.new`
                    : `automation.${group}.editTitle`,
                )}
              </SheetTitle>
              {kind === "rule" ? (
                <SheetDescription>
                  {t("automation.rules.dialogDescription")}
                </SheetDescription>
              ) : null}
            </SheetHeader>
            <AutomationForm
              {...props}
              kind={kind}
              initial={valuesOf(shown)}
              onDirtyChange={setIsDirty}
              onCancel={close}
            />
          </>
        ) : null}
      </SheetContent>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={t("common:ui.leaveTitle")}
        description={t("common:ui.leaveDescription")}
        confirmLabel={t("common:ui.leave")}
        cancelLabel={t("common:ui.keepEditing")}
        destructive
        keepOpen
        onConfirm={onClose}
      />
      <LeaveGuard isDirty={isDirty} />
    </Sheet>
  );
}

function AutomationForm({
  kind,
  organizationId,
  initial,
  pending,
  error,
  onDirtyChange,
  onCancel,
  onSubmit,
}: Pick<
  AutomationSheetProps,
  "kind" | "organizationId" | "pending" | "error" | "onSubmit"
> & {
  readonly initial: AutomationFormValues;
  readonly onDirtyChange: (isDirty: boolean) => void;
  readonly onCancel: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [first] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [isChecked, setIsChecked] = useState(false);
  const refs = useAutomationRefs(organizationId);
  const isRule = kind === "rule";
  const isNameMissing = isChecked && !draft.name.trim();
  // What the last step needs to say: an action is missing, or their order
  // matters. Once a save has failed, the error says the first.
  const needsAction = isRule && draft.actions.length === 0 && !isChecked;
  const actionsHint = needsAction
    ? t("automation.preview.noAction")
    : draft.actions.length > 1
      ? t("automation.actions.hint")
      : undefined;

  const change = (part: Partial<AutomationFormValues>) => {
    const next = { ...draft, ...part };
    setDraft(next);
    onDirtyChange(JSON.stringify(next) !== JSON.stringify(first));
  };

  return (
    <form
      ref={form}
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        if (canSave(draft)) {
          onSubmit({ ...draft, name: draft.name.trim() });
          return;
        }
        setIsChecked(true);
        // To the first thing that is missing, once it is marked.
        requestAnimationFrame(() =>
          form.current
            ?.querySelector<HTMLElement>("[aria-invalid=true]")
            ?.focus(),
        );
      }}
    >
      <SheetBody className="divide-border gap-0 divide-y py-0 *:py-5 *:first:pt-2 sm:px-6">
        <Step label={t("automation.nameLabel")} htmlFor={`${id}-name`}>
          <Input
            id={`${id}-name`}
            dir="auto"
            value={draft.name}
            maxLength={NAME_MAX}
            autoComplete="off"
            placeholder={t(
              isRule
                ? "automation.rules.placeholder"
                : "automation.macros.placeholder",
            )}
            aria-invalid={isNameMissing}
            aria-describedby={isNameMissing ? `${id}-name-error` : undefined}
            onChange={(event) => change({ name: event.target.value })}
          />
          {isNameMissing ? (
            <FieldError id={`${id}-name-error`}>
              {t("automation.nameRequired")}
            </FieldError>
          ) : null}
        </Step>
        {isRule ? (
          <>
            <Step label={t("automation.steps.when")} htmlFor={`${id}-event`}>
              <ChoiceSelect
                id={`${id}-event`}
                value={draft.event}
                items={RULE_EVENTS.map((value) => ({
                  value,
                  label: t(`automation.events.${value}`),
                }))}
                onChange={(event) => change({ event })}
              />
            </Step>
            <Step
              label={t("automation.steps.if")}
              hint={t("automation.conditions.hint")}
            >
              <ConditionsEditor
                conditions={draft.conditions}
                labels={refs.labels}
                isChecked={isChecked}
                onChange={(conditions) => change({ conditions })}
              />
            </Step>
          </>
        ) : null}
        <Step label={t("automation.steps.then")} hint={actionsHint}>
          <ActionsEditor
            actions={draft.actions}
            refs={refs}
            isChecked={isChecked}
            onChange={(actions) => change({ actions })}
          />
        </Step>
        {isRule && draft.actions.length > 0 ? <Preview draft={draft} /> : null}
      </SheetBody>
      <SheetFooter className="gap-3 border-t sm:px-6">
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-2 max-sm:flex-wrap max-sm:*:data-[slot=button]:flex-1">
          {isRule ? (
            <label
              htmlFor={`${id}-enabled`}
              className="me-auto flex min-h-9 cursor-pointer items-center gap-2 max-sm:min-h-11 max-sm:w-full"
            >
              <Switch
                id={`${id}-enabled`}
                checked={draft.enabled}
                onCheckedChange={(enabled) => change({ enabled })}
              />
              {t("automation.rules.enabled")}
            </label>
          ) : null}
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onCancel}
          >
            {t("automation.cancel")}
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? <Spinner /> : null}
            {t("automation.save")}
          </Button>
        </div>
      </SheetFooter>
    </form>
  );
}

/** One line of the sentence: what it is about, then what goes there. */
function Step({
  label,
  hint,
  htmlFor,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  /** For a single field. Without it the label names the whole group. */
  readonly htmlFor?: string;
  readonly children: React.ReactNode;
}) {
  const id = useId();
  return (
    <div
      role={htmlFor ? undefined : "group"}
      aria-labelledby={htmlFor ? undefined : `${id}-label`}
      aria-describedby={hint ? `${id}-hint` : undefined}
      className="grid gap-x-6 gap-y-2 sm:grid-cols-[8.5rem_minmax(0,1fr)]"
    >
      {htmlFor ? (
        <label htmlFor={htmlFor} className="font-medium sm:pt-2">
          {label}
        </label>
      ) : (
        <h3 id={`${id}-label`} className="font-medium sm:pt-2">
          {label}
        </h3>
      )}
      <div className="flex min-w-0 flex-col items-start gap-2">
        {hint ? (
          <p
            id={`${id}-hint`}
            className="text-muted-foreground text-pretty sm:pt-2"
          >
            {hint}
          </p>
        ) : null}
        {children}
      </div>
    </div>
  );
}

/** The rule in one sentence. */
function Preview({ draft }: { draft: AutomationFormValues }) {
  const { t } = useTranslation("dashboard");
  const sentence = useRuleSentence();
  return (
    <section
      aria-live="polite"
      className="text-muted-foreground text-pretty wrap-anywhere"
    >
      <p className="text-foreground font-medium">{sentence(draft)}</p>
      {draft.enabled ? null : <p>{t("automation.preview.disabled")}</p>}
    </section>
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

/** The workspace's labels, teams, staff and saved replies to pick from. */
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
  error,
  onChange,
}: {
  id?: string;
  value: T | null;
  items: Choice<T>[];
  placeholder?: string;
  ariaLabel?: string;
  error?: string | null;
  onChange: (value: T) => void;
}) {
  const errorId = useId();
  return (
    <>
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
          className="w-full min-w-0"
          aria-label={ariaLabel}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? errorId : undefined}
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
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </>
  );
}

/** Adds an item of a chosen type; types already used can be excluded. */
function AddMenu<T extends string>({
  label,
  types,
  labelOf,
  isInvalid,
  onAdd,
}: {
  label: string;
  types: readonly T[];
  labelOf: (type: T) => string;
  isInvalid?: boolean;
  onAdd: (type: T) => void;
}) {
  if (types.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            aria-invalid={isInvalid || undefined}
          />
        }
      >
        <Icons.Plus aria-hidden />
        {label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-48">
        {types.map((type) => (
          <DropdownMenuItem key={type} onClick={() => onAdd(type)}>
            {labelOf(type)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RemoveButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      className="text-muted-foreground -me-2 max-md:size-11"
      aria-label={label}
      onClick={onClick}
    >
      <Icons.X aria-hidden />
    </Button>
  );
}

function ConditionsEditor({
  conditions,
  labels,
  isChecked,
  onChange,
}: {
  conditions: AutomationCondition[];
  labels: Choice[];
  isChecked: boolean;
  onChange: (conditions: AutomationCondition[]) => void;
}) {
  const { t } = useTranslation("dashboard");
  const used = new Set(conditions.map((c) => c.type));

  return (
    <>
      {conditions.length > 0 ? (
        <ul className="divide-border w-full divide-y">
          {conditions.map((condition, index) => (
            <li key={condition.type} className="flex flex-col gap-1 py-2">
              <div className="flex min-h-8 items-center justify-between gap-2">
                <span>{t(`automation.conditions.${condition.type}`)}</span>
                <RemoveButton
                  label={t("automation.conditions.remove", {
                    name: t(`automation.conditions.${condition.type}`),
                  })}
                  onClick={() =>
                    onChange(conditions.filter((_, i) => i !== index))
                  }
                />
              </div>
              <ConditionValue
                condition={condition}
                labels={labels}
                isMissing={isChecked && !isConditionComplete(condition)}
                onChange={(next) =>
                  onChange(conditions.map((c, i) => (i === index ? next : c)))
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
      <AddMenu
        label={t("automation.conditions.add")}
        types={CONDITION_TYPES.filter((type) => !used.has(type))}
        labelOf={(type) => t(`automation.conditions.${type}`)}
        onAdd={(type) => onChange([...conditions, blankCondition(type)])}
      />
    </>
  );
}

function ConditionValue({
  condition,
  labels,
  isMissing,
  onChange,
}: {
  condition: AutomationCondition;
  labels: Choice[];
  isMissing: boolean;
  onChange: (next: AutomationCondition) => void;
}) {
  const { t } = useTranslation("dashboard");
  const textId = useId();
  const [text, setText] = useState(
    condition.type === "text_contains" ? condition.values.join(", ") : "",
  );
  const missing = isMissing ? t("automation.conditions.incomplete") : null;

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
          error={missing}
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
          error={missing}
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
        <p className={isMissing ? "text-destructive" : "text-muted-foreground"}>
          {t("automation.conditions.noLabels")}
        </p>
      ) : (
        <CheckboxGroup
          legend={t("automation.conditions.label")}
          items={labels}
          selected={condition.labelIds}
          error={missing}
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
        <div className="flex flex-col gap-1.5">
          <Input
            dir="auto"
            value={text}
            aria-label={t("automation.conditions.text_contains")}
            aria-invalid={isMissing}
            aria-describedby={`${textId}-hint`}
            onChange={(event) => {
              setText(event.target.value);
              onChange({
                ...condition,
                values: parseTextValues(event.target.value),
              });
            }}
          />
          <div id={`${textId}-hint`} className="flex flex-col gap-1">
            {isMissing ? (
              <FieldError>
                {t("automation.conditions.textIncomplete")}
              </FieldError>
            ) : null}
            <p className="text-muted-foreground text-xs text-pretty">
              {t("automation.conditions.textHint")}
            </p>
          </div>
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
  error,
  onToggle,
}: {
  legend: string;
  items: Choice<T>[];
  selected: readonly T[];
  error: string | null;
  onToggle: (value: T) => void;
}) {
  const id = useId();
  return (
    <fieldset
      className="flex min-w-0 flex-wrap gap-x-5"
      aria-describedby={error ? `${id}-error` : undefined}
    >
      <legend className="sr-only">{legend}</legend>
      {items.map((item) => (
        <label
          key={item.value}
          htmlFor={`${id}-${item.value}`}
          className="flex min-h-9 cursor-pointer items-center gap-2 max-md:min-h-11"
        >
          <Checkbox
            id={`${id}-${item.value}`}
            checked={selected.includes(item.value)}
            aria-invalid={!!error || undefined}
            onCheckedChange={() => onToggle(item.value)}
          />
          <bdi>{item.label}</bdi>
        </label>
      ))}
      {error ? (
        <FieldError id={`${id}-error`} className="w-full">
          {error}
        </FieldError>
      ) : null}
    </fieldset>
  );
}

function ActionsEditor({
  actions,
  refs,
  isChecked,
  onChange,
}: {
  actions: AutomationAction[];
  refs: AutomationRefs;
  isChecked: boolean;
  onChange: (actions: AutomationAction[]) => void;
}) {
  const { t } = useTranslation("dashboard");
  const isEmpty = isChecked && actions.length === 0;

  return (
    <>
      {actions.length > 0 ? (
        <ol className="divide-border w-full divide-y">
          {actions.map((action, index) => (
            <li
              // Actions may repeat and reorder only by removal; the index is
              // their identity here.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 py-2 sm:grid-cols-[1.25rem_8.5rem_minmax(0,1fr)_auto]"
            >
              <span className="text-muted-foreground flex min-h-9 items-center tabular-nums max-md:min-h-11">
                {index + 1}
              </span>
              <span className="flex min-h-9 items-center max-md:min-h-11">
                {t(`automation.actions.${action.type}`)}
              </span>
              <div className="flex min-h-9 min-w-0 flex-col justify-center gap-1.5 empty:hidden max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2 max-sm:pb-1">
                <ActionValue
                  action={action}
                  refs={refs}
                  isMissing={isChecked && !isActionComplete(action)}
                  onChange={(next) =>
                    onChange(actions.map((a, i) => (i === index ? next : a)))
                  }
                />
              </div>
              <div className="flex min-h-9 items-center max-sm:col-start-3 max-sm:row-start-1 sm:col-start-4">
                <RemoveButton
                  label={t("automation.actions.remove", {
                    name: t(`automation.actions.${action.type}`),
                    position: index + 1,
                  })}
                  onClick={() =>
                    onChange(actions.filter((_, i) => i !== index))
                  }
                />
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {actions.some((a) => a.type === "send_canned_reply") ? (
        <p className="text-muted-foreground text-xs text-pretty">
          {t("automation.actions.replyHint")}
        </p>
      ) : null}
      {actions.length < MAX_ACTIONS ? (
        <AddMenu
          label={t("automation.actions.add")}
          types={ACTION_TYPES}
          isInvalid={isEmpty}
          labelOf={(type) => t(`automation.actions.${type}`)}
          onAdd={(type) => onChange([...actions, blankAction(type)])}
        />
      ) : null}
      {isEmpty ? (
        <FieldError>{t("automation.actions.required")}</FieldError>
      ) : null}
    </>
  );
}

function ActionValue({
  action,
  refs,
  isMissing,
  onChange,
}: {
  action: AutomationAction;
  refs: AutomationRefs;
  isMissing: boolean;
  onChange: (next: AutomationAction) => void;
}) {
  const { t } = useTranslation("dashboard");
  const pick = (items: Choice[], value: string, set: (v: string) => void) =>
    items.length === 0 ? (
      <p className={isMissing ? "text-destructive" : "text-muted-foreground"}>
        {t("automation.actions.nothingToPick")}
      </p>
    ) : (
      <ChoiceSelect
        ariaLabel={t(`automation.actions.${action.type}`)}
        placeholder={t("automation.actions.choose")}
        value={value}
        items={items}
        error={isMissing ? t("automation.actions.incomplete") : null}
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
