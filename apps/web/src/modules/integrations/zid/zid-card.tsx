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

const zidRoute = () => api.organizations[":id"].integrations.zid;

type ZidSource = InferResponseType<
  ReturnType<typeof zidRoute>["$get"],
  200
>["sources"][number];

/** While a sync runs, the card checks again this often. */
const SYNCING_POLL_MS = 5_000;

/**
 * Settings → Integrations → Zid (issue #100): connect the store, read its
 * products into an agent's knowledge (refreshed on the source's schedule),
 * and disconnect, which also removes the synced products. Order status
 * questions in chat are answered from the store once connected. Owner
 * only, like the API.
 */
export function ZidCard({ organizationId }: { organizationId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const router = useRouter();
  const agentId = useId();
  const queryKey = ["integrations", organizationId, "zid"];
  const query = useQuery({
    queryKey,
    queryFn: () => unwrap(zidRoute().$get({ param: { id: organizationId } })),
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
  const connectReturn = useConnectReturn("zid");

  const install = useMutation({
    mutationFn: () =>
      unwrap(zidRoute().install.$post({ param: { id: organizationId } })),
    onSuccess: ({ url }) => router.push(url),
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  const sync = useMutation({
    mutationFn: (agent: string) =>
      unwrap(
        zidRoute().sync.$post({
          param: { id: organizationId },
          json: { agentId: agent },
        }),
      ),
    onSuccess: () => {
      toast.add({ title: t("integrations.zid.syncQueued"), type: "success" });
      void refresh();
    },
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  const disconnect = useMutation({
    mutationFn: () =>
      unwrap(zidRoute().$delete({ param: { id: organizationId } })),
    onSuccess: () => {
      toast.add({
        title: t("integrations.zid.disconnected"),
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
        <h3 className="text-sm font-medium">{t("integrations.zid.title")}</h3>
        <span className="text-muted-foreground text-sm">
          {t("integrations.zid.unconfigured")}
        </span>
      </div>
    );
  }

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle className="flex items-center gap-2">
          {t("integrations.zid.title")}
          {connected ? (
            <Badge variant="success">{t("integrations.zid.connected")}</Badge>
          ) : null}
        </SettingsCardTitle>
        <SettingsCardDescription>
          {t("integrations.zid.description")}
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
                  : "integrations.zid.connect",
              )}
            </Button>
          </div>
        ) : (
          <>
            <p className="text-muted-foreground text-sm">
              {query.data.connectedAt
                ? t("integrations.zid.connectedSince", {
                    time: formatRelativeTime(
                      query.data.connectedAt,
                      i18n.language,
                    ),
                  })
                : null}
            </p>
            {query.data.sources.length > 0 ? (
              <ul
                className="flex flex-col gap-2"
                aria-label={t("integrations.zid.sources")}
              >
                {query.data.sources.map((source) => (
                  <ZidSourceItem key={source.id} source={source} />
                ))}
              </ul>
            ) : null}
            {items.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("integrations.zid.noAgents")}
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
                  <Label htmlFor={agentId}>{t("integrations.zid.agent")}</Label>
                  <Select
                    items={items}
                    value={selected}
                    onValueChange={(next) => next && setPicked(next)}
                  >
                    <SelectTrigger id={agentId}>
                      <SelectValue
                        placeholder={t("integrations.zid.agentPlaceholder")}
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
                  {t("integrations.zid.sync")}
                </Button>
              </form>
            )}
            <div>
              <ConfirmAction
                trigger={
                  <Button variant="outline" size="sm">
                    {t("integrations.zid.disconnect")}
                  </Button>
                }
                title={t("integrations.zid.disconnectTitle")}
                description={t("integrations.zid.disconnectBody")}
                confirmLabel={t("integrations.zid.disconnectConfirm")}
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

function ZidSourceItem({ source }: { source: ZidSource }) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2 ps-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <bdi dir="auto" className="truncate font-medium">
            {source.agentName}
          </bdi>
          {source.isSyncing ? (
            <Badge variant="secondary">{t("integrations.zid.syncing")}</Badge>
          ) : source.status === "failed" ? (
            <Badge variant="destructive">{t("integrations.zid.failed")}</Badge>
          ) : null}
        </span>
        <span className="text-muted-foreground text-xs">
          {source.lastSyncedAt
            ? t("integrations.zid.lastSync", {
                time: formatRelativeTime(source.lastSyncedAt, i18n.language),
              })
            : t("integrations.zid.neverSynced")}
          {source.productsCount === null
            ? null
            : ` · ${t("integrations.zid.products", { count: source.productsCount })}`}
        </span>
      </div>
    </li>
  );
}

/** Back from Zid's install page (`?zid=connected`): say so once. */
function useConnectedToast() {
  const { t } = useTranslation("dashboard");
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isBack = searchParams.get("zid") === "connected";
  const shown = useRef(false);
  useEffect(() => {
    if (!isBack || shown.current) return;
    shown.current = true;
    toast.add({
      title: t("integrations.zid.connectedToast"),
      type: "success",
    });
    router.replace(pathname, { scroll: false });
  }, [isBack, pathname, router, t]);
}
