"use client";

import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { RetryButton } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import {
  ConnectReturnNotice,
  useConnectReturn,
} from "~/modules/common/connect-return-notice";
import { RowMenu } from "~/modules/common/records/row-menu";
import { Bone } from "~/modules/common/states/skeletons";
import { neverLoaded } from "~/modules/inbox/lib/api";

import { sourcesKey } from "../lib/knowledge-api";
import {
  connectorApi,
  CONNECTORS,
  connectorStatusQuery,
  errorKey,
  isHiddenStatus,
  RETURN_FLAG,
  stripLocale,
} from "../lib/knowledge-connectors";

import type { Connector } from "../lib/knowledge-connectors";

const APP_ICONS = {
  notion: <Icons.BookOpen />,
  googleDrive: <Icons.FileText />,
  stores: <Icons.Store />,
} as const;

/** A retry as low as the other buttons of these rows. */
const SMALL = "h-8 px-3";

interface ChooseProps {
  /** Opens what the app holds, to pick from. */
  onChoose: (connector: Connector) => void;
  /** Its own window (Google Picker) is being opened. */
  choosing: Connector | null;
}

/** Every app of this deployment that this person may manage, with its status. */
function useConnectors(orgId: string) {
  const statuses = useQueries({
    queries: CONNECTORS.map((connector) =>
      connectorStatusQuery(orgId, connector),
    ),
  });
  return CONNECTORS.flatMap((connector, index) => {
    const status = statuses[index];
    // Off on this deployment, or not this member's (403): not shown at all.
    return !status ||
      status.data?.available === false ||
      isHiddenStatus(status.error)
      ? []
      : [{ connector, status }];
  });
}

/**
 * The Apps part of "Add sources" (issue #513): connect Notion or Google
 * Drive, or choose more from one that is connected. A store is connected in
 * Integrations and brings its products by itself.
 */
export function ConnectorAddRows({
  orgId,
  integrationsHref,
  onChoose,
  choosing,
}: ChooseProps & {
  orgId: string;
  /** Whoever may add a source may open Integrations too. */
  integrationsHref: string;
}) {
  const { t } = useTranslation("dashboard");
  const connectors = useConnectors(orgId);

  return (
    <ul className="flex flex-col">
      {connectors.map(({ connector, status }) => (
        <AppRow
          key={connector}
          icon={APP_ICONS[connector]}
          name={t(`agents.sources.connectors.${connector}.title`)}
          state={neverLoaded(status) ? undefined : status.data}
          description={
            neverLoaded(status)
              ? t("agents.sources.connectors.loadError")
              : status.data?.needsReconnect
                ? t("agents.sources.connectors.googleDrive.reconnectNotice")
                : t(`agents.sources.connectors.${connector}.description`)
          }
          notice={
            status.data &&
            (!status.data.isConnected || status.data.needsReconnect) ? (
              <ConnectorReturn connector={connector} />
            ) : null
          }
        >
          {neverLoaded(status) ? (
            <RetryButton
              label={t("records.retry")}
              onRetry={() => status.refetch()}
              className={SMALL}
            />
          ) : !status.data ? (
            <Bone className="h-8 w-24 rounded-md max-md:h-11" />
          ) : status.data.isConnected && !status.data.needsReconnect ? (
            <ChooseButton
              connector={connector}
              onChoose={onChoose}
              choosing={choosing}
            />
          ) : (
            <ConnectButton
              orgId={orgId}
              connector={connector}
              isReconnect={status.data.isConnected}
            />
          )}
        </AppRow>
      ))}
      <AppRow
        icon={APP_ICONS.stores}
        name={t("agents.sources.apps.stores")}
        description={t("agents.sources.apps.storesHint")}
      >
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link href={integrationsHref} />}
        >
          {t("agents.sources.apps.openIntegrations")}
        </Button>
      </AppRow>
    </ul>
  );
}

/**
 * The apps this agent already learns from, under the sources: choose more,
 * reconnect, or disconnect, which removes everything imported from it. An app
 * that is not connected is offered in "Add sources" instead.
 */
