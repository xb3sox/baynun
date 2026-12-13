"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import {
  ACTION_METHODS,
  buildActionPayload,
  emptyActionDraft,
  isWriteAction,
  PARAM_TYPES,
  validateActionDraft,
} from "../lib/action-draft";
import { actionsKey, createAction } from "../lib/actions-api";

import type {
  ActionDraft,
  ActionParamDraft,
  DraftErrors,
} from "../lib/action-draft";
import type { VaultSecret } from "../lib/actions-api";

const NO_SECRET = "__none__";

/** Define an HTTP endpoint the agent can call: URL, inputs, auth, risk. */
export function ActionFormDialog({
  orgId,
  agentId,
  secrets,
  open,
  onOpenChange,
}: {
  orgId: string;
  agentId: string;
  secrets: VaultSecret[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const [draft, setDraft] = useState<ActionDraft>(emptyActionDraft);
  const [errors, setErrors] = useState<DraftErrors>({});

  const create = useMutation({
    mutationFn: () =>
      createAction(
        orgId,
        agentId,
        buildActionPayload(draft, Date.now().toString(36)),
      ),
    onSuccess: async () => {
      toast.add({ title: t("agents.actions.form.created"), type: "success" });
      setDraft(emptyActionDraft());
      setErrors({});
      onOpenChange(false);
      await queryClient.invalidateQueries({
        queryKey: actionsKey(orgId, agentId),
      });
    },
  });

  const update = (patch: Partial<ActionDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const updateParam = (index: number, patch: Partial<ActionParamDraft>) =>
    update({
      params: draft.params.map((param, i) =>
        i === index ? { ...param, ...patch } : param,
      ),
    });

  const submit = () => {
    const next = validateActionDraft(draft);
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    create.mutate();
  };

  const methodItems = ACTION_METHODS.map((method) => ({
    value: method,
    label: method,
  }));
  const typeItems = PARAM_TYPES.map((type) => ({
    value: type,
    label: t(`agents.actions.form.types.${type}`),
  }));
  const secretItems = [
    { value: NO_SECRET, label: t("agents.actions.form.noSecret") },
    ...secrets.map((secret) => ({ value: secret.name, label: secret.name })),
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("agents.actions.form.title")}</DialogTitle>
          <DialogDescription>
            {t("agents.actions.form.description")}
          </DialogDescription>
        </DialogHeader>
        <form
          id="action-form"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!create.isPending) submit();
          }}
        >
          <Field data-invalid={!!errors.displayName}>
            <FieldLabel htmlFor="action-name">
              {t("agents.actions.form.nameLabel")}
            </FieldLabel>
            <Input
              id="action-name"
              dir="auto"
              maxLength={100}
              value={draft.displayName}
              placeholder={t("agents.actions.form.namePlaceholder")}
              aria-invalid={!!errors.displayName}
              onChange={(event) => update({ displayName: event.target.value })}
            />
            {errors.displayName && (
              <FieldError>
                {t("agents.actions.form.errors.required")}
              </FieldError>
            )}
          </Field>

          <Field data-invalid={!!errors.description}>
            <FieldLabel htmlFor="action-description">
              {t("agents.actions.form.descriptionLabel")}
            </FieldLabel>
            <Textarea
              id="action-description"
              dir="auto"
              rows={2}
              maxLength={500}
              value={draft.description}
              placeholder={t("agents.actions.form.descriptionPlaceholder")}
              aria-invalid={!!errors.description}
              onChange={(event) => update({ description: event.target.value })}
            />
            <FieldDescription>
              {t("agents.actions.form.descriptionHint")}
            </FieldDescription>
            {errors.description && (
              <FieldError>
                {t("agents.actions.form.errors.required")}
              </FieldError>
            )}
          </Field>

          <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
            <Field>
              <FieldLabel htmlFor="action-method">
                {t("agents.actions.form.methodLabel")}
              </FieldLabel>
              <Select
                items={methodItems}
                value={draft.method}
                onValueChange={(next) => {
                  const method = ACTION_METHODS.find((item) => item === next);
                  if (method) update({ method });
                }}
              >
                <SelectTrigger id="action-method" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="start">
                  {methodItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field data-invalid={!!errors.url}>
              <FieldLabel htmlFor="action-url">
                {t("agents.actions.form.urlLabel")}
              </FieldLabel>
              <Input
                id="action-url"
                dir="ltr"
                inputMode="url"
                value={draft.url}
                placeholder="https://api.example.com/orders/{{orderId}}"
                aria-invalid={!!errors.url}
                onChange={(event) => update({ url: event.target.value })}
              />
              <FieldDescription>
                {t("agents.actions.form.urlHint", { token: "{{param}}" })}
              </FieldDescription>
              {errors.url && (
                <FieldError>
                  {t(`agents.actions.form.errors.${errors.url}`)}
                </FieldError>
              )}
            </Field>
          </div>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">
              {t("agents.actions.form.paramsLabel")}
            </legend>
            <p className="text-muted-foreground text-sm">
              {t("agents.actions.form.paramsHint")}
            </p>
            {draft.params.map((param, index) => (
              <div
                // oxlint-disable-next-line no-array-index-key -- rows have no identity besides their position
                key={index}
                className="grid gap-2 sm:grid-cols-[1fr_8rem_1.5fr_auto]"
              >
                <Input
                  dir="ltr"
                  aria-label={t("agents.actions.form.paramKey")}
                  placeholder={t("agents.actions.form.paramKey")}
                  value={param.key}
                  onChange={(event) =>
                    updateParam(index, { key: event.target.value })
                  }
                />
                <Select
                  items={typeItems}
                  value={param.type}
                  onValueChange={(next) => {
                    const type = PARAM_TYPES.find((item) => item === next);
                    if (type) updateParam(index, { type });
                  }}
                >
                  <SelectTrigger
                    className="w-full"
                    aria-label={t("agents.actions.form.paramType")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="start">
                    {typeItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  dir="auto"
                  maxLength={300}
                  aria-label={t("agents.actions.form.paramDescription")}
                  placeholder={t("agents.actions.form.paramDescription")}
                  value={param.description}
                  onChange={(event) =>
                    updateParam(index, { description: event.target.value })
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("agents.actions.form.removeParam")}
                  onClick={() =>
                    update({
                      params: draft.params.filter((_, i) => i !== index),
                    })
                  }
                >
                  <Icons.Trash />
                </Button>
              </div>
            ))}
            {errors.params && (
              <p className="text-destructive text-sm" role="alert">
                {t(`agents.actions.form.errors.${errors.params}`)}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              className="w-fit"
              disabled={draft.params.length >= 20}
              onClick={() =>
                update({
                  params: [
                    ...draft.params,
                    { key: "", type: "string", description: "" },
                  ],
                })
              }
            >
              <Icons.Plus />
              {t("agents.actions.form.addParam")}
            </Button>
          </fieldset>

          <Field>
            <FieldLabel htmlFor="action-secret">
              {t("agents.actions.form.secretLabel")}
            </FieldLabel>
            <Select
              items={secretItems}
              value={draft.secretName || NO_SECRET}
              onValueChange={(next) =>
                update({ secretName: !next || next === NO_SECRET ? "" : next })
              }
            >
              <SelectTrigger id="action-secret" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {secretItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldDescription>
              {t("agents.actions.form.secretHint")}
            </FieldDescription>
          </Field>

          <Field orientation="horizontal">
            <Checkbox
              id="action-write"
              checked={isWriteAction(draft)}
              disabled={draft.method !== "GET"}
              onCheckedChange={(checked) => update({ isWrite: checked })}
            />
            <FieldLabel htmlFor="action-write" className="font-normal">
              {t("agents.actions.form.writeLabel")}
            </FieldLabel>
          </Field>
          {isWriteAction(draft) && (
            <Alert>
              <Icons.Lock />
              <AlertDescription>
                {t("agents.actions.form.writeHint")}
              </AlertDescription>
            </Alert>
          )}

          {create.isError && (
            <Alert variant="destructive">
              <Icons.TriangleAlert />
              <AlertDescription>{errorText(create.error)}</AlertDescription>
            </Alert>
          )}
        </form>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={create.isPending}
            onClick={() => onOpenChange(false)}
          >
            {t("agents.actions.cancel")}
          </Button>
          <Button type="submit" form="action-form" disabled={create.isPending}>
            {create.isPending && <Spinner aria-hidden />}
            {t("agents.actions.form.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
