"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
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
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { RecordsApiError } from "~/modules/common/records/errors";
import { formatDateTime } from "~/modules/common/records/format";
import { TypedConfirmDialog } from "~/modules/common/typed-confirm/typed-confirm-dialog";
import { Notice } from "~/modules/inbox/components/notice";

import { channels } from "../lib/api";
import {
  MESSAGING_LIMIT_OPTIONS,
  messagingLimitFromOption,
  messagingLimitOption,
} from "../lib/campaigns";
import {
  buildRotateBody,
  canGoLive,
  hasErrors,
  toggleStatusPatch,
  validateRotateDraft,
} from "../lib/state";
import { useChannelsErrorText } from "../lib/use-channels-error";
import { ModeBadge, StatusBadge } from "./connection-badges";
import { EventTemplatesSection } from "./event-templates-section";
import { MetaSetup } from "./meta-setup";
import { SecretInput } from "./secret-input";

import type { Connection, ConnectionPatch } from "../lib/api";
import type { MessagingLimitOption } from "../lib/campaigns";
import type { RotateDraft, RotateErrors } from "../lib/state";

interface AgentOption {
  id: string;
  name: string;
}

export function ConnectionSheet({
  organizationId,
  connectionId,
  agents,
  webhookUrl,
  onClose,
}: {
  organizationId: string;
  connectionId: string | undefined;
  agents: readonly AgentOption[];
  webhookUrl: string;
  onClose: () => void;
}) {
  // Keep the last id while the sheet animates closed.
  const [shownId, setShownId] = useState(connectionId);
  if (connectionId && connectionId !== shownId) setShownId(connectionId);
  // Stay open while a change is in flight so a returned token can be shown.
  const [busy, setBusy] = useState(false);

  return (
    <Sheet
      open={!!connectionId}
      onOpenChange={(open) => !open && !busy && onClose()}
    >
      <SheetContent className="sm:max-w-lg" showCloseButton={!busy}>
        {shownId ? (
          <ConnectionBody
            onBusyChange={setBusy}
            key={shownId}
            organizationId={organizationId}
            connectionId={shownId}
            agents={agents}
            webhookUrl={webhookUrl}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function ConnectionBody({
  organizationId,
  connectionId,
  agents,
  webhookUrl,
  onBusyChange,
}: {
  organizationId: string;
  connectionId: string;
  agents: readonly AgentOption[];
  webhookUrl: string;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const query = useQuery(channels.queries.connections(organizationId));
  const connection = query.data?.connections.find((c) => c.id === connectionId);

  if (query.isError && !connection) {
    const forbidden =
      query.error instanceof RecordsApiError && query.error.status === 403;
    return (
      <>
        <SheetHeader>
          <SheetTitle>{t("channels.manage.title")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("channels.manage.title")}
          </SheetDescription>
        </SheetHeader>
        <Notice
          title={
            forbidden
              ? t("channels.errors.forbidden")
              : t("channels.whatsapp.loadError")
          }
          description={forbidden ? undefined : t("loadError.fix")}
          action={
            forbidden ? undefined : (
              <Button variant="outline" onClick={() => void query.refetch()}>
                {t("channels.retry")}
              </Button>
            )
          }
        />
      </>
    );
  }

  if (query.isPending) {
    return (
      <>
        <SheetHeader>
          <SheetTitle>{t("channels.manage.title")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("channels.manage.title")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-3 px-4">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-32 w-full" />
        </div>
      </>
    );
  }

  if (!connection) {
    return (
      <>
        <SheetHeader>
          <SheetTitle>{t("channels.manage.title")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("channels.manage.title")}
          </SheetDescription>
        </SheetHeader>
        <Notice title={t("channels.manage.notFound")} />
      </>
    );
  }

  return (
    <ManageForm
      organizationId={organizationId}
      connection={connection}
      agents={agents}
      webhookUrl={webhookUrl}
      locale={i18n.language}
      onBusyChange={onBusyChange}
    />
  );
}

function ManageForm({
  organizationId,
  connection,
  agents,
  webhookUrl,
  locale,
  onBusyChange,
}: {
  organizationId: string;
  connection: Connection;
  agents: readonly AgentOption[];
  webhookUrl: string;
  locale: string;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [agentId, setAgentId] = useState(connection.agentId);
  const savedLimit = messagingLimitOption(connection.messagingLimit);
  const [limit, setLimit] = useState<MessagingLimitOption>(savedLimit);
  const [rotate, setRotate] = useState<RotateDraft>({
    accessToken: "",
    appSecret: "",
  });
  const [rotateErrors, setRotateErrors] = useState<RotateErrors>({});
  const [newToken, setNewToken] = useState<string | null>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);

  const update = useMutation({
    ...channels.mutations.update,
    // Hook-level, so the list refreshes even if the sheet is gone by then.
    // Not awaited: a failing refetch must not delay or block the result.
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.key(organizationId),
      });
    },
  });

  useEffect(() => {
    onBusyChange(update.isPending);
    return () => onBusyChange(false);
  }, [update.isPending, onBusyChange]);

  // A new verify token appears below the controls: move focus to it.
  useEffect(() => {
    if (newToken) document.getElementById("meta-setup-title")?.focus();
  }, [newToken]);
  const disabled = connection.status === "disabled";

  const save = (
    patch: ConnectionPatch,
    done: string,
    after?: (data: { verifyToken?: string }) => void,
  ) =>
    update.mutate(
      { organizationId, connectionId: connection.id, patch },
      {
        onSuccess: (data) => {
          update.reset();
          toast.add({ title: done, type: "success" });
          after?.(data);
        },
        onError: (error) => {
          toast.add({ title: errorText(error), type: "error" });
          update.reset();
        },
      },
    );

  const submitRotate = (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateRotateDraft(rotate);
    setRotateErrors(found);
    if (hasErrors(found)) {
      document
        .getElementById(
          found.accessToken ? "rotate-accessToken" : "rotate-appSecret",
        )
        ?.focus();
      return;
    }
    save(buildRotateBody(rotate), t("channels.manage.rotated"), () => {
      setRotate({ accessToken: "", appSecret: "" });
      setRotateErrors({});
    });
  };

  const agentItems = agents.map((agent) => ({
    value: agent.id,
    label: agent.name,
  }));
  const currentAgent = agents.find((agent) => agent.id === connection.agentId);
  const nextAgent = agents.find((agent) => agent.id === agentId);
  const agentUnknown = !currentAgent;
  const currentLabel =
    "\u2068" +
    (currentAgent?.name ?? t("channels.whatsapp.unknownAgent")) +
    "\u2069";
  const rotateError = (field: keyof RotateDraft) => {
    const kind = rotateErrors[field];
    return kind ? t(`channels.connect.errors.${kind}`) : undefined;
  };
  const title = connection.displayPhoneNumber ?? connection.phoneNumberId;

  return (
    <>
      <SheetHeader>
        <SheetTitle>
          <bdi dir="ltr">{title}</bdi>
        </SheetTitle>
        <SheetDescription className="sr-only">
          {t("channels.manage.title")}
        </SheetDescription>
        <div className="flex flex-wrap gap-2">
          <ModeBadge sandbox={connection.sandbox} />
          <StatusBadge status={connection.status} />
        </div>
      </SheetHeader>

      <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-4 pb-6">
        {connection.sandbox ? (
          <Alert>
            <Icons.Info aria-hidden="true" />
            <AlertDescription>
              {t("channels.manage.sandboxNote")}
            </AlertDescription>
          </Alert>
        ) : null}

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">
            {t("channels.fields.phoneNumberId")}
          </dt>
          <dd>
            <bdi dir="ltr">{connection.phoneNumberId}</bdi>
          </dd>
          <dt className="text-muted-foreground">
            {t("channels.fields.wabaId")}
          </dt>
          <dd>
            {connection.wabaId ? (
              <bdi dir="ltr">{connection.wabaId}</bdi>
            ) : (
              t("channels.fields.notSet")
            )}
          </dd>
          <dt className="text-muted-foreground">
            {t("channels.fields.accessToken")}
          </dt>
          <dd>
            {connection.hasAccessToken
              ? t("channels.fields.saved")
              : t("channels.fields.notSet")}
          </dd>
          <dt className="text-muted-foreground">
            {t("channels.fields.appSecret")}
          </dt>
          <dd>
            {connection.hasAppSecret
              ? t("channels.fields.saved")
              : t("channels.fields.notSet")}
          </dd>
          <dt className="text-muted-foreground">
            {t("channels.fields.verifyToken")}
          </dt>
          <dd>
            {connection.hasVerifyToken
              ? t("channels.fields.saved")
              : t("channels.fields.notSet")}
          </dd>
          <dt className="text-muted-foreground">
            {t("channels.manage.added")}
          </dt>
          <dd>{formatDateTime(connection.createdAt, locale)}</dd>
        </dl>

        <section
          className="flex flex-col gap-3"
          aria-labelledby="manage-routing"
        >
          <h3 id="manage-routing" className="font-semibold">
            {t("channels.manage.routingTitle")}
          </h3>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="manage-agent">{t("channels.fields.agent")}</Label>
            <Select
              items={agentItems}
              value={agentId}
              onValueChange={(next) => next && setAgentId(next)}
            >
              <SelectTrigger id="manage-agent">
                <SelectValue
                  placeholder={
                    agentUnknown
                      ? t("channels.fields.agentPlaceholder")
                      : undefined
                  }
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
          </div>
          <div>
            <ConfirmDialog
              trigger={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={
                    update.isPending ||
                    !nextAgent ||
                    agentId === connection.agentId
                  }
                >
                  {t("channels.manage.saveAgent")}
                </Button>
              }
              title={t("channels.routeTitle")}
              description={t("channels.routeBody", {
                from: currentLabel,
                to: "\u2068" + (nextAgent?.name ?? "") + "\u2069",
                number: "\u2068" + title + "\u2069",
              })}
              confirmLabel={t("channels.manage.saveAgent")}
              pending={
                update.isPending || !nextAgent || agentId === connection.agentId
              }
              onConfirm={() =>
                save({ agentId }, t("channels.manage.agentSaved"))
              }
            />
          </div>
        </section>

        <section className="flex flex-col gap-3" aria-labelledby="manage-limit">
          <h3 id="manage-limit" className="font-semibold">
            {t("channels.manage.limitTitle")}
          </h3>
          <p id="manage-limit-hint" className="text-muted-foreground text-sm">
            {t("channels.manage.limitBody")}
          </p>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="manage-limit-select">
              {t("channels.manage.limitLabel")}
            </Label>
            <Select
              items={MESSAGING_LIMIT_OPTIONS.map((option) => ({
                value: option,
                label: t(`channels.manage.limits.${option}`),
              }))}
              value={limit}
              onValueChange={(next) => {
                const option = MESSAGING_LIMIT_OPTIONS.find((o) => o === next);
                if (option) setLimit(option);
              }}
            >
              <SelectTrigger
                id="manage-limit-select"
                aria-describedby="manage-limit-hint"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {MESSAGING_LIMIT_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {t(`channels.manage.limits.${option}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={update.isPending || limit === savedLimit}
              onClick={() =>
                save(
                  { messagingLimit: messagingLimitFromOption(limit) },
                  t("channels.manage.limitSaved"),
                )
              }
            >
              {t("channels.manage.saveLimit")}
            </Button>
          </div>
        </section>

        <EventTemplatesSection
          organizationId={organizationId}
          connectionId={connection.id}
        />

        <section className="flex flex-col gap-3" aria-labelledby="manage-mode">
          <h3 id="manage-mode" className="font-semibold">
            {t("channels.manage.modeTitle")}
          </h3>
          <p className="text-muted-foreground text-sm">
            {connection.sandbox
              ? t("channels.fields.sandboxOnHint")
              : t("channels.fields.sandboxOffHint")}
          </p>
          {connection.sandbox && !canGoLive(connection) ? (
            <p className="text-muted-foreground text-xs">
              {t("channels.manage.goLiveNeedsCredentials")}
            </p>
          ) : null}
          <div>
            {connection.sandbox ? (
              <ConfirmDialog
                trigger={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!canGoLive(connection)}
                  >
                    {t("channels.manage.goLive")}
                  </Button>
                }
                title={t("channels.manage.goLiveTitle")}
                description={t("channels.manage.goLiveBody")}
                confirmLabel={t("channels.manage.goLive")}
                pending={update.isPending}
                onConfirm={() =>
                  save({ sandbox: false }, t("channels.manage.modeSaved"))
                }
              />
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={update.isPending}
                onClick={() =>
                  save({ sandbox: true }, t("channels.manage.modeSaved"))
                }
              >
                {t("channels.manage.goSandbox")}
              </Button>
            )}
          </div>
        </section>

        <form
          onSubmit={submitRotate}
          noValidate
          className="flex flex-col gap-3"
          aria-labelledby="manage-rotate"
        >
          <h3 id="manage-rotate" className="font-semibold">
            {t("channels.manage.rotateTitle")}
          </h3>
          <p className="text-muted-foreground text-sm">
            {t("channels.manage.rotateBody")}
          </p>
          <SecretInput
            id="rotate-accessToken"
            label={t("channels.fields.accessToken")}
            saved={connection.hasAccessToken}
            value={rotate.accessToken}
            error={rotateError("accessToken")}
            onChange={(value) => {
              setRotate((current) => ({ ...current, accessToken: value }));
              setRotateErrors({});
            }}
          />
          <SecretInput
            id="rotate-appSecret"
            label={t("channels.fields.appSecret")}
            saved={connection.hasAppSecret}
            value={rotate.appSecret}
            error={rotateError("appSecret")}
            onChange={(value) => {
              setRotate((current) => ({ ...current, appSecret: value }));
              setRotateErrors({});
            }}
          />
          <div>
            <Button type="submit" size="sm" disabled={update.isPending}>
              {update.isPending ? <Spinner /> : null}
              {t("channels.manage.rotate")}
            </Button>
          </div>
        </form>

        <section className="flex flex-col gap-3" aria-labelledby="manage-token">
          <h3 id="manage-token" className="font-semibold">
            {t("channels.manage.tokenTitle")}
          </h3>
          <p className="text-muted-foreground text-sm">
            {t("channels.manage.tokenBody")}
          </p>
          <div>
            <ConfirmDialog
              trigger={
                <Button type="button" size="sm" variant="outline">
                  {t("channels.manage.regenerate")}
                </Button>
              }
              title={t("channels.manage.regenerateTitle")}
              description={t("channels.manage.regenerateBody")}
              confirmLabel={t("channels.manage.regenerate")}
              pending={update.isPending}
              onConfirm={() =>
                save(
                  { regenerateVerifyToken: true },
                  t("channels.manage.regenerated"),
                  (data) => setNewToken(data.verifyToken ?? null),
                )
              }
            />
          </div>
        </section>

        <MetaSetup webhookUrl={webhookUrl} verifyToken={newToken} />

        <section
          className="flex flex-col gap-3"
          aria-labelledby="manage-danger"
        >
          <h3 id="manage-danger" className="font-semibold">
            {t("channels.manage.availabilityTitle")}
          </h3>
          <p className="text-muted-foreground text-sm">
            {disabled
              ? t("channels.manage.disabledBody")
              : t("channels.manage.disableBody")}
          </p>
          <div>
            {disabled ? (
              <Button
                type="button"
                size="sm"
                disabled={update.isPending}
                onClick={() =>
                  save(
                    toggleStatusPatch(connection.status),
                    t("channels.manage.enabled"),
                  )
                }
              >
                {t("channels.manage.enable")}
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => setConfirmDisable(true)}
                >
                  {t("channels.manage.disable")}
                </Button>
                <TypedConfirmDialog
                  open={confirmDisable}
                  onOpenChange={setConfirmDisable}
                  title={t("channels.manage.disableTitle")}
                  description={
                    t("channels.manage.disableConfirm") +
                    " " +
                    t("channels.affected", { name: currentLabel })
                  }
                  phrase={title}
                  confirmLabel={t("channels.manage.disable")}
                  pending={update.isPending}
                  onConfirm={() =>
                    save(
                      toggleStatusPatch(connection.status),
                      t("channels.manage.disabled"),
                      () => setConfirmDisable(false),
                    )
                  }
                />
              </>
            )}
          </div>
          <p className="text-muted-foreground text-xs">
            {t("channels.manage.noDelete")}
          </p>
        </section>
      </div>
    </>
  );
}
