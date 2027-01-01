"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { RetryButton } from "@workspace/ui-web/error-retry";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import { RecordRow } from "@workspace/ui-web/record-list";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import {
  ConnectReturnNotice,
  useConnectReturn,
} from "~/modules/common/connect-return-notice";
import { useAgents } from "~/modules/common/records/use-workspace-lookups";
import { Bone } from "~/modules/common/states/skeletons";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { focusList } from "~/modules/organization/lib/focus-list";

interface StoreSource {
  readonly id: string;
  readonly agentName: string;
  readonly status: string;
  readonly lastSyncedAt: string | null;
  readonly productsCount: number | null;
  readonly isSyncing: boolean;
}

interface StoreState {
  readonly configured: boolean;
  readonly connected: boolean;
  readonly connectedAt: string | null;
  readonly sources: readonly StoreSource[];
  /** Only a store that sends its orders and carts has one. */
  readonly lastEventAt?: string | null;
}

export type StoreName = "salla" | "zid";

/** What a store's API offers. `StoreConnection` draws it. */
export interface StoreApi {
  readonly load: () => Promise<StoreState>;
  readonly install: () => Promise<{ url: string }>;
  readonly sync: (agentId: string) => Promise<unknown>;
  readonly disconnect: () => Promise<unknown>;
}

interface StoreProps {
  readonly organizationId: string;
  readonly store: StoreName;
  readonly api: StoreApi;
}

/** While a sync runs, the row checks again this often. */
const SYNCING_POLL_MS = 5_000;

/**
 * One store in Settings → Integrations: connect it, then read its products
 * into an agent's knowledge, or disconnect it. Owner only, like the API.
 */
export function StoreConnection({ organizationId, store, api }: StoreProps) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    queryKey: ["integrations", organizationId, store],
    queryFn: api.load,
    refetchInterval: (current) =>
      current.state.data?.sources.some((source) => source.isSyncing)
        ? SYNCING_POLL_MS
        : false,
  });
  useConnectedToast(store);
  const connectReturn = useConnectReturn(store);
  const state = query.data;
  const needsAgent = state?.connected && state.sources.length === 0;

  // Nothing to press: the state stands beside the name, not in a line of its own.
  if (state && !state.configured) {
    return (
      <RecordRow
        data-store={store}
        className="max-md:grid-cols-1 max-md:py-4 md:py-3"
      >
        <div className="col-span-full min-w-0">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="font-medium">{t(`integrations.${store}.title`)}</h2>
            <StatusDot className="text-muted-foreground shrink-0 max-md:text-xs">
              {t(`integrations.${store}.unconfigured`)}
            </StatusDot>
          </div>
          <p className="text-muted-foreground text-pretty">
            {t(`integrations.${store}.description`)}
          </p>
        </div>
      </RecordRow>
    );
  }

  return (
    <RecordRow
      data-store={store}
      className="max-md:grid-cols-1 max-md:gap-y-3 max-md:py-4 md:py-3"
    >
      <div className="min-w-0">
        <h2 className="font-medium">{t(`integrations.${store}.title`)}</h2>
        <p className="text-muted-foreground text-pretty">
          {needsAgent
            ? t("integrations.storeNext")
            : t(`integrations.${store}.description`)}
        </p>
        {state?.connected ? null : (
          <ConnectReturnNotice outcome={connectReturn} />
        )}
      </div>
      <div className="flex min-h-9 items-center gap-4 max-md:justify-between md:justify-end">
        {state ? (
          <StoreStatus
            organizationId={organizationId}
            store={store}
            api={api}
            state={state}
          />
        ) : query.isError ? (
          <div role="alert" className="contents">
            <StatusDot tone="danger">
              {t("integrations.storeLoadError")}
            </StatusDot>
            <RetryButton
              label={t("records.retry")}
              onRetry={() => query.refetch()}
            />
          </div>
        ) : (
          <Bone className="h-9 w-28 rounded-md max-md:h-11" />
        )}
      </div>
    </RecordRow>
  );
}

