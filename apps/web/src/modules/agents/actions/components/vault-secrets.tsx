"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { authClient } from "~/lib/auth/client";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import {
  createSecret,
  secretsKey,
  updateSecretHosts,
} from "../lib/actions-api";
import {
  canEditSecretHosts,
  MAX_SECRET_HOSTS,
  normalizeSecretHost,
  parseSecretHosts,
} from "../lib/secret-hosts";

import type { VaultSecret } from "../lib/actions-api";

const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

/**
 * Workspace API keys, encrypted at rest by the API's secrets vault. Only names
 * and bound hosts come back; actions reference a key by name and it is
 * injected at call time, only into requests to its bound hosts (#410).
 * Adding keys and changing hosts is owner-only, like the API.
 */
export function VaultSecrets({
  orgId,
  secrets,
  isLoading,
  isForbidden,
  loadError,
  onRetry,
}: {
  orgId: string;
  secrets: VaultSecret[];
  isLoading: boolean;
  /** The member may not list keys (no `agent:tools`, or the API said 403). */
  isForbidden: boolean;
  /** Any other failure to list keys. */
  loadError: Error | null;
  /** Asks for the keys again after `loadError`. */
  onRetry: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const { activeMember } = useActiveOrganization();
  const canManage =
    !!activeMember &&
    authClient.organization.checkRolePermission({
      permissions: { agent: ["tools"], organization: ["update"] },
      role: activeMember.role ?? MemberRole.MEMBER,
    });

  return (
    <section
      aria-labelledby="vault-secrets-title"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id="vault-secrets-title" className="text-lg font-semibold">
          {t("agents.actions.secrets.title")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t("agents.actions.secrets.description")}
        </p>
      </div>

      {isLoading ? (
        <Skeleton className="h-10 w-full" />
      ) : isForbidden ? (
        <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
          <Icons.Lock aria-hidden className="size-3.5 shrink-0" />
          {t("agents.actions.secrets.forbidden")}
        </p>
      ) : loadError ? (
        <LoadErrorRow
          title={t("agents.actions.secrets.loadError")}
          fix={errorText(loadError)}
          retryLabel={t("agents.retry")}
          onRetry={onRetry}
        />
      ) : secrets.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {secrets.map((secret) => (
            <SecretRow
              key={secret.id}
              orgId={orgId}
              secret={secret}
              canManage={canManage}
            />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground text-sm">
          {t("agents.actions.secrets.empty")}
        </p>
      )}

      {isForbidden ? null : canManage ? (
        <NewSecretForm orgId={orgId} />
      ) : (
        activeMember && (
          <p className="text-muted-foreground text-sm">
            {t("agents.actions.secrets.ownerOnly")}
          </p>
        )
      )}
    </section>
  );
}

function SecretRow({
  orgId,
  secret,
  canManage,
}: {
  orgId: string;
  secret: VaultSecret;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const [draft, setDraft] = useState("");
  const [hasHostError, setHostError] = useState(false);
  const isEditable = canManage && canEditSecretHosts(secret.name);
  const inputId = `secret-host-${secret.id}`;

  const save = useMutation({
    mutationFn: (allowedHosts: string[]) =>
      updateSecretHosts(orgId, secret.id, allowedHosts),
    onSuccess: async () => {
      toast.add({
        title: t("agents.actions.secrets.hostsSaved"),
        type: "success",
      });
      setDraft("");
      await queryClient.invalidateQueries({ queryKey: secretsKey(orgId) });
    },
    // Shown translated below; skips the default raw-message toast.
    onError: () => undefined,
  });

  const addHost = () => {
    const host = normalizeSecretHost(draft);
    const isFull = secret.allowedHosts.length >= MAX_SECRET_HOSTS;
    setHostError(!host || isFull);
    if (!host || isFull) return;
    if (secret.allowedHosts.includes(host)) {
      setDraft("");
      return;
    }
    save.mutate([...secret.allowedHosts, host]);
  };

  return (
    <li className="bg-card flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span
          dir="ltr"
          className="flex items-center gap-1.5 font-mono text-xs font-medium"
        >
          <Icons.Key aria-hidden className="size-3.5" />
          {secret.name}
        </span>
        {!canEditSecretHosts(secret.name) && (
          <span className="text-muted-foreground text-xs">
            {t("agents.actions.secrets.managed")}
          </span>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground text-xs">
          {t("agents.actions.secrets.hostsLabel")}
        </span>
        {secret.allowedHosts.length > 0 ? (
          <ul
            aria-label={t("agents.actions.secrets.hostsOf", {
              name: secret.name,
            })}
            className="flex flex-wrap gap-1.5"
          >
            {secret.allowedHosts.map((host) => (
              <li
                key={host}
                dir="ltr"
                className="bg-muted flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-xs"
              >
                {host}
                {isEditable && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={save.isPending}
                    aria-label={t("agents.actions.secrets.removeHost", {
                      host,
                      name: secret.name,
                    })}
                    onClick={() =>
                      save.mutate(
                        secret.allowedHosts.filter((item) => item !== host),
                      )
                    }
                  >
                    <Icons.X />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Icons.TriangleAlert
              aria-hidden
              className="text-warning size-3.5 shrink-0"
            />
            {t("agents.actions.secrets.noHosts")}
          </p>
        )}
      </div>

      {isEditable && (
        <form
          method="post"
          noValidate
          className="flex flex-col gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending) addHost();
          }}
        >
          <div className="flex gap-2">
            <Input
              id={inputId}
              dir="ltr"
              autoComplete="off"
              value={draft}
              placeholder={t("agents.actions.secrets.hostsPlaceholder")}
              aria-label={t("agents.actions.secrets.addHostLabel", {
                name: secret.name,
              })}
              aria-invalid={hasHostError}
              aria-describedby={hasHostError ? `${inputId}-error` : undefined}
              className="h-8 max-w-xs"
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={save.isPending}
            >
              {save.isPending ? <Spinner aria-hidden /> : <Icons.Plus />}
              {t("agents.actions.secrets.addHost")}
            </Button>
          </div>
          {hasHostError && (
            <p
              id={`${inputId}-error`}
              className="text-destructive text-xs"
              role="alert"
            >
              {t("agents.actions.secrets.hostsError")}
            </p>
          )}
        </form>
      )}

      {save.isError && (
        <Alert variant="destructive">
          <Icons.TriangleAlert />
          <AlertDescription>{errorText(save.error)}</AlertDescription>
        </Alert>
      )}
    </li>
  );
}

function NewSecretForm({ orgId }: { orgId: string }) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [hosts, setHosts] = useState("");
  const [errors, setErrors] = useState<{
    name?: boolean;
    value?: boolean;
    hosts?: boolean;
  }>({});

  const add = useMutation({
    mutationFn: (allowedHosts: string[]) =>
      createSecret(orgId, name.trim(), value, allowedHosts),
    onSuccess: async () => {
      toast.add({ title: t("agents.actions.secrets.added"), type: "success" });
      setName("");
      setValue("");
      setHosts("");
      await queryClient.invalidateQueries({ queryKey: secretsKey(orgId) });
    },
    // Shown translated below; skips the default raw-message toast.
    onError: () => undefined,
  });

  const submit = () => {
    const parsed = parseSecretHosts(hosts);
    const next = {
      name: !SECRET_NAME.test(name.trim()),
      value: value.length < 8 || /[\r\n\0]/.test(value),
      hosts:
        parsed.invalid.length > 0 || parsed.hosts.length > MAX_SECRET_HOSTS,
    };
    setErrors(next);
    if (next.name || next.value || next.hosts) return;
    add.mutate(parsed.hosts);
  };

  return (
    <>
      <form
        method="post"
        noValidate
        className="grid gap-3 sm:grid-cols-2 sm:items-start"
        onSubmit={(event) => {
          event.preventDefault();
          if (!add.isPending) submit();
        }}
      >
        <Field data-invalid={!!errors.name}>
          <FieldLabel htmlFor="secret-name">
            {t("agents.actions.secrets.nameLabel")}
          </FieldLabel>
          <Input
            id="secret-name"
            dir="ltr"
            autoComplete="off"
            value={name}
            placeholder="CRM_API_KEY"
            aria-invalid={!!errors.name}
            onChange={(event) => setName(event.target.value.toUpperCase())}
          />
          {errors.name && (
            <FieldError>{t("agents.actions.secrets.nameError")}</FieldError>
          )}
        </Field>
        <Field data-invalid={!!errors.value}>
          <FieldLabel htmlFor="secret-value">
            {t("agents.actions.secrets.valueLabel")}
          </FieldLabel>
          <Input
            id="secret-value"
            type="password"
            dir="ltr"
            autoComplete="off"
            value={value}
            aria-invalid={!!errors.value}
            onChange={(event) => setValue(event.target.value)}
          />
          {errors.value && (
            <FieldError>{t("agents.actions.secrets.valueError")}</FieldError>
          )}
        </Field>
        <Field data-invalid={!!errors.hosts} className="sm:col-span-2">
          <FieldLabel htmlFor="secret-hosts">
            {t("agents.actions.secrets.hostsLabel")}
          </FieldLabel>
          <Input
            id="secret-hosts"
            dir="ltr"
            autoComplete="off"
            value={hosts}
            placeholder={t("agents.actions.secrets.hostsPlaceholder")}
            aria-invalid={!!errors.hosts}
            onChange={(event) => setHosts(event.target.value)}
          />
          {errors.hosts ? (
            <FieldError>{t("agents.actions.secrets.hostsError")}</FieldError>
          ) : (
            <FieldDescription>
              {t("agents.actions.secrets.hostsHint")}
            </FieldDescription>
          )}
        </Field>
        <Button
          type="submit"
          variant="outline"
          className="sm:col-span-2 sm:justify-self-start"
          disabled={add.isPending}
        >
          {add.isPending ? <Spinner aria-hidden /> : <Icons.Lock />}
          {t("agents.actions.secrets.add")}
        </Button>
      </form>
      {add.isError && (
        <Alert variant="destructive">
          <Icons.TriangleAlert />
          <AlertDescription>{errorText(add.error)}</AlertDescription>
        </Alert>
      )}
    </>
  );
}
