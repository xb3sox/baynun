"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, useId, useState } from "react";

import { DEFAULT_WEBHOOK_EVENTS } from "@workspace/api/lib/webhook-defaults";
import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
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
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { CopyButton } from "~/modules/agents/components/copy-button";
import { ConfirmAction } from "~/modules/channels/components/confirm-action";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { SettingsTabsSlot } from "~/modules/common/layout/dashboard/settings-tabs";
import { unwrap } from "~/modules/common/records/errors";
import { formatDate } from "~/modules/common/records/format";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { SallaCard } from "~/modules/integrations/salla/salla-card";
import { ZidCard } from "~/modules/integrations/zid/zid-card";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import {
  API_KEY_EXPIRY_OPTIONS,
  apiKeyExpiryStatus,
  apiKeyScopeOptions,
  DEFAULT_API_KEY_EXPIRY,
  isApiKeyExpiryOption,
  toExpiresInDays,
} from "./api-key-scopes";

import type { ApiKeyExpiryOption, ApiKeyScope } from "./api-key-scopes";
import type { InferResponseType } from "hono/client";

const KEY = "integrations";
const OPENAPI_PATH = "/api/v1/openapi.json";

/** Mirrors `WEBHOOK_EVENT_TYPES` in `@workspace/api`. */
const WEBHOOK_EVENTS = [
  "message.created",
  "conversation.created",
  "conversation.handed_off",
  "conversation.resolved",
  "lead.created",
] as const;
type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

const EVENT_LABELS = {
  "message.created": "integrations.webhooks.events.message_created",
  "conversation.created": "integrations.webhooks.events.conversation_created",
  "conversation.handed_off":
    "integrations.webhooks.events.conversation_handed_off",
  "conversation.resolved": "integrations.webhooks.events.conversation_resolved",
  "lead.created": "integrations.webhooks.events.lead_created",
} as const satisfies Record<WebhookEvent, string>;

const keysRoute = () => api.organizations[":id"]["api-keys"];

const SCOPE_LABEL_KEYS = {
  "messages:send": "messagesSend",
  "webhooks:manage": "webhooksManage",
  "agents:read": "agentsRead",
  "knowledge:write": "knowledgeWrite",
  "stats:read": "statsRead",
} as const satisfies Record<ApiKeyScope, string>;
const EXPIRY_LABEL_KEYS = {
  "30": "days30",
  "90": "days90",
  "365": "days365",
  never: "never",
} as const satisfies Record<ApiKeyExpiryOption, string>;
const hooksRoute = () => api.organizations[":id"].webhooks;

type ApiKeyRow = InferResponseType<
  ReturnType<typeof keysRoute>["$get"],
  200
>["keys"][number];
type EndpointList = InferResponseType<
  ReturnType<typeof hooksRoute>["$get"],
  200
>;
type EndpointRow = EndpointList["endpoints"][number];
type DeliveryRow = InferResponseType<
  (typeof api.organizations)[":id"]["webhooks"][":endpointId"]["deliveries"]["$get"],
  200
>["deliveries"][number];

/**
 * Settings → Integrations (issue #75): workspace API keys for the public
 * API and outbound webhook endpoints with a test button and delivery log.
 * Owners manage both; admins can look. Secrets are shown once, on creation.
 */
export function IntegrationsView({
  isZapierEnabled,
}: {
  isZapierEnabled: boolean;
}) {
  const { activeOrganization, activeMember } = useActiveOrganization();
  if (!activeOrganization) return <ViewSkeleton />;
  return (
    <Integrations
      organizationId={activeOrganization.id}
      canManage={activeMember?.role === "owner"}
      isZapierEnabled={isZapierEnabled}
    />
  );
}

function ViewSkeleton() {
  // The settings tabs stay usable while the workspace loads (#292).
  return (
    <div className="flex w-full flex-col gap-4">
      <Skeleton aria-hidden className="h-8 w-48" />
      <SettingsTabsSlot />
      <div aria-hidden="true" className="flex flex-col gap-4">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    </div>
  );
}

