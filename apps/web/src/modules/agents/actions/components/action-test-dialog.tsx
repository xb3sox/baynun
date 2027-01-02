"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { isolate } from "~/modules/common/records/format";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import { isTestInputLocked, parseTestArgs } from "../lib/action-draft";
import { draftFromAction } from "../lib/action-edit";
import {
  decideInvocation,
  invocationsKey,
  invokeAction,
} from "../lib/actions-api";

import type { ActionParamDraft } from "../lib/action-draft";
import type { ActionInvocation, AgentAction } from "../lib/actions-api";

const FORM_ID = "action-test-form";

/**
 * Runs an action once with typed inputs. A write action stops at
 * `pending_approval` and only calls the endpoint after an explicit confirm.
 */
export function ActionTestDialog({
  orgId,
  agentId,
  action,
  open,
  onClose,
}: {
  orgId: string;
  agentId: string;
  action: AgentAction;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const [values, setValues] = useState<Record<string, string>>({});
  const [invalidKey, setInvalidKey] = useState<string | null>(null);
  const [invocation, setInvocation] = useState<ActionInvocation | null>(null);
  const { params } = draftFromAction(action);
  const isWrite = action.riskLevel === "mutation";

  const refreshCalls = () =>
    queryClient.invalidateQueries({ queryKey: invocationsKey(orgId, agentId) });

  const run = useMutation({
    mutationFn: (args: Record<string, unknown>) =>
      invokeAction(orgId, agentId, action.id, args),
    onSuccess: (data) => setInvocation(data.invocation),
    // Shown translated in the dialog; skips the default raw-message toast.
    onError: () => undefined,
    // A failed call is still logged server-side, so refresh either way.
    onSettled: refreshCalls,
  });

  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      decideInvocation(orgId, agentId, invocation?.id ?? "", decision),
    onSuccess: (data) => {
      // Cancelled by the person who started it: there is no result to read.
      if (data.invocation.status === "rejected") onClose();
      else setInvocation(data.invocation);
    },
    // The server records the decision (e.g. a failed run) before it throws,
    // so the local pending invocation is stale: drop it to clear the prompt.
    onError: () => setInvocation(null),
    onSettled: refreshCalls,
  });

  const submit = () => {
    const parsed = parseTestArgs(params, values);
    if (!parsed.ok) {
      setInvalidKey(parsed.key);
      document.getElementById(`action-arg-${parsed.key}`)?.focus();
      return;
    }
    setInvalidKey(null);
    setInvocation(null);
    decide.reset();
    run.mutate(parsed.args);
  };

  const isPending = invocation?.status === "pending_approval";
  const busy = run.isPending || decide.isPending;
  const error = run.error ?? decide.error;
  const isLocked = isTestInputLocked({ busy, status: invocation?.status });

  const close = (next: boolean) => {
    if (!next && !busy) onClose();
  };

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: close }}
      drawer={{ onOpenChange: close }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {t("agents.actions.test.title", {
              name: isolate(action.displayName),
            })}
          </ModalTitle>
          {isPending ? null : (
            <ModalDescription>
              {t(
                isWrite
                  ? "agents.actions.test.writeDescription"
                  : "agents.actions.test.description",
              )}
            </ModalDescription>
          )}
        </ModalHeader>
        <ModalBody className="flex flex-col gap-4 text-sm">
          <div>
            <p className="font-medium">
              {t("agents.actions.test.destination")}
            </p>
            <bdi
              dir="ltr"
              className="text-muted-foreground inline-block wrap-anywhere"
            >
              {action.config.method} {action.config.urlTemplate}
            </bdi>
          </div>
          <form
            id={FORM_ID}
            method="post"
            noValidate
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!isLocked) submit();
            }}
          >
            {params.length === 0 ? (
              <p className="text-muted-foreground">
                {t("agents.actions.test.noParams")}
              </p>
            ) : null}
            {params.map((param) => (
              <Field key={param.key} data-invalid={invalidKey === param.key}>
                <FieldLabel htmlFor={`action-arg-${param.key}`}>
                  <bdi>{param.description || param.key}</bdi>
                </FieldLabel>
                <ArgumentInput
                  param={param}
                  value={values[param.key] ?? ""}
                  isInvalid={invalidKey === param.key}
                  isDisabled={isLocked}
                  onChange={(value) =>
                    setValues({ ...values, [param.key]: value })
                  }
                />
                {invalidKey === param.key ? (
                  <FieldError>
                    {t(`agents.actions.test.invalid.${param.type}`)}
                  </FieldError>
                ) : null}
              </Field>
            ))}
          </form>

          {isPending ? (
            <Alert className="bg-muted border-0">
              <Icons.TriangleAlert className="text-warning!" />
              <AlertDescription className="text-foreground!">
                {t("agents.actions.test.confirmDescription")}
              </AlertDescription>
            </Alert>
          ) : null}

          {invocation && !isPending ? (
            <div role="status" className="flex flex-col gap-2">
              <p className="flex flex-wrap items-center gap-x-3">
                <StatusDot
                  tone={invocation.status === "executed" ? "success" : "danger"}
                  className="font-medium"
                >
                  {t(`agents.actions.status.${invocation.status}`)}
                </StatusDot>
                {invocation.durationMs !== null ? (
                  <span className="text-muted-foreground tabular-nums">
                    {t("agents.actions.test.duration", {
                      ms: invocation.durationMs,
                    })}
                  </span>
                ) : null}
              </p>
              {invocation.outputResult || invocation.errorMessage ? (
                <pre
                  dir="ltr"
                  // Long answers scroll in place, also from the keyboard.
                  // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
                  tabIndex={0}
                  className="bg-muted max-h-64 overflow-auto rounded-md p-3 text-xs break-words whitespace-pre-wrap"
                >
                  {invocation.errorMessage ??
                    JSON.stringify(invocation.outputResult, null, 2)}
                </pre>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-destructive">
              {errorText(error)}
            </p>
          ) : null}
        </ModalBody>

        <ModalFooter>
          {isPending ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => decide.mutate("reject")}
              >
                {t("common:cancel")}
              </Button>
              <Button
                type="button"
                disabled={busy}
                focusableWhenDisabled
                onClick={() => decide.mutate("approve")}
              >
                {decide.isPending ? <Spinner aria-hidden /> : null}
                {t("agents.actions.test.confirmRun")}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onClose}
              >
                {t("common:close")}
              </Button>
              <Button
                type="submit"
                form={FORM_ID}
                disabled={busy}
                focusableWhenDisabled
              >
                {run.isPending ? <Spinner aria-hidden /> : null}
                {t("agents.actions.test.run")}
              </Button>
            </>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** One value to send: a choice where there are only a few. */
function ArgumentInput({
  param,
  value,
  isInvalid,
  isDisabled,
  onChange,
}: {
  param: ActionParamDraft;
  value: string;
  isInvalid: boolean;
  isDisabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const id = `action-arg-${param.key}`;
  const choices =
    param.type === "boolean"
      ? [
          { value: "true", label: t("agents.actions.test.yes") },
          { value: "false", label: t("agents.actions.test.no") },
        ]
      : param.type === "enum"
        ? (param.saved?.param.enumValues ?? []).map((item) => ({
            value: item,
            label: item,
          }))
        : null;

  if (!choices) {
    return (
      <Input
        id={id}
        dir="auto"
        value={value}
        inputMode={param.type === "number" ? "decimal" : undefined}
        aria-invalid={isInvalid}
        // Read-only, not disabled: what is about to be sent stays readable.
        readOnly={isDisabled}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  return (
    <Select
      items={choices}
      value={value || null}
      disabled={isDisabled}
      onValueChange={(next) => onChange(next ?? "")}
    >
      <SelectTrigger id={id} className="w-full" aria-invalid={isInvalid}>
        <SelectValue placeholder={t("agents.actions.test.choose")} />
      </SelectTrigger>
      <SelectContent align="start">
        {choices.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
