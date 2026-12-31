"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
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
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";

import { openGooglePicker } from "../lib/google-picker";
import { sourcesKey } from "../lib/knowledge-api";

/** The knowledge connectors (issue #513), as the API names them. */
export const CONNECTORS = ["notion", "googleDrive"] as const;
export type Connector = (typeof CONNECTORS)[number];

/** The `?<flag>=connected` the OAuth callback adds on the way back. */
const RETURN_FLAG: Record<Connector, string> = {
  notion: "notion",
  googleDrive: "google_drive",
};

const SCHEDULES = ["manual", "daily", "weekly"] as const;

/** Items one import request takes (the API's limit). */
export const MAX_ITEMS_PER_IMPORT = 20;
type Schedule = (typeof SCHEDULES)[number];

/** One page or file the owner can pick. */
export interface ConnectorItem {
  id: string;
  name: string;
  isFolder: boolean;
}

interface ImportOutcome {
  results: { status: string }[];
  /** Folder files left for a later import (over the per-import limit). */
  skipped: number;
}

/** A connector picked in its own UI (Google Picker) lists nothing. */
const noItems = async (): Promise<ConnectorItem[]> => [];

const notionRoute = () => api.organizations[":id"].integrations.notion;
const driveRoute = () => api.organizations[":id"].integrations["google-drive"];

/**
 * Status, list, import and disconnect, per connector. A connector whose
 * flag is off reports `available: false` (its card is not shown) and
 * answers 404 on every other route.
 */
function connectorApi(connector: Connector, orgId: string) {
  const param = { id: orgId };
  if (connector === "notion") {
    return {
      status: async () => ({
        ...(await unwrap(notionRoute().$get({ param }))),
        needsReconnect: false,
      }),
      authorize: (returnPath: string) =>
        unwrap(notionRoute().authorize.$post({ param, json: { returnPath } })),
      list: async (): Promise<ConnectorItem[]> => {
        const { pages } = await unwrap(notionRoute().pages.$get({ param }));
        return pages.map((page) => ({
          id: page.id,
          name: page.title,
          isFolder: false,
        }));
      },
      pick: null,
      import: async (input: {
        agentId: string;
        ids: string[];
        syncSchedule: Schedule;
      }): Promise<ImportOutcome> => {
        const { results } = await unwrap(
          notionRoute().import.$post({
            param,
            json: {
              agentId: input.agentId,
              pageIds: input.ids,
              syncSchedule: input.syncSchedule,
            },
          }),
        );
        return { results, skipped: 0 };
      },
      disconnect: () => unwrap(notionRoute().$delete({ param })),
    };
  }
  return {
    status: () => unwrap(driveRoute().$get({ param })),
    authorize: (returnPath: string) =>
      unwrap(driveRoute().authorize.$post({ param, json: { returnPath } })),
    list: null,
    /** Google Picker (issue #822): `drive.file` covers only what is picked. */
    pick: async (locale: string): Promise<ConnectorItem[]> =>
      openGooglePicker(await unwrap(driveRoute().picker.$post({ param })), {
        locale,
        maxItems: MAX_ITEMS_PER_IMPORT,
      }),
    import: async (input: {
      agentId: string;
      ids: string[];
      folderId?: string;
      syncSchedule: Schedule;
    }): Promise<ImportOutcome> => {
      return unwrap(
        driveRoute().import.$post({
          param,
          json: {
            agentId: input.agentId,
            fileIds: input.ids,
            folderId: input.folderId,
            syncSchedule: input.syncSchedule,
          },
        }),
      );
    },
    disconnect: () => unwrap(driveRoute().$delete({ param })),
  };
}

/**
 * Knowledge → connected sources (issue #513): connect Notion or Google
 * Drive, pick pages or files (or a Drive folder) for this agent, choose how
 * often they are read again, and disconnect, which also removes everything
 * imported from it. Shown only for connectors the workspace has switched on.
 */
export function KnowledgeConnectorsPanel({
  orgId,
  agentId,
}: {
  orgId: string;
  agentId: string;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {CONNECTORS.map((connector) => (
        <ConnectorCard
          key={connector}
          connector={connector}
          orgId={orgId}
          agentId={agentId}
        />
      ))}
    </div>
  );
}