function Integrations({
  organizationId,
  canManage,
  isZapierEnabled,
}: {
  organizationId: string;
  canManage: boolean;
  isZapierEnabled: boolean;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <SettingsHeading
        title={t("integrations.title")}
        description={t("integrations.description")}
      />
      {canManage ? null : (
        <Alert variant="primary">
          <Icons.Info aria-hidden="true" />
          <AlertDescription>{t("integrations.ownerOnly")}</AlertDescription>
        </Alert>
      )}
      {canManage ? (
        <Suspense fallback={<Skeleton className="h-40 w-full" />}>
          <SallaCard organizationId={organizationId} />
        </Suspense>
      ) : null}
      {canManage ? (
        <Suspense fallback={<Skeleton className="h-40 w-full" />}>
          <ZidCard organizationId={organizationId} />
        </Suspense>
      ) : null}
      <details open={!canManage}>
        <summary className="focus-visible:outline-ring cursor-pointer rounded-md py-3 text-base font-medium focus-visible:outline-2">
          {t("integrations.developer")}
        </summary>
        <div className="flex flex-col gap-6 pt-2">
          <ApiKeysCard
            organizationId={organizationId}
            canManage={canManage}
            isZapierEnabled={isZapierEnabled}
          />
          <WebhooksCard organizationId={organizationId} canManage={canManage} />
        </div>
      </details>
    </div>
  );
}

function ShownOnce({ title, value }: { title: string; value: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <Alert variant="primary">
      <Icons.Key aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <span>{t("integrations.shownOnce")}</span>
        <span className="flex flex-wrap items-center gap-2">
          <code
            dir="ltr"
            className="bg-muted rounded px-2 py-1 font-mono text-xs break-all"
          >
            {value}
          </code>
          <CopyButton text={value} label={t("integrations.copy")} />
        </span>
      </AlertDescription>
    </Alert>
  );
}

function ChoiceGroup<T extends string>({
  legend,
  options,
  selected,
  onChange,
}: {
  legend: string;
  options: { value: T; label: string }[];
  selected: T[];
  onChange: (next: T[]) => void;
}) {
  const groupId = useId();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((option) => {
          const id = `${groupId}-${option.value}`;
          return (
            <div key={option.value} className="flex min-h-9 items-center gap-2">
              <Checkbox
                id={id}
                checked={selected.includes(option.value)}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...selected, option.value]
                      : selected.filter((value) => value !== option.value),
                  )
                }
              />
              <Label
                htmlFor={id}
                className="flex flex-col items-start gap-0 font-normal"
              >
                <span>{option.label}</span>
                <code dir="ltr" className="text-muted-foreground text-xs">
                  {option.value}
                </code>
              </Label>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="border-destructive/30 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
      <p className="text-destructive text-sm">{t("integrations.loadError")}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {t("channels.retry")}
      </Button>
    </div>
  );
}