export function ConnectedApps({
  orgId,
  agentId,
  onChoose,
  choosing,
}: ChooseProps & { orgId: string; agentId: string }) {
  const { t } = useTranslation("dashboard");
  const connectors = useConnectors(orgId).filter(
    ({ status }) => neverLoaded(status) || status.data?.isConnected,
  );
  if (connectors.length === 0) return null;

  return (
    <section
      aria-labelledby="connected-apps-title"
      className="flex flex-col gap-2 pt-4"
    >
      <h3 id="connected-apps-title" className="text-sm font-semibold">
        {t("agents.sources.apps.title")}
      </h3>
      <ul className="bg-card flex flex-col rounded-xl border px-4">
        {connectors.map(({ connector, status }) => (
          <AppRow
            key={connector}
            icon={APP_ICONS[connector]}
            name={t(`agents.sources.connectors.${connector}.title`)}
            state={neverLoaded(status) ? undefined : status.data}
            description={
              neverLoaded(status)
                ? t("agents.sources.connectors.loadError")
                : status.data?.needsReconnect
                  ? // A drive.readonly grant (before #822): it keeps syncing,
                    // but files are now chosen in Google Picker.
                    t("agents.sources.connectors.googleDrive.reconnectNotice")
                  : undefined
            }
          >
            {neverLoaded(status) ? (
              <RetryButton
                label={t("records.retry")}
                onRetry={() => status.refetch()}
                className={SMALL}
              />
            ) : (
              <>
                {status.data?.needsReconnect ? (
                  <ConnectButton
                    orgId={orgId}
                    connector={connector}
                    isReconnect
                  />
                ) : (
                  <ChooseButton
                    connector={connector}
                    onChoose={onChoose}
                    choosing={choosing}
                  />
                )}
                <Disconnect
                  orgId={orgId}
                  agentId={agentId}
                  connector={connector}
                />
              </>
            )}
          </AppRow>
        ))}
      </ul>
    </section>
  );
}

/** One app on one line; on a phone a long sentence sends its button below. */
function AppRow({
  icon,
  name,
  state,
  description,
  notice,
  children,
}: {
  icon: React.ReactNode;
  name: string;
  /** Left out while nobody knows it. */
  state?: ConnectionState;
  description?: string;
  notice?: React.ReactNode;
  children: React.ReactNode;
}) {
  // Only its state under the name: the button always fits beside it.
  const isShort = !description;
  return (
    <li className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm not-last:border-b">
      <div
        className={cn(
          "flex flex-1 items-start gap-3",
          isShort ? "min-w-0" : "min-w-48",
        )}
      >
        <span
          aria-hidden
          className="text-muted-foreground flex h-5 shrink-0 items-center [&_svg]:size-4"
        >
          {icon}
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="font-medium">{name}</p>
          {state ? <AppState state={state} /> : null}
          {description ? (
            <p className="text-muted-foreground text-[0.8125rem]">
              {description}
            </p>
          ) : null}
          {notice}
        </div>
      </div>
      <div
        className={cn(
          "flex shrink-0 items-center gap-1 has-[[aria-haspopup=menu]]:-me-2",
          !isShort && "max-sm:not-first:ms-7",
        )}
      >
        {children}
      </div>
    </li>
  );
}

interface ConnectionState {
  readonly isConnected: boolean;
  readonly needsReconnect?: boolean;
}

function AppState({ state }: { state: ConnectionState }) {
  const { t } = useTranslation("dashboard");
  const [tone, label] = !state.isConnected
    ? (["neutral", t("agents.sources.connectors.notConnected")] as const)
    : state.needsReconnect
      ? (["warning", t("agents.sources.connectors.needsReconnect")] as const)
      : (["success", t("agents.sources.connectors.connected")] as const);
  return (
    <StatusDot tone={tone} className="text-[0.8125rem]">
      {label}
    </StatusDot>
  );
}

/** Said when the last connect of this app ended without a connection. */
function ConnectorReturn({ connector }: { connector: Connector }) {
  return (
    <ConnectReturnNotice outcome={useConnectReturn(RETURN_FLAG[connector])} />
  );
}