function ConnectorCard({
  connector,
  orgId,
  agentId,
}: {
  connector: Connector;
  orgId: string;
  agentId: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const calls = connectorApi(connector, orgId);
  const queryKey = ["knowledge-connector", orgId, connector];
  const status = useQuery({
    queryKey,
    queryFn: calls.status,
    // Off (404), or not this member's to manage (403): an answer, not a
    // failure to retry.
    retry: (count, error) => !isHiddenStatus(error) && count < 2,
  });
  const [isPicking, setIsPicking] = useState(false);
  /** Chosen in Google Picker, before the import dialog opens. */
  const [chosen, setChosen] = useState<ConnectorItem[]>([]);
  useConnectedToast(connector);
  const connectReturn = useConnectReturn(RETURN_FLAG[connector]);
  const keyPrefix = `agents.sources.connectors.${connector}` as const;

  const connect = useMutation({
    mutationFn: () => calls.authorize(stripLocale(pathname)),
    onSuccess: ({ url }) => router.push(url),
    onError: (error) => toast.add({ title: t(errorKey(error)), type: "error" }),
  });
  // Google Picker opens on its own, not over the (modal) import dialog.
  const pickItems = calls.pick;
  const choose = useMutation({
    mutationFn: async () => (pickItems ? pickItems(i18n.language) : []),
    onSuccess: (items) => {
      if (items.length === 0) return;
      setChosen(items);
      setIsPicking(true);
    },
    onError: (error) => toast.add({ title: t(errorKey(error)), type: "error" }),
  });
  const disconnect = useMutation({
    mutationFn: calls.disconnect,
    onSuccess: () => {
      toast.add({
        title: t("agents.sources.connectors.disconnected"),
        type: "success",
      });
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
    },
    onError: (error) => toast.add({ title: t(errorKey(error)), type: "error" }),
  });

  // Off on this deployment (`available: false`), or not this member's (403).
  if (status.data?.available === false || isHiddenStatus(status.error)) {
    return null;
  }

  return (
    <section
      aria-labelledby={`${connector}-connector-title`}
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h3
            id={`${connector}-connector-title`}
            className="flex items-center gap-2 font-medium"
          >
            {connector === "notion" ? (
              <Icons.BookOpen aria-hidden="true" />
            ) : (
              <Icons.FileText aria-hidden="true" />
            )}
            {t(`${keyPrefix}.title`)}
            {status.data?.isConnected ? (
              <Badge variant="success">
                {t("agents.sources.connectors.connected")}
              </Badge>
            ) : null}
          </h3>
          <p className="text-muted-foreground text-sm">
            {t(`${keyPrefix}.description`)}
          </p>
        </div>
      </div>
      <ConnectReturnNotice outcome={connectReturn} />
      {status.isPending ? (
        <Skeleton className="h-9 w-40" />
      ) : status.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-destructive text-sm">
            {t("agents.sources.connectors.loadError")}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void status.refetch()}
          >
            {t("agents.retry")}
          </Button>
        </div>
      ) : status.data.isConnected ? (
        <div className="flex flex-wrap gap-2">
          {status.data.needsReconnect ? (
            <>
              {/* A drive.readonly grant (before #822): it keeps syncing,
                  but files are now chosen in Google Picker. */}
              <p className="text-muted-foreground w-full text-sm" role="note">
                {t("agents.sources.connectors.googleDrive.reconnectNotice")}
              </p>
              <Button
                size="sm"
                disabled={connect.isPending}
                onClick={() => connect.mutate()}
              >
                {connect.isPending ? (
                  <Spinner aria-hidden />
                ) : (
                  <Icons.Plug aria-hidden="true" />
                )}
                {t("agents.sources.connectors.googleDrive.reconnect")}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              disabled={choose.isPending}
              onClick={() => (pickItems ? choose.mutate() : setIsPicking(true))}
            >
              {choose.isPending ? (
                <Spinner aria-hidden />
              ) : (
                <Icons.Plus aria-hidden="true" />
              )}
              {t(`${keyPrefix}.choose`)}
            </Button>
          )}
          <ConfirmAction
            trigger={
              <Button
                variant="outline"
                size="sm"
                disabled={disconnect.isPending}
              >
                {disconnect.isPending ? <Spinner aria-hidden /> : null}
                {t("agents.sources.connectors.disconnect")}
              </Button>
            }
            title={t("agents.sources.connectors.disconnectTitle", {
              name: t(`${keyPrefix}.title`),
            })}
            description={t("agents.sources.connectors.disconnectDescription")}
            confirmLabel={t("agents.sources.connectors.disconnect")}
            destructive
            pending={disconnect.isPending}
            onConfirm={() => disconnect.mutate()}
          />
        </div>
      ) : (
        <div>
          <Button
            size="sm"
            disabled={connect.isPending}
            onClick={() => connect.mutate()}
          >
            {connect.isPending ? (
              <Spinner aria-hidden />
            ) : (
              <Icons.Plug aria-hidden="true" />
            )}
            {t(connectReturn ? "connectReturn.retry" : `${keyPrefix}.connect`)}
          </Button>
        </div>
      )}
      {isPicking ? (
        <ConnectorPicker
          connector={connector}
          orgId={orgId}
          agentId={agentId}
          chosen={chosen}
          onClose={() => setIsPicking(false)}
        />
      ) : null}
    </section>
  );
}

