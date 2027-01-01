"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Checkbox } from "@workspace/ui-web/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { isolate } from "~/modules/common/records/format";

import { EditSheet } from "../../behaviour/edit-sheet";
import { useApiErrorText } from "../../hooks/use-api-error-text";
import {
  ACTION_METHODS,
  buildActionPayload,
  emptyActionDraft,
  isWriteAction,
  staticHost,
  validateActionDraft,
} from "../lib/action-draft";
import { buildActionPatch, draftFromAction } from "../lib/action-edit";
import { actionsKey, createAction, updateAction } from "../lib/actions-api";
import { ActionKeyField } from "./action-key-field";
import { ActionParams } from "./action-params";

import type { ActionDraft, DraftErrors } from "../lib/action-draft";
import type { AgentAction, VaultSecret } from "../lib/actions-api";

const ID = "action";

interface ActionSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly orgId: string;
  readonly agentId: string;
  /** The action to change; null makes a new one. */
  readonly action: AgentAction | null;
  readonly secrets: VaultSecret[] | undefined;
  /** Why the list of keys did not load. */
  readonly keysError: Error | null;
  readonly onRetryKeys: () => void;
  readonly returnTo: string;
}

/** One system the agent can call: what for, where, and with which details. */
export function ActionSheet({
  open,
  onClose,
  orgId,
  agentId,
  action,
  secrets,
  keysError,
  onRetryKeys,
  returnTo,
}: ActionSheetProps) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const [initial] = useState(() =>
    action ? draftFromAction(action) : emptyActionDraft(),
  );
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<DraftErrors>({});
  const isWrite = isWriteAction(draft);

  const save = useMutation({
    mutationFn: async () => {
      if (!action) {
        const name = Date.now().toString(36);
        await createAction(orgId, agentId, buildActionPayload(draft, name));
        return;
      }
      const patch = buildActionPatch(draft, action);
      if (Object.keys(patch).length > 0) {
        await updateAction(orgId, agentId, action.id, patch);
      }
    },
    onSuccess: async () => {
      toast.add({
        title: t(
          action ? "agents.actions.form.saved" : "agents.actions.form.created",
        ),
        type: "success",
      });
      onClose();
      await queryClient.invalidateQueries({
        queryKey: actionsKey(orgId, agentId),
      });
    },
    // Shown translated in the sheet; skips the default raw-message toast.
    onError: () => undefined,
  });

  const update = (patch: Partial<ActionDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors({});
  };
  const submit = () => {
    const next = validateActionDraft(draft);
    setErrors(next);
    const field = (["displayName", "description", "url"] as const).find(
      (key) => next[key],
    );
    if (field) document.getElementById(`${ID}-${field}`)?.focus();
    else if (next.params) document.getElementById(`${ID}-param-0`)?.focus();
    else save.mutate();
  };

  return (
    <EditSheet
      open={open}
      onClose={onClose}
      size="lg"
      title={t(
        action ? "agents.actions.form.editTitle" : "agents.actions.form.title",
      )}
      isDirty={JSON.stringify(draft) !== JSON.stringify(initial)}
      isPending={save.isPending}
      error={save.error ? errorText(save.error) : null}
      saveLabel={action ? undefined : t("agents.actions.form.submit")}
      returnTo={returnTo}
      onSubmit={submit}
    >
      <Part title={t("agents.actions.form.what")}>
        <Field data-invalid={!!errors.displayName}>
          <FieldLabel htmlFor={`${ID}-displayName`}>
            {t("agents.actions.form.nameLabel")}
          </FieldLabel>
          <Input
            id={`${ID}-displayName`}
            dir="auto"
            maxLength={100}
            value={draft.displayName}
            placeholder={t("agents.actions.form.namePlaceholder")}
            aria-invalid={!!errors.displayName}
            onChange={(event) => update({ displayName: event.target.value })}
          />
          {errors.displayName ? (
            <FieldError>{t("agents.actions.form.errors.required")}</FieldError>
          ) : null}
        </Field>
        <Field data-invalid={!!errors.description}>
          <FieldLabel htmlFor={`${ID}-description`}>
            {t("agents.actions.form.descriptionLabel")}
          </FieldLabel>
          <Textarea
            id={`${ID}-description`}
            // Empty: the example follows the page, so its full stop stays at the end.
            dir={draft.description ? "auto" : undefined}
            maxLength={500}
            value={draft.description}
            placeholder={t("agents.actions.form.descriptionPlaceholder")}
            aria-invalid={!!errors.description}
            aria-describedby={`${ID}-description-hint`}
            className="min-h-16 md:text-sm"
            onChange={(event) => update({ description: event.target.value })}
          />
          {errors.description ? (
            <FieldError id={`${ID}-description-hint`}>
              {t("agents.actions.form.errors.required")}
            </FieldError>
          ) : (
            <FieldDescription id={`${ID}-description-hint`}>
              {t("agents.actions.form.descriptionHint")}
            </FieldDescription>
          )}
        </Field>
      </Part>

      <Part title={t("agents.actions.form.where")}>
        <div className="grid gap-4 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-2">
          <Field>
            <FieldLabel htmlFor={`${ID}-method`}>
              {t("agents.actions.form.methodLabel")}
            </FieldLabel>
            <Select
              value={draft.method}
              onValueChange={(next) => {
                const method = ACTION_METHODS.find((item) => item === next);
                if (method) update({ method });
              }}
            >
              <SelectTrigger id={`${ID}-method`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {ACTION_METHODS.map((method) => (
                  <SelectItem key={method} value={method}>
                    {method}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field data-invalid={!!errors.url}>
            <FieldLabel htmlFor={`${ID}-url`}>
              {t("agents.actions.form.urlLabel")}
            </FieldLabel>
            <Input
              id={`${ID}-url`}
              dir="ltr"
              inputMode="url"
              autoCapitalize="off"
              spellCheck={false}
              value={draft.url}
              placeholder="https://api.example.com/orders/{{orderId}}"
              aria-invalid={!!errors.url}
              aria-describedby={`${ID}-url-hint`}
              onChange={(event) => update({ url: event.target.value })}
            />
            {errors.url ? (
              <FieldError id={`${ID}-url-hint`}>
                {t(`agents.actions.form.errors.${errors.url}`)}
              </FieldError>
            ) : (
              <FieldDescription id={`${ID}-url-hint`}>
                {t("agents.actions.form.urlHint", { token: "{{orderId}}" })}
              </FieldDescription>
            )}
          </Field>
        </div>
        <ActionKeyField
          orgId={orgId}
          secrets={secrets}
          error={keysError}
          onRetry={onRetryKeys}
          value={draft.secretName}
          onChange={(secretName) => update({ secretName })}
          host={staticHost(draft.url) ?? undefined}
        />
        {draft.method === "GET" ? (
          <Field orientation="horizontal" className="items-start">
            <Checkbox
              id={`${ID}-write`}
              className="mt-0.5"
              checked={isWrite}
              aria-describedby={isWrite ? `${ID}-write-hint` : undefined}
              onCheckedChange={(checked) => update({ isWrite: checked })}
            />
            <div className="flex min-w-0 flex-col gap-1">
              <FieldLabel htmlFor={`${ID}-write`} className="font-normal">
                {t("agents.actions.form.writeLabel")}
              </FieldLabel>
              {isWrite ? (
                <FieldDescription id={`${ID}-write-hint`}>
                  {t("agents.actions.form.writeHint")}
                </FieldDescription>
              ) : null}
            </div>
          </Field>
        ) : (
          // The method decides: nothing to choose, so no checkbox.
          <p className="text-muted-foreground text-sm">
            {t("agents.actions.form.writeLocked", {
              method: isolate(draft.method),
            })}
          </p>
        )}
      </Part>

      <Part
        title={t("agents.actions.form.paramsLabel")}
        description={t("agents.actions.form.paramsHint")}
      >
        <ActionParams
          params={draft.params}
          onChange={(params) => update({ params })}
          error={
            errors.params
              ? t(`agents.actions.form.errors.${errors.params}`)
              : null
          }
        />
      </Part>
    </EditSheet>
  );
}

/** One of the form's three questions. */
function Part({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-4 not-first:border-t not-first:pt-5"
    >
      <div className="text-sm">
        <h3 id={id} className="font-heading font-semibold">
          {title}
        </h3>
        {description ? (
          <p className="text-muted-foreground mt-0.5">{description}</p>
        ) : null}
      </div>
      {children}
    </div>
  );
}
