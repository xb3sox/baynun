"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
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
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { ConfirmAction } from "~/modules/channels/components/confirm-action";
import {
  ConnectReturnNotice,
  useConnectReturn,
} from "~/modules/common/connect-return-notice";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { unwrap } from "~/modules/common/records/errors";
import { useAgents } from "~/modules/common/records/use-workspace-lookups";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import type { InferResponseType } from "hono/client";

const sallaRoute = () => api.organizations[":id"].integrations.salla;

type SallaSource = InferResponseType<
  ReturnType<typeof sallaRoute>["$get"],
  200
>["sources"][number];

/** While a sync runs, the card checks again this often. */
const SYNCING_POLL_MS = 5_000;

/**
 * Settings → Integrations → Salla (issue #99): connect the store, read its
 * products into an agent's knowledge (refreshed on the source's schedule),
 * and disconnect, which also removes the synced products and stored orders
 * and abandoned carts. Owner only, like the API.
 */
export function SallaCard({ organizationId }: { organizationId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const router = useRouter();
  const agentId = useId();
  const queryKey = ["integrations", organizationId, "salla"];
  const query = useQuery({
    queryKey,
    queryFn: () => unwrap(sallaRoute().$get({ param: { id: organizationId } })),
    refetchInterval: (current) =>
      current.state.data?.sources.some((source) => source.isSyncing)
        ? SYNCING_POLL_MS
        : false,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const connected = query.data?.connected === true;
  const { agents } = useAgents(organizationId, { enabled: connected });
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? agents[0]?.id ?? null;
  useConnectedToast();
  const connectReturn = useConnectReturn("salla");

  const install = useMutation({
    mutationFn: () =>
      unwrap(sallaRoute().install.$post({ param: { id: organizationId } })),
    onSuccess: ({ url }) => router.push(url),
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  const sync = useMutation({
    mutationFn: (agent: string) =>
      unwrap(
        sallaRoute().sync.$post({
          param: { id: organizationId },
          json: { agentId: agent },
        }),
      ),
    onSuccess: () => {
      toast.add({ title: t("integrations.salla.syncQueued"), type: "success" });
      void refresh();
    },
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  const disconnect = useMutation({
    mutationFn: () =>
      unwrap(sallaRoute().$delete({ param: { id: organizationId } })),
    onSuccess: () => {
      toast.add({
        title: t("integrations.salla.disconnected"),
        type: "success",
      });
      void refresh();
    },
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  const items = agents.map((agent) => ({ value: agent.id, label: agent.name }));

  if (query.isSuccess && !query.data.configured) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b py-3">
        <h3 className="text-sm font-medium">{t("integrations.salla.title")}</h3>
        <span className="text-muted-foreground text-sm">
          {t("integrations.salla.unconfigured")}
        </span>
      </div>
    );
  }

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle className="flex items-center gap-2">
          {t("integrations.salla.title")}
          {connected ? (
            <Badge variant="success">{t("integrations.salla.connected")}</Badge>
          ) : null}
        </SettingsCardTitle>
        <SettingsCardDescription>
          {t("integrations.salla.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        <ConnectReturnNotice outcome={connectReturn} />
        {query.isPending ? (
          <Skeleton className="h-16 w-full" />
        ) : query.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-destructive text-sm">
              {t("integrations.loadError")}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
            >
              {t("channels.retry")}
            </Button>
          </div>
        ) : !connected ? (
          <div>
            <Button
              disabled={install.isPending}
              onClick={() => install.mutate()}
            >
              {install.isPending ? <Spinner /> : null}
              {t(
                connectReturn
                  ? "connectReturn.retry"
                  : "integrations.salla.connect",
              )}
            </Button>
          </div>
        ) : (
          <>
            <p className="text-muted-foreground text-sm">
              {query.data.connectedAt
                ? t("integrations.salla.connectedSince", {
                    time: formatRelativeTime(
                      query.data.connectedAt,
                      i18n.language,
                    ),
                  })
                : null}
              {query.data.connectedAt ? " · " : null}
              {query.data.lastEventAt
                ? t("integrations.salla.lastEvent", {
                    time: formatRelativeTime(
                      query.data.lastEventAt,
                      i18n.language,
                    ),
                  })
                : t("integrations.salla.noEvents")}
            </p>
            {query.data.sources.length > 0 ? (
              <ul
                className="flex flex-col gap-2"
                aria-label={t("integrations.salla.sources")}
              >
                {query.data.sources.map((source) => (
                  <SallaSourceItem key={source.id} source={source} />
                ))}
              </ul>
            ) : null}
            {items.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("integrations.salla.noAgents")}
              </p>
            ) : (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (selected) sync.mutate(selected);
                }}
              >
                <div className="flex min-w-48 flex-1 flex-col gap-1.5">
                  <Label htmlFor={agentId}>
                    {t("integrations.salla.agent")}
                  </Label>
                  <Select
                    items={items}
                    value={selected}
                    onValueChange={(next) => next && setPicked(next)}
                  >
                    <SelectTrigger id={agentId}>
                      <SelectValue
                        placeholder={t("integrations.salla.agentPlaceholder")}
                      />
                    </SelectTrigger>
                    <SelectContent align="start">
                      {items.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          <bdi dir="auto">{item.label}</bdi>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button type="submit" disabled={!selected || sync.isPending}>
                  {sync.isPending ? (
                    <Spinner />
                  ) : (
                    <Icons.RotateCcw aria-hidden="true" />
                  )}
                  {t("integrations.salla.sync")}
                </Button>
              </form>
            )}
            <div>
              <ConfirmAction
                trigger={
                  <Button variant="outline" size="sm">
                    {t("integrations.salla.disconnect")}
                  </Button>
                }
                title={t("integrations.salla.disconnectTitle")}
                description={t("integrations.salla.disconnectBody")}
                confirmLabel={t("integrations.salla.disconnectConfirm")}
                destructive
                pending={disconnect.isPending}
                onConfirm={() => disconnect.mutate()}
              />
            </div>
          </>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function SallaSourceItem({ source }: { source: SallaSource }) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2 ps-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <bdi dir="auto" className="truncate font-medium">
            {source.agentName}
          </bdi>
          {source.isSyncing ? (
            <Badge variant="secondary">{t("integrations.salla.syncing")}</Badge>
          ) : source.status === "failed" ? (
            <Badge variant="destructive">
              {t("integrations.salla.failed")}
            </Badge>
          ) : null}
        </span>
        <span className="text-muted-foreground text-xs">
          {source.lastSyncedAt
            ? t("integrations.salla.lastSync", {
                time: formatRelativeTime(source.lastSyncedAt, i18n.language),
              })
            : t("integrations.salla.neverSynced")}
          {source.productsCount === null
            ? null
            : ` · ${t("integrations.salla.products", { count: source.productsCount })}`}
        </span>
      </div>
    </li>
  );
}

/** Back from Salla's install page (`?salla=connected`): say so once. */
function useConnectedToast() {
  const { t } = useTranslation("dashboard");
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isBack = searchParams.get("salla") === "connected";
  const shown = useRef(false);
  useEffect(() => {
    if (!isBack || shown.current) return;
    shown.current = true;
    toast.add({
      title: t("integrations.salla.connectedToast"),
      type: "success",
    });
    router.replace(pathname, { scroll: false });
  }, [isBack, pathname, router, t]);
}