/** Lists the connector's pages or files; imports the ones picked. */
function ConnectorPicker({
  connector,
  orgId,
  agentId,
  chosen,
  onClose,
}: {
  connector: Connector;
  orgId: string;
  agentId: string;
  /** Items already chosen in Google Picker (Drive); files start ticked. */
  chosen: readonly ConnectorItem[];
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const calls = connectorApi(connector, orgId);
  const scheduleId = useId();
  const keyPrefix = `agents.sources.connectors.${connector}` as const;
  const items = useQuery({
    queryKey: ["knowledge-connector-items", orgId, connector],
    queryFn: calls.list ?? noItems,
    enabled: calls.list !== null,
    retry: false,
  });
  const isPicker = calls.pick !== null;
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        chosen
          .filter((item) => !item.isFolder)
          .slice(0, MAX_ITEMS_PER_IMPORT)
          .map((item) => item.id),
      ),
  );
  const rows = isPicker ? chosen : (items.data ?? []);
  const [schedule, setSchedule] = useState<Schedule>("manual");

  const runImport = useMutation({
    mutationFn: (input: { ids: string[]; folderId?: string }) =>
      calls.import({ agentId, syncSchedule: schedule, ...input }),
    onSuccess: ({ results, skipped }) => {
      const queued = results.filter((r) => r.status === "queued").length;
      const failed = results.filter((r) => r.status === "failed").length;
      toast.add({
        title:
          failed > 0
            ? t("agents.sources.connectors.importPartial", { queued, failed })
            : t("agents.sources.connectors.importQueued", { count: queued }),
        // A large folder: the rest come with the next "Import folder".
        ...(skipped > 0
          ? {
              description: t("agents.sources.connectors.importMore", {
                count: skipped,
              }),
            }
          : {}),
        type: failed > 0 || skipped > 0 ? "warning" : "success",
      });
      void queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
      onClose();
    },
    onError: (error) => toast.add({ title: t(errorKey(error)), type: "error" }),
  });

  const toggle = (id: string, isChecked: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (isChecked) next.add(id);
      else next.delete(id);
      return next;
    });

  const scheduleItems = SCHEDULES.map((value) => ({
    value,
    label: t(`agents.sources.schedule.${value}`),
  }));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(`${keyPrefix}.pickTitle`)}</DialogTitle>
          <DialogDescription>
            {t(`${keyPrefix}.pickDescription`)}
          </DialogDescription>
        </DialogHeader>
        {!isPicker && items.isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : !isPicker && items.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {t(errorKey(items.error))}
          </p>
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t(`${keyPrefix}.empty`)}
          </p>
        ) : (
          <ul
            className="flex max-h-80 flex-col gap-1 overflow-y-auto"
            aria-label={t(`${keyPrefix}.pickTitle`)}
          >
            {rows.map((item) => (
              <li
                key={item.id}
                className="hover:bg-muted flex min-h-10 items-center justify-between gap-2 rounded-md px-2"
              >
                {item.isFolder ? (
                  <>
                    <span className="flex min-w-0 items-center gap-2 text-sm">
                      <Badge variant="outline">
                        {t("agents.sources.connectors.folder")}
                      </Badge>
                      <bdi dir="auto" className="truncate">
                        {item.name}
                      </bdi>
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={runImport.isPending}
                      onClick={() =>
                        runImport.mutate({ ids: [], folderId: item.id })
                      }
                    >
                      {t("agents.sources.connectors.importFolder")}
                    </Button>
                  </>
                ) : (
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      checked={picked.has(item.id)}
                      disabled={
                        !picked.has(item.id) &&
                        picked.size >= MAX_ITEMS_PER_IMPORT
                      }
                      onCheckedChange={(checked) => toggle(item.id, checked)}
                    />
                    <bdi dir="auto" className="truncate">
                      {item.name}
                    </bdi>
                  </label>
                )}
              </li>
            ))}
          </ul>
        )}
        {picked.size >= MAX_ITEMS_PER_IMPORT ? (
          <p className="text-muted-foreground text-sm" role="status">
            {t("agents.sources.connectors.limit", {
              count: MAX_ITEMS_PER_IMPORT,
            })}
          </p>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={scheduleId}>
            {t("agents.sources.schedule.label")}
          </Label>
          <Select
            items={scheduleItems}
            value={schedule}
            onValueChange={(next) => next && setSchedule(next)}
          >
            <SelectTrigger id={scheduleId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              {scheduleItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("agents.sources.delete.cancel")}
          </Button>
          <Button
            disabled={picked.size === 0 || runImport.isPending}
            onClick={() => runImport.mutate({ ids: [...picked] })}
          >
            {runImport.isPending ? <Spinner aria-hidden /> : null}
            {t("agents.sources.connectors.import", { count: picked.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A toast when the OAuth callback brings the owner back connected. */
function useConnectedToast(connector: Connector) {
  const { t } = useTranslation("dashboard");
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isBack = searchParams.get(RETURN_FLAG[connector]) === "connected";
  const shown = useRef(false);
  useEffect(() => {
    if (!isBack || shown.current) return;
    shown.current = true;
    toast.add({
      title: t(`agents.sources.connectors.${connector}.connectedToast`),
      type: "success",
    });
    // Only the flag goes; anything else on the URL stays.
    const rest = new URLSearchParams(searchParams.toString());
    rest.delete(RETURN_FLAG[connector]);
    const query = rest.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [connector, isBack, pathname, router, searchParams, t]);
}

/** The API's error code as a message key the owner can act on. */
export function errorKey(
  error: unknown,
):
  | "agents.sources.connectors.errors.notYours"
  | "agents.sources.connectors.errors.unconfigured"
  | "agents.sources.connectors.errors.reconnect"
  | "agents.sources.connectors.errors.plan"
  | "agents.sources.connectors.errors.generic" {
  if (!(error instanceof RecordsApiError)) {
    return "agents.sources.connectors.errors.generic";
  }
  if (error.code === "google_drive.not_connecting_user") {
    return "agents.sources.connectors.errors.notYours";
  }
  if (error.code === "google_drive.reconnect_required") {
    return "agents.sources.connectors.errors.reconnect";
  }
  if (error.code?.endsWith(".unconfigured")) {
    return "agents.sources.connectors.errors.unconfigured";
  }
  if (
    error.code?.endsWith(".unauthorized") ||
    error.code?.endsWith(".not_connected")
  ) {
    return "agents.sources.connectors.errors.reconnect";
  }
  if (error.status === 402 || error.status === 403) {
    return "agents.sources.connectors.errors.plan";
  }
  return "agents.sources.connectors.errors.generic";
}

/** The dashboard paths the API takes back (`connectorReturnPathSchema`). */
const RETURN_PATH = /^\/dashboard(\/[A-Za-z0-9_-]+)*$/;

/**
 * `/ar/dashboard/...` → `/dashboard/...`: the API keeps dashboard paths.
 * A path it would refuse (an encoded or unusual segment) falls back to the
 * dashboard, so connecting still works.
 */
export function stripLocale(pathname: string): string {
  const index = pathname.indexOf("/dashboard");
  const path = index >= 0 ? pathname.slice(index) : "/dashboard";
  return RETURN_PATH.test(path) ? path : "/dashboard";
}

/** The connector is off (404) or not this member's to manage (403). */
function isHiddenStatus(error: unknown): boolean {
  return (
    error instanceof RecordsApiError &&
    (error.status === 404 || error.status === 403)
  );
}
