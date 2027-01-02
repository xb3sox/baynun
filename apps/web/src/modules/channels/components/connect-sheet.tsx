"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { channels } from "../lib/api";
import {
  buildCreateBody,
  EMPTY_DRAFT,
  hasErrors,
  validateConnectDraft,
} from "../lib/state";
import { useChannelsErrorText } from "../lib/use-channels-error";
import { MetaSetup } from "./meta-setup";
import { SecretInput } from "./secret-input";

import type { Connection } from "../lib/api";
import type { ConnectDraft, DraftErrors, DraftField } from "../lib/state";

interface AgentOption {
  id: string;
  name: string;
}

interface Created {
  connection: Connection;
  verifyToken: string;
}

/** Focus order of the fields, to move to the first invalid one. */
const FIELD_ORDER: DraftField[] = [
  "agentId",
  "phoneNumberId",
  "wabaId",
  "displayPhoneNumber",
  "accessToken",
  "appSecret",
];

export function ConnectSheet({
  organizationId,
  organizationSlug,
  open,
  agents,
  agentsReady,
  webhookUrl,
  onClose,
}: {
  organizationId: string;
  organizationSlug: string;
  open: boolean;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  webhookUrl: string;
  onClose: () => void;
}) {
  // While a save is in flight the sheet stays open, so the one-time token
  // that comes back always has somewhere to be shown.
  const [busy, setBusy] = useState(false);
  return (
    <Sheet open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <SheetContent className="sm:max-w-lg" showCloseButton={!busy}>
        {open ? (
          <ConnectBody
            onBusyChange={setBusy}
            organizationId={organizationId}
            organizationSlug={organizationSlug}
            agents={agents}
            agentsReady={agentsReady}
            webhookUrl={webhookUrl}
            onClose={onClose}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function ConnectBody({
  organizationId,
  organizationSlug,
  agents,
  agentsReady,
  webhookUrl,
  onClose,
  onBusyChange,
}: {
  organizationId: string;
  organizationSlug: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  webhookUrl: string;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [draft, setDraft] = useState<ConnectDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const doneHeading = useRef<HTMLHeadingElement>(null);

  const create = useMutation({
    ...channels.mutations.create,
    // Hook-level, so the list refreshes even if the sheet is gone by then.
    // Not awaited: a failing refetch must not delay or block the result.
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.key(organizationId),
      });
    },
  });

  useEffect(() => {
    onBusyChange(create.isPending);
    return () => onBusyChange(false);
  }, [create.isPending, onBusyChange]);

  // Secrets are cleared from the form as soon as they were sent; move focus to
  // the next step so keyboard and screen reader users land on the result.
  useEffect(() => {
    if (created) doneHeading.current?.focus();
  }, [created]);

  const set = <K extends keyof ConnectDraft>(
    key: K,
    value: ConnectDraft[K],
  ) => {
    setDraft((current) => ({ ...current, [key]: value }));
    if (key !== "sandbox" && key in errors) {
      setErrors((current) => ({ ...current, [key]: undefined }));
    }
    setFormError(null);
  };

  const fieldError = (field: DraftField) => {
    const kind = errors[field];
    return kind ? t(`channels.connect.errors.${kind}`) : undefined;
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateConnectDraft(draft);
    const present = Object.fromEntries(
      Object.entries(found).filter(([, kind]) => kind),
    ) as DraftErrors;
    setErrors(present);
    if (hasErrors(present)) {
      const first = FIELD_ORDER.find((field) => present[field]);
      if (first) document.getElementById(`connect-${first}`)?.focus();
      return;
    }
    create.mutate(
      { organizationId, body: buildCreateBody(draft) },
      {
        onSuccess: (data) => {
          setCreated({
            connection: data.connection,
            verifyToken: data.verifyToken,
          });
          // Secrets never stay in the form or in the mutation cache.
          setDraft(EMPTY_DRAFT);
          create.reset();
          toast.add({ title: t("channels.connect.saved"), type: "success" });
        },
        onError: (error) => {
          setFormError(errorText(error));
          // The draft stays in the form for a retry; the mutation (and the
          // credentials in its variables) does not.
          create.reset();
        },
      },
    );
  };

  if (created) {
    return (
      <>
        <SheetHeader>
          <SheetTitle ref={doneHeading} tabIndex={-1} className="outline-none">
            {t("channels.connect.doneTitle")}
          </SheetTitle>
          <SheetDescription>
            {created.connection.sandbox
              ? t("channels.connect.doneSandbox")
              : t("channels.connect.doneLive")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">
              {t("channels.fields.phoneNumberId")}
            </dt>
            <dd>
              <bdi dir="ltr">{created.connection.phoneNumberId}</bdi>
            </dd>
            <dt className="text-muted-foreground">
              {t("channels.fields.accessToken")}
            </dt>
            <dd>
              {created.connection.hasAccessToken
                ? t("channels.fields.saved")
                : t("channels.fields.notSet")}
            </dd>
            <dt className="text-muted-foreground">
              {t("channels.fields.appSecret")}
            </dt>
            <dd>
              {created.connection.hasAppSecret
                ? t("channels.fields.saved")
                : t("channels.fields.notSet")}
            </dd>
          </dl>
          <MetaSetup
            webhookUrl={webhookUrl}
            verifyToken={created.verifyToken}
          />
        </div>
        <SheetFooter>
          <Button type="button" onClick={onClose}>
            {t("channels.connect.finish")}
          </Button>
        </SheetFooter>
      </>
    );
  }

  const agentItems = agents.map((agent) => ({
    value: agent.id,
    label: agent.name,
  }));
  const noAgents = agentsReady && agents.length === 0;

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
      <SheetHeader>
        <SheetTitle>{t("channels.connect.title")}</SheetTitle>
      </SheetHeader>

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
        <Alert variant="primary">
          <Icons.Info aria-hidden="true" />
          <AlertTitle>{t("channels.honesty.title")}</AlertTitle>
          <AlertDescription>{t("channels.honesty.body")}</AlertDescription>
        </Alert>

        {formError ? (
          <p role="alert" className="text-destructive text-sm">
            {formError}
          </p>
        ) : null}

        {noAgents ? (
          <Alert>
            <Icons.Info aria-hidden="true" />
            <AlertTitle>{t("channels.connect.noAgentsTitle")}</AlertTitle>
            <AlertDescription>
              {t("channels.connect.noAgentsBody")}{" "}
              <Link
                href={
                  pathsConfig.dashboard.organization(organizationSlug).agents
                    .index
                }
                className="underline"
              >
                {t("channels.connect.noAgentsLink")}
              </Link>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="connect-agentId">{t("channels.fields.agent")}</Label>
          <Select
            items={agentItems}
            value={draft.agentId || null}
            onValueChange={(next) => set("agentId", next ?? "")}
          >
            <SelectTrigger
              id="connect-agentId"
              aria-invalid={errors.agentId ? true : undefined}
              aria-describedby={
                errors.agentId ? "connect-agentId-error" : undefined
              }
            >
              <SelectValue
                placeholder={t("channels.fields.agentPlaceholder")}
              />
            </SelectTrigger>
            <SelectContent align="start">
              {agentItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {errors.agentId ? (
            <p
              id="connect-agentId-error"
              role="alert"
              className="text-destructive text-xs"
            >
              {fieldError("agentId")}
            </p>
          ) : null}
        </div>

        <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="connect-sandbox">
              {t("channels.fields.sandbox")}
            </Label>
            <p className="text-muted-foreground text-xs">
              {draft.sandbox
                ? t("channels.fields.sandboxOnHint")
                : t("channels.fields.sandboxOffHint")}
            </p>
          </div>
          <Switch
            id="connect-sandbox"
            checked={draft.sandbox}
            onCheckedChange={(checked) => set("sandbox", checked)}
          />
        </div>

        <TextField
          id="connect-phoneNumberId"
          label={t("channels.fields.phoneNumberId")}
          hint={t("channels.fields.phoneNumberIdHint")}
          value={draft.phoneNumberId}
          error={fieldError("phoneNumberId")}
          inputMode="numeric"
          onChange={(value) => set("phoneNumberId", value)}
        />
        <TextField
          id="connect-wabaId"
          label={
            draft.sandbox
              ? t("channels.fields.wabaIdOptional")
              : t("channels.fields.wabaId")
          }
          hint={t("channels.fields.wabaIdHint")}
          value={draft.wabaId}
          error={fieldError("wabaId")}
          inputMode="numeric"
          onChange={(value) => set("wabaId", value)}
        />
        <TextField
          id="connect-displayPhoneNumber"
          label={t("channels.fields.displayPhoneNumberOptional")}
          value={draft.displayPhoneNumber}
          error={fieldError("displayPhoneNumber")}
          inputMode="tel"
          placeholder="+966 50 000 0000"
          onChange={(value) => set("displayPhoneNumber", value)}
        />
        <SecretInput
          id="connect-accessToken"
          label={
            draft.sandbox
              ? t("channels.fields.accessTokenOptional")
              : t("channels.fields.accessToken")
          }
          hint={t("channels.fields.accessTokenHint")}
          value={draft.accessToken}
          error={fieldError("accessToken")}
          onChange={(value) => set("accessToken", value)}
        />
        <SecretInput
          id="connect-appSecret"
          label={
            draft.sandbox
              ? t("channels.fields.appSecretOptional")
              : t("channels.fields.appSecret")
          }
          hint={t("channels.fields.appSecretHint")}
          value={draft.appSecret}
          error={fieldError("appSecret")}
          onChange={(value) => set("appSecret", value)}
        />
        <p className="text-muted-foreground text-xs">
          {t("channels.connect.secretsNote")}
        </p>
      </div>

      <SheetFooter>
        <Button type="submit" disabled={create.isPending || noAgents}>
          {create.isPending ? <Spinner /> : null}
          {create.isPending
            ? t("channels.connect.saving")
            : t("channels.connect.submit")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={create.isPending}
          onClick={onClose}
        >
          {t("channels.cancel")}
        </Button>
      </SheetFooter>
    </form>
  );
}

function TextField({
  id,
  label,
  hint,
  value,
  error,
  inputMode,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  error: string | undefined;
  inputMode: "numeric" | "tel";
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        dir="ltr"
        inputMode={inputMode}
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        className="text-start"
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [error ? errorId : null, hint ? hintId : null]
            .filter(Boolean)
            .join(" ") || undefined
        }
        onChange={(e) => onChange(e.target.value)}
      />
      {hint ? (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export { TextField };
