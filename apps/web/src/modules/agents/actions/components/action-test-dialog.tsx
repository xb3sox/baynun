"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import {
  isTestInputLocked,
  parseTestArgs,
  PARAM_TYPES,
} from "../lib/action-draft";
import {
  decideInvocation,
  invocationsKey,
  invokeAction,
} from "../lib/actions-api";

import type { ActionParamDraft } from "../lib/action-draft";
import type { ActionInvocation, AgentAction } from "../lib/actions-api";

/**
 * Runs an action once with typed inputs. A write action stops at
 * `pending_approval` and only calls the endpoint after an explicit confirm.
 */
export function ActionTestDialog({
  orgId,
  agentId,
  action,
  onClose,
}: {
  orgId: string;
  agentId: string;
  action: AgentAction | null;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const [values, setValues] = useState<Record<string, string>>({});
  const [invalidKey, setInvalidKey] = useState<string | null>(null);
  const [invocation, setInvocation] = useState<ActionInvocation | null>(null);
  const params = action ? paramsOf(action) : [];
  const isWrite = action?.riskLevel === "mutation";

  const refreshCalls = () =>
    queryClient.invalidateQueries({ queryKey: invocationsKey(orgId, agentId) });

  const run = useMutation({
    mutationFn: (args: Record<string, unknown>) =>
      invokeAction(orgId, agentId, action?.id ?? "", args),
    onSuccess: (data) => setInvocation(data.invocation),
    // Shown translated in the dialog; skips the default raw-message toast.
    onError: () => undefined,
    // A failed call is still logged server-side, so refresh either way.
    onSettled: refreshCalls,
  });

  const decide = useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      decideInvocation(orgId, agentId, invocation?.id ?? "", decision),
    onSuccess: (data) => setInvocation(data.invocation),
    // The server records the decision (e.g. a failed run) before it throws,
    // so the local pending invocation is stale: drop it to clear the prompt.
    onError: () => setInvocation(null),
    onSettled: refreshCalls,
  });

  const close = () => {
    setValues({});
    setInvalidKey(null);
    setInvocation(null);
    run.reset();
    decide.reset();
    onClose();
  };

  const submit = () => {
    const parsed = parseTestArgs(params, values);
    if (!parsed.ok) {
      setInvalidKey(parsed.key);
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

  return (
    <Dialog open={action !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t("agents.actions.test.title", {
              name: action?.displayName ?? "",
            })}
          </DialogTitle>
          <DialogDescription>
            {isWrite
              ? t("agents.actions.test.writeDescription")
              : t("agents.actions.test.description")}
          </DialogDescription>
        </DialogHeader>

        {action && (
          <div className="bg-muted flex min-w-0 flex-col gap-1 rounded-lg p-3 text-sm">
            <strong>{t("agents.actions.test.destination")}</strong>
            <bdi dir="ltr" className="font-mono wrap-anywhere">
              {action.config.method} {action.config.urlTemplate}
            </bdi>
          </div>
        )}
        <form
          id="action-test-form"
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!isLocked) submit();
          }}
        >
          {params.length === 0 && (
            <p className="text-muted-foreground text-sm">
              {t("agents.actions.test.noParams")}
            </p>
          )}
          {params.map((param) => (
            <Field key={param.key} data-invalid={invalidKey === param.key}>
              <FieldLabel htmlFor={`action-arg-${param.key}`}>
                <bdi dir="ltr">{param.key}</bdi>
                <span className="text-muted-foreground font-normal">
                  {t(`agents.actions.form.types.${param.type}`)}
                </span>
              </FieldLabel>
              <Input
                id={`action-arg-${param.key}`}
                dir="auto"
                value={values[param.key] ?? ""}
                placeholder={
                  param.type === "boolean"
                    ? "true / false"
                    : param.description || undefined
                }
                inputMode={param.type === "number" ? "decimal" : undefined}
                aria-invalid={invalidKey === param.key}
                disabled={isLocked}
                onChange={(event) =>
                  setValues({ ...values, [param.key]: event.target.value })
                }
              />
              {invalidKey === param.key && (
                <FieldError>
                  {t(`agents.actions.test.invalid.${param.type}`)}
                </FieldError>
              )}
            </Field>
          ))}
        </form>

        {isPending && (
          <Alert>
            <Icons.Lock />
            <AlertTitle>{t("agents.actions.test.confirmTitle")}</AlertTitle>
            <AlertDescription>
              {t("agents.actions.test.confirmDescription")}
              {params.length > 0 && (
                <ul className="list-disc ps-4">
                  {params
                    .filter((param) => values[param.key]?.trim())
                    .map((param) => (
                      <li key={param.key}>
                        <bdi dir="ltr">{param.key}</bdi>
                      </li>
                    ))}
                </ul>
              )}
            </AlertDescription>
          </Alert>
        )}

        {invocation && !isPending && (
          <div role="status" className="flex flex-col gap-2">
            <p className="text-sm font-medium">
              {t(`agents.actions.status.${invocation.status}`)}
              {invocation.durationMs !== null && (
                <span className="text-muted-foreground font-normal">
                  {" · "}
                  {t("agents.actions.test.duration", {
                    ms: invocation.durationMs,
                  })}
                </span>
              )}
            </p>
            {(invocation.outputResult || invocation.errorMessage) && (
              <pre
                dir="ltr"
                className="bg-muted max-h-64 overflow-auto rounded-md p-3 text-xs break-words whitespace-pre-wrap"
              >
                {invocation.errorMessage ??
                  JSON.stringify(invocation.outputResult, null, 2)}
              </pre>
            )}
          </div>
        )}

        {error && (
          <Alert variant="destructive">
            <Icons.TriangleAlert />
            <AlertDescription>{errorText(error)}</AlertDescription>
          </Alert>
        )}

        <DialogFooter>
          {isPending ? (
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => decide.mutate("reject")}
              >
                {t("agents.actions.calls.reject")}
              </Button>
              <Button disabled={busy} onClick={() => decide.mutate("approve")}>
                {decide.isPending && <Spinner aria-hidden />}
                {t("agents.actions.test.confirmRun")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={busy} onClick={close}>
                {t("agents.actions.close")}
              </Button>
              <Button type="submit" form="action-test-form" disabled={busy}>
                {run.isPending && <Spinner aria-hidden />}
                {t("agents.actions.test.run")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The saved input schema as form rows; unknown types are typed as text. */
function paramsOf(action: AgentAction): ActionParamDraft[] {
  return Object.entries(action.inputSchema.properties).map(([key, prop]) => ({
    key,
    type: PARAM_TYPES.find((type) => type === prop.type) ?? "string",
    description: prop.description ?? "",
  }));
}