function StoreStatus({
  state,
  ...props
}: StoreProps & { readonly state: StoreState }) {
  const { t } = useTranslation("dashboard");
  const { store, api } = props;
  const router = useRouter();
  const connectReturn = useConnectReturn(store);
  const install = useMutation({
    mutationFn: api.install,
    onSuccess: ({ url }) => router.push(url),
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  if (!state.connected) {
    // It stays busy until the store's own page has taken over.
    const isLeaving = install.isPending || install.isSuccess;
    return (
      <Button
        variant="outline"
        disabled={isLeaving}
        className="max-md:w-full"
        onClick={() => install.mutate()}
      >
        {isLeaving ? <Spinner /> : null}
        {t(
          connectReturn
            ? "connectReturn.retry"
            : `integrations.${store}.connect`,
        )}
      </Button>
    );
  }
  return (
    <>
      <SyncState
        store={store}
        sources={state.sources}
        otherwise={
          <StatusDot tone="success">
            {t(`integrations.${store}.connected`)}
          </StatusDot>
        }
      />
      <ManageStore {...props} state={state} />
    </>
  );
}

/** Work in progress first, then what went wrong, else the last word. */
function SyncState({
  store,
  sources,
  otherwise = null,
}: {
  store: StoreName;
  sources: readonly Pick<StoreSource, "isSyncing" | "status">[];
  otherwise?: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  if (sources.some((source) => source.isSyncing)) {
    return (
      <span className="text-muted-foreground inline-flex items-center gap-1.5 text-sm">
        <Spinner aria-hidden className="size-3.5" />
        {t(`integrations.${store}.syncing`)}
      </span>
    );
  }
  if (sources.some((source) => source.status === "failed")) {
    return (
      <StatusDot tone="danger">{t(`integrations.${store}.failed`)}</StatusDot>
    );
  }
  return otherwise;
}

function ManageStore({
  organizationId,
  store,
  api,
  state,
}: StoreProps & { readonly state: StoreState }) {
  const { t, i18n } = useTranslation(["dashboard", "common"]);
  const popup = useRef<HTMLDivElement>(null);
  const ago = (time: string) => formatRelativeTime(time, i18n.language);
  return (
    <Sheet>
      <SheetTrigger
        render={
          <Button
            variant="outline"
            aria-label={`${t("common:manage")}: ${t(`integrations.${store}.title`)}`}
          />
        }
      >
        {t("common:manage")}
      </SheetTrigger>
      <SheetContent ref={popup} size="md" initialFocus={popup}>
        <SheetHeader>
          <SheetTitle className="text-base font-semibold sm:py-1">
            {t(`integrations.${store}.title`)}
          </SheetTitle>
        </SheetHeader>
        <SheetBody className="gap-8 pb-6">
          <div className="text-muted-foreground flex flex-col gap-1">
            {state.connectedAt ? (
              <p>
                {t(`integrations.${store}.connectedSince`, {
                  time: ago(state.connectedAt),
                })}
              </p>
            ) : null}
            {store === "salla" ? (
              <p>
                {state.lastEventAt
                  ? t("integrations.salla.lastEvent", {
                      time: ago(state.lastEventAt),
                    })
                  : t("integrations.salla.noEvents")}
              </p>
            ) : null}
          </div>
          {state.sources.length > 0 ? (
            <section className="flex flex-col gap-1">
              <h3 className="font-medium">
                {t(`integrations.${store}.sources`)}
              </h3>
              <ul className="divide-border divide-y">
                {state.sources.map((source) => (
                  <SourceRow key={source.id} store={store} source={source} />
                ))}
              </ul>
            </section>
          ) : null}
          <SyncForm organizationId={organizationId} store={store} api={api} />
          <Disconnect organizationId={organizationId} store={store} api={api} />
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function SourceRow({
  store,
  source,
}: {
  store: StoreName;
  source: StoreSource;
}) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <li className="flex min-h-14 items-center justify-between gap-4 py-2.5">
      <div className="min-w-0 wrap-anywhere">
        <bdi>{source.agentName}</bdi>
        <p className="text-muted-foreground">
          {source.productsCount === null
            ? null
            : `${t(`integrations.${store}.products`, { count: source.productsCount })} · `}
          {source.lastSyncedAt
            ? t(`integrations.${store}.lastSync`, {
                time: formatRelativeTime(source.lastSyncedAt, i18n.language),
              })
            : t(`integrations.${store}.neverSynced`)}
        </p>
      </div>
      <div className="shrink-0">
        <SyncState store={store} sources={[source]} />
      </div>
    </li>
  );
}

/** Reads the store's products into the agent people choose. */
function SyncForm({ organizationId, store, api }: StoreProps) {
  const { t } = useTranslation("dashboard");
  const id = useId();
  const refresh = useRefreshStore(organizationId, store);
  const { agents, isPending } = useAgents(organizationId);
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? agents[0]?.id ?? null;
  const items = agents.map(({ id: value, name }) => ({ value, label: name }));
  const sync = useMutation({
    mutationFn: api.sync,
    onSuccess: () => {
      toast.add({
        title: t(`integrations.${store}.syncQueued`),
        type: "success",
      });
      void refresh();
    },
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });

  if (!isPending && items.length === 0) {
    return (
      <p className="text-muted-foreground">
        {t(`integrations.${store}.noAgents`)}
      </p>
    );
  }
  return (
    <form
      className="flex items-end gap-2 max-sm:flex-col max-sm:items-stretch"
      onSubmit={(event) => {
        event.preventDefault();
        if (selected) sync.mutate(selected);
      }}
    >
      <Field className="min-w-0 flex-1">
        <FieldLabel htmlFor={id}>{t(`integrations.${store}.agent`)}</FieldLabel>
        <Select
          items={items}
          value={selected}
          onValueChange={(next) => next && setPicked(next)}
        >
          <SelectTrigger id={id} className="w-full">
            <SelectValue
              placeholder={t(`integrations.${store}.agentPlaceholder`)}
            />
          </SelectTrigger>
          <SelectContent align="start">
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <bdi>{item.label}</bdi>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Button type="submit" disabled={!selected || sync.isPending}>
        {sync.isPending ? <Spinner /> : null}
        {t(`integrations.${store}.sync`)}
      </Button>
    </form>
  );
}

function Disconnect({ organizationId, store, api }: StoreProps) {
  const { t } = useTranslation("dashboard");
  const refresh = useRefreshStore(organizationId, store);
  const [isOpen, setIsOpen] = useState(false);
  const disconnect = useMutation({
    mutationFn: api.disconnect,
    // Said in the question itself, which stays open.
    onError: () => undefined,
    onSuccess: async () => {
      toast.add({
        title: t(`integrations.${store}.disconnected`),
        type: "success",
      });
      // The row has no Manage button any more, and the sheet goes with it.
      await refresh();
      focusList();
    },
  });
  return (
    <div className="border-t pt-5">
      <ConfirmDialog
        open={isOpen}
        onOpenChange={(next) => {
          setIsOpen(next);
          if (!next) disconnect.reset();
        }}
        trigger={
          <Button
            type="button"
            variant="destructive-outline"
            className="max-sm:w-full"
          >
            {t(`integrations.${store}.disconnect`)}
          </Button>
        }
        title={t(`integrations.${store}.disconnectTitle`)}
        description={t(`integrations.${store}.disconnectBody`)}
        confirmLabel={t(`integrations.${store}.disconnectConfirm`)}
        destructive
        keepOpen
        pending={disconnect.isPending}
        error={disconnect.isError ? t("integrations.error") : null}
        onConfirm={() => disconnect.mutate()}
      />
    </div>
  );
}

function useRefreshStore(organizationId: string, store: StoreName) {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: ["integrations", organizationId, store],
    });
}

/** Back from the store's install page (`?salla=connected`): say so once. */
function useConnectedToast(store: StoreName) {
  const { t } = useTranslation("dashboard");
  const router = useRouter();
  const pathname = usePathname();
  const isBack = useSearchParams().get(store) === "connected";
  const shown = useRef(false);
  useEffect(() => {
    if (!isBack || shown.current) return;
    shown.current = true;
    toast.add({
      title: t(`integrations.${store}.connectedToast`),
      type: "success",
    });
    // Without a tab the page opens on the API keys.
    router.replace(`${pathname}?tab=stores`, { scroll: false });
  }, [isBack, pathname, router, store, t]);
}