function ConnectButton({
  orgId,
  connector,
  isReconnect,
}: {
  orgId: string;
  connector: Connector;
  isReconnect: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const router = useRouter();
  const pathname = usePathname();
  const connectReturn = useConnectReturn(RETURN_FLAG[connector]);
  const connect = useMutation({
    mutationFn: () =>
      connectorApi(connector, orgId).authorize(stripLocale(pathname)),
    onSuccess: ({ url }) => router.push(url),
    onError: (error) => toast.add({ title: t(errorKey(error)), type: "error" }),
  });

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={connect.isPending}
      aria-label={
        isReconnect || connectReturn
          ? undefined
          : t(`agents.sources.connectors.${connector}.connect`)
      }
      onClick={() => connect.mutate()}
    >
      {connect.isPending ? <Spinner aria-hidden /> : null}
      {connectReturn
        ? t("connectReturn.retry")
        : isReconnect
          ? t("agents.sources.connectors.googleDrive.reconnect")
          : t("agents.sources.apps.connect")}
    </Button>
  );
}

function ChooseButton({
  connector,
  onChoose,
  choosing,
}: ChooseProps & { connector: Connector }) {
  const { t } = useTranslation("dashboard");
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={choosing !== null}
      onClick={() => onChoose(connector)}
    >
      {choosing === connector ? <Spinner aria-hidden /> : null}
      {t(`agents.sources.connectors.${connector}.choose`)}
    </Button>
  );
}

function Disconnect({
  orgId,
  agentId,
  connector,
}: {
  orgId: string;
  agentId: string;
  connector: Connector;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const [isAsking, setIsAsking] = useState(false);
  const name = t(`agents.sources.connectors.${connector}.title`);
  const disconnect = useMutation({
    mutationFn: () => connectorApi(connector, orgId).disconnect(),
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: () => {
      toast.add({
        title: t("agents.sources.connectors.disconnected"),
        type: "success",
      });
      setIsAsking(false);
      void queryClient.invalidateQueries({
        queryKey: connectorStatusQuery(orgId, connector).queryKey,
      });
      void queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
    },
  });

  return (
    <>
      <RowMenu name={name}>
        <DropdownMenuItem
          variant="destructive"
          onClick={() => {
            disconnect.reset();
            setIsAsking(true);
          }}
        >
          <Icons.Plug aria-hidden />
          {t("agents.sources.connectors.disconnect")}
        </DropdownMenuItem>
      </RowMenu>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={t("agents.sources.connectors.disconnectTitle", { name })}
        description={t("agents.sources.connectors.disconnectDescription")}
        confirmLabel={t("agents.sources.connectors.disconnect")}
        destructive
        keepOpen
        pending={disconnect.isPending}
        error={disconnect.isError ? t(errorKey(disconnect.error)) : null}
        onConfirm={() => disconnect.mutate()}
      />
    </>
  );
}

/**
 * Back from connecting an app: says so once, takes the flag off the address,
 * and opens the Apps part, where its pages or files are chosen next. A connect
 * that was cancelled or failed (#1079) opens it too: its row says what happened.
 */
export function useConnectedToast() {
  const { t } = useTranslation("dashboard");
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const connected = CONNECTORS.find(
    (connector) => searchParams.get(RETURN_FLAG[connector]) === "connected",
  );
  const isUnfinished = CONNECTORS.some((connector) =>
    ["cancelled", "failed"].includes(
      searchParams.get(RETURN_FLAG[connector]) ?? "",
    ),
  );
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current || (!connected && !isUnfinished)) return;
    shown.current = true;
    const rest = new URLSearchParams(searchParams.toString());
    if (!rest.has("add")) rest.set("add", "apps");
    if (!connected) {
      router.replace(`${pathname}?${rest.toString()}`, { scroll: false });
      return;
    }
    toast.add({
      title: t(`agents.sources.connectors.${connected}.connectedToast`),
      type: "success",
    });
    // Only the flag goes; anything else on the address stays.
    rest.delete(RETURN_FLAG[connected]);
    router.replace(`${pathname}?${rest.toString()}`, { scroll: false });
  }, [connected, isUnfinished, pathname, router, searchParams, t]);
}