function ApiKeysCard({
  organizationId,
  canManage,
  isZapierEnabled,
}: {
  organizationId: string;
  canManage: boolean;
  isZapierEnabled: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const nameId = useId();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiKeyScope[]>(["messages:send"]);
  const [expiry, setExpiry] = useState<ApiKeyExpiryOption>(
    DEFAULT_API_KEY_EXPIRY,
  );
  const expiryId = useId();
  const expiryItems = API_KEY_EXPIRY_OPTIONS.map((value) => ({
    value,
    label: t(`integrations.keys.expiry.options.${EXPIRY_LABEL_KEYS[value]}`),
  }));
  const [created, setCreated] = useState<string | null>(null);
  const queryKey = [KEY, organizationId, "keys"];
  const query = useQuery({
    queryKey,
    queryFn: () => unwrap(keysRoute().$get({ param: { id: organizationId } })),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey });

  const create = useMutation({
    gcTime: 0,
    mutationFn: (keyName: string) =>
      unwrap(
        keysRoute().$post({
          param: { id: organizationId },
          json: {
            name: keyName,
            scopes,
            expiresInDays: toExpiresInDays(expiry),
          },
        }),
      ),
    onSuccess: (data) => {
      setCreated(data.secret);
      setName("");
      setScopes(["messages:send"]);
      setExpiry(DEFAULT_API_KEY_EXPIRY);
      void refresh();
    },
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  const revoke = useMutation({
    mutationFn: (keyId: string) =>
      unwrap(
        keysRoute()[":keyId"].$delete({
          param: { id: organizationId, keyId },
        }),
      ),
    onSuccess: () => {
      toast.add({ title: t("integrations.keys.revoked"), type: "success" });
      void refresh();
    },
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  const keys = query.data?.keys ?? [];

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("integrations.keys.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("integrations.keys.description")}{" "}
          <a
            href={OPENAPI_PATH}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-6 items-center underline"
          >
            {t("integrations.keys.docs")}
          </a>
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {canManage ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim() && scopes.length > 0) {
                create.mutate(name.trim());
              }
            }}
          >
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-48 flex-1 flex-col gap-1.5">
                <Label htmlFor={nameId}>{t("integrations.keys.name")}</Label>
                <Input
                  id={nameId}
                  value={name}
                  maxLength={100}
                  placeholder={t("integrations.keys.namePlaceholder")}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="flex min-w-40 flex-col gap-1.5">
                <Label htmlFor={expiryId}>
                  {t("integrations.keys.expiry.label")}
                </Label>
                <Select
                  items={expiryItems}
                  value={expiry}
                  onValueChange={(next) => {
                    if (isApiKeyExpiryOption(next)) setExpiry(next);
                  }}
                >
                  <SelectTrigger id={expiryId} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="start">
                    {expiryItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="submit"
                disabled={!name.trim() || !scopes.length || create.isPending}
              >
                <Icons.Plus aria-hidden="true" />
                {t("integrations.keys.create")}
              </Button>
            </div>
            <ScopePicker
              value={scopes}
              onChange={setScopes}
              isZapierEnabled={isZapierEnabled}
            />
          </form>
        ) : null}
        {created ? (
          <ShownOnce
            title={t("integrations.keys.createdTitle")}
            value={created}
          />
        ) : null}
        {query.isPending ? (
          <Skeleton className="h-16 w-full" />
        ) : query.isError ? (
          <LoadError onRetry={() => void query.refetch()} />
        ) : keys.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("integrations.keys.empty")}
          </p>
        ) : (
          <ul
            className="flex flex-col gap-2"
            aria-label={t("integrations.keys.title")}
          >
            {keys.map((key) => (
              <ApiKeyItem
                key={key.id}
                apiKey={key}
                canManage={canManage}
                pending={revoke.isPending}
                onRevoke={() => revoke.mutate(key.id)}
              />
            ))}
          </ul>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

/** What a new key may do; the MCP server (#591) uses the last three. */
function ScopePicker({
  value,
  onChange,
  isZapierEnabled,
}: {
  value: ApiKeyScope[];
  onChange: (next: ApiKeyScope[]) => void;
  isZapierEnabled: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const baseId = useId();
  return (
    <fieldset className="flex basis-full flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">
        {t("integrations.keys.scopes.label")}
      </legend>
      {apiKeyScopeOptions(isZapierEnabled).map((scope) => {
        const id = `${baseId}-${scope}`;
        return (
          <div key={scope} className="flex items-center gap-2">
            <Checkbox
              id={id}
              checked={value.includes(scope)}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? [...value, scope]
                    : value.filter((item) => item !== scope),
                )
              }
            />
            <Label htmlFor={id} className="font-normal">
              {t(`integrations.keys.scopes.${SCOPE_LABEL_KEYS[scope]}`)}{" "}
              <code dir="ltr" className="text-muted-foreground text-xs">
                {scope}
              </code>
            </Label>
          </div>
        );
      })}
    </fieldset>
  );
}

function ApiKeyItem({
  apiKey,
  canManage,
  pending,
  onRevoke,
}: {
  apiKey: ApiKeyRow;
  canManage: boolean;
  pending: boolean;
  onRevoke: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const isRevoked = apiKey.revokedAt !== null;
  const expiryStatus = apiKeyExpiryStatus(apiKey.expiresAt);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2 ps-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <span dir="auto" className="truncate font-medium">
            {apiKey.name}
          </span>
          {isRevoked ? (
            <Badge variant="destructive">
              {t("integrations.keys.revokedBadge")}
            </Badge>
          ) : expiryStatus === "expired" ? (
            <Badge variant="destructive">
              {t("integrations.keys.expiry.expiredBadge")}
            </Badge>
          ) : expiryStatus === "soon" ? (
            <Badge variant="warning">
              {t("integrations.keys.expiry.soonBadge")}
            </Badge>
          ) : null}
        </span>
        <span className="text-muted-foreground text-xs">
          <code dir="ltr">{apiKey.prefix}…</code>
          {" · "}
          {apiKey.lastUsedAt
            ? t("integrations.keys.lastUsed", {
                time: formatRelativeTime(apiKey.lastUsedAt, i18n.language),
              })
            : t("integrations.keys.neverUsed")}
          {" · "}
          {apiKey.expiresAt
            ? t(
                expiryStatus === "expired"
                  ? "integrations.keys.expiry.expiredOn"
                  : "integrations.keys.expiry.expiresOn",
                { date: formatDate(apiKey.expiresAt, i18n.language) },
              )
            : t("integrations.keys.expiry.neverExpires")}
        </span>
      </div>
      {canManage && !isRevoked ? (
        <ConfirmAction
          trigger={
            <Button variant="outline" size="sm">
              {t("integrations.keys.revoke")}
            </Button>
          }
          title={t("integrations.keys.revokeTitle", { name: apiKey.name })}
          description={t("integrations.keys.revokeBody")}
          confirmLabel={t("integrations.keys.revoke")}
          destructive
          pending={pending}
          onConfirm={onRevoke}
        />
      ) : null}
    </li>
  );
}

function WebhooksCard({
  organizationId,
  canManage,
}: {
  organizationId: string;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const urlId = useId();
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<WebhookEvent[]>([
    ...DEFAULT_WEBHOOK_EVENTS,
  ]);
  const [created, setCreated] = useState<string | null>(null);
  const queryKey = [KEY, organizationId, "webhooks"];
  const query = useQuery({
    queryKey,
    queryFn: () => unwrap(hooksRoute().$get({ param: { id: organizationId } })),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey });

  const create = useMutation({
    gcTime: 0,
    mutationFn: (endpointUrl: string) =>
      unwrap(
        hooksRoute().$post({
          param: { id: organizationId },
          json: { url: endpointUrl, events },
        }),
      ),
    onSuccess: (data) => {
      setCreated(data.secret);
      setUrl("");
      void refresh();
    },
    onError: () =>
      toast.add({
        title: t("integrations.webhooks.invalidUrl"),
        type: "error",
      }),
  });

  const endpoints = query.data?.endpoints ?? [];

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>
          {t("integrations.webhooks.title")}
        </SettingsCardTitle>
        <SettingsCardDescription>
          {t("integrations.webhooks.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {canManage ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (url.trim() && events.length) create.mutate(url.trim());
            }}
          >
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-48 flex-1 flex-col gap-1.5">
                <Label htmlFor={urlId}>{t("integrations.webhooks.url")}</Label>
                <Input
                  id={urlId}
                  type="url"
                  dir="ltr"
                  inputMode="url"
                  value={url}
                  maxLength={2048}
                  placeholder="https://example.com/webhooks/baynun"
                  onChange={(event) => setUrl(event.target.value)}
                />
              </div>
              <Button
                type="submit"
                disabled={!url.trim() || !events.length || create.isPending}
              >
                <Icons.Plus aria-hidden="true" />
                {t("integrations.webhooks.add")}
              </Button>
            </div>
            <ChoiceGroup
              legend={t("integrations.webhooks.events.legend")}
              options={WEBHOOK_EVENTS.map((event) => ({
                value: event,
                label: t(EVENT_LABELS[event]),
              }))}
              selected={events}
              onChange={setEvents}
            />
          </form>
        ) : null}
        {created ? (
          <ShownOnce
            title={t("integrations.webhooks.createdTitle")}
            value={created}
          />
        ) : null}
        {query.isPending ? (
          <Skeleton className="h-16 w-full" />
        ) : query.isError ? (
          <LoadError onRetry={() => void query.refetch()} />
        ) : endpoints.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("integrations.webhooks.empty")}
          </p>
        ) : (
          <ul
            className="flex flex-col gap-2"
            aria-label={t("integrations.webhooks.title")}
          >
            {endpoints.map((endpoint) => (
              <EndpointItem
                key={endpoint.id}
                organizationId={organizationId}
                endpoint={endpoint}
                canManage={canManage}
                onChanged={() => void refresh()}
              />
            ))}
          </ul>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function EndpointItem({
  organizationId,
  endpoint,
  canManage,
  onChanged,
}: {
  organizationId: string;
  endpoint: EndpointRow;
  canManage: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const [isLogOpen, setIsLogOpen] = useState(false);
  const logId = useId();
  const param = { id: organizationId, endpointId: endpoint.id };

  const sendTest = useMutation({
    mutationFn: () => unwrap(hooksRoute()[":endpointId"].test.$post({ param })),
    onSuccess: () => {
      toast.add({
        title: t("integrations.webhooks.testQueued"),
        type: "success",
      });
      setIsLogOpen(true);
      void queryClient.invalidateQueries({
        queryKey: [KEY, organizationId, "deliveries", endpoint.id],
      });
    },
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  const remove = useMutation({
    mutationFn: () => unwrap(hooksRoute()[":endpointId"].$delete({ param })),
    onSuccess: onChanged,
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  return (
    <li className="flex flex-col gap-2 rounded-lg border p-2 ps-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <code dir="ltr" className="truncate text-sm font-medium">
            {endpoint.url}
          </code>
          <span className="flex flex-wrap items-center gap-1">
            {endpoint.events.map((event) => (
              <Badge key={event} variant="outline">
                {event}
              </Badge>
            ))}
            {endpoint.enabled ? null : (
              <Badge variant="secondary">
                {t("integrations.webhooks.disabled")}
              </Badge>
            )}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage ? (
            <Button
              variant="outline"
              size="sm"
              disabled={sendTest.isPending}
              onClick={() => sendTest.mutate()}
            >
              <Icons.SendHorizontal
                aria-hidden="true"
                className="rtl:-scale-x-100"
              />
              {t("integrations.webhooks.test")}
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            aria-expanded={isLogOpen}
            aria-controls={logId}
            onClick={() => setIsLogOpen((open) => !open)}
          >
            {t("integrations.webhooks.log")}
          </Button>
          {canManage ? (
            <ConfirmAction
              trigger={
                <Button variant="outline" size="sm">
                  {t("integrations.webhooks.delete")}
                </Button>
              }
              title={t("integrations.webhooks.deleteTitle")}
              description={t("integrations.webhooks.deleteBody")}
              confirmLabel={t("integrations.webhooks.delete")}
              destructive
              pending={remove.isPending}
              onConfirm={() => remove.mutate()}
            />
          ) : null}
        </div>
      </div>
      {isLogOpen ? (
        <div id={logId}>
          <DeliveryLog
            organizationId={organizationId}
            endpointId={endpoint.id}
          />
        </div>
      ) : null}
    </li>
  );
}

function DeliveryLog({
  organizationId,
  endpointId,
}: {
  organizationId: string;
  endpointId: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const query = useQuery({
    queryKey: [KEY, organizationId, "deliveries", endpointId],
    // Pending deliveries settle within seconds; keep an open log current.
    refetchInterval: 5_000,
    queryFn: () =>
      unwrap(
        hooksRoute()[":endpointId"].deliveries.$get({
          param: { id: organizationId, endpointId },
        }),
      ),
  });

  if (query.isPending) return <Skeleton className="h-12 w-full" />;
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  const deliveries = query.data.deliveries;
  if (deliveries.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("integrations.webhooks.logEmpty")}
      </p>
    );
  }
  return (
    <ul
      className="flex flex-col divide-y rounded-md border text-sm"
      aria-label={t("integrations.webhooks.log")}
    >
      {deliveries.map((delivery) => (
        <li
          key={delivery.id}
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
        >
          <span className="flex min-w-0 items-center gap-2">
            <DeliveryBadge status={delivery.status} />
            <code dir="ltr" className="truncate text-xs">
              {delivery.type}
            </code>
          </span>
          <span className="text-muted-foreground text-xs">
            {t("integrations.webhooks.attempts", { count: delivery.attempts })}
            {delivery.lastStatusCode
              ? ` · HTTP ${delivery.lastStatusCode}`
              : ""}
            {delivery.lastError && !delivery.lastStatusCode
              ? ` · ${delivery.lastError}`
              : ""}
            {" · "}
            {formatRelativeTime(delivery.createdAt, i18n.language)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function DeliveryBadge({ status }: { status: DeliveryRow["status"] }) {
  const { t } = useTranslation("dashboard");
  const variant =
    status === "delivered"
      ? "success"
      : status === "dead"
        ? "destructive"
        : "secondary";
  return (
    <Badge variant={variant}>
      {t(`integrations.webhooks.status.${status}`)}
    </Badge>
  );
}
