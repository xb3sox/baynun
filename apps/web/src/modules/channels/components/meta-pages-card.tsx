"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { useId, useState } from "react";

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
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { channels } from "../lib/api";
import {
  initiallyTicked,
  metaPageLinks,
  metaSignInOutcomeOf,
  needsReconnect,
  withoutMetaOutcome,
} from "../lib/meta-pages";
import { useChannelsErrorText } from "../lib/use-channels-error";
import { AgentNotLive } from "./agent-not-live";
import { ConfirmAction } from "./confirm-action";

import type { MetaConnectOutcome, MetaPage, MetaSelection } from "../lib/api";
import type { AgentOption } from "./agent-not-live";

type Platform = "messenger" | "instagram";

/**
 * Messenger and Instagram (issue #107): an admin picks the answering agent
 * and signs in with Facebook, then ticks the Pages to connect here (each
 * with its Instagram professional account). The Page access never reaches
 * the browser. Until the deployment's Meta app is set up (and approved by Meta),
 * the card says so; where the simulator is on, a test Page can be added and
 * messaged without Meta.
 */
export function MetaPagesCard({
  organizationId,
  roleKnown,
  canManage,
  agents,
  agentsReady,
  nameOf,
  navigate = (url) => window.location.assign(url),
}: {
  organizationId: string;
  roleKnown: boolean;
  canManage: boolean;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  nameOf: (agentId: string) => string | undefined;
  /** Opens Meta's sign-in page (replaced in tests). */
  navigate?: (url: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    ...channels.queries.metaPages(organizationId),
    enabled: canManage,
  });
  const pages = query.data?.pages ?? [];

  return (
    <SettingsCard id="channel-metaPages" tabIndex={-1} className="scroll-mt-20">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("channels.metaPages.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("channels.metaPages.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {!roleKnown ? (
          <Skeleton className="h-20 w-full" />
        ) : !canManage ? (
          <p className="text-muted-foreground text-sm">
            {t("channels.metaPages.restrictedBody")}
          </p>
        ) : (
          <>
            <SignInOutcome organizationId={organizationId} />
            {query.data && !query.data.oauthConfigured ? (
              <Alert>
                <Icons.TriangleAlert aria-hidden="true" />
                <AlertTitle>
                  {t("channels.metaPages.unconfiguredTitle")}
                </AlertTitle>
                <AlertDescription>
                  {t("channels.metaPages.unconfiguredBody")}
                </AlertDescription>
              </Alert>
            ) : null}
            <ConnectForm
              organizationId={organizationId}
              agents={agents}
              agentsReady={agentsReady}
              oauthConfigured={query.data?.oauthConfigured === true}
              simulatorEnabled={query.data?.simulatorEnabled === true}
              navigate={navigate}
            />

            {query.isPending ? (
              <Skeleton className="h-16 w-full" aria-hidden="true" />
            ) : query.isError ? (
              <LoadErrorRow
                title={t("channels.metaPages.loadError")}
                retryLabel={t("channels.retry")}
                onRetry={() => void query.refetch()}
              />
            ) : pages.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("channels.metaPages.empty")}
              </p>
            ) : (
              <>
                <ul
                  aria-label={t("channels.metaPages.listLabel")}
                  className="flex flex-col gap-2"
                >
                  {pages.map((page) => (
                    <PageRow
                      key={page.id}
                      organizationId={organizationId}
                      page={page}
                      agentName={nameOf(page.agentId)}
                      agents={agents}
                    />
                  ))}
                </ul>
                <p className="text-muted-foreground text-xs">
                  {t("channels.metaPages.routingHint")}
                </p>
              </>
            )}
          </>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

/**
 * How the Facebook sign-in went, as the API's callback reported it: the
 * Pages to tick, or why there are none. Once the ticked Pages are
 * connected, their outcome stays until dismissed.
 */
function SignInOutcome({ organizationId }: { organizationId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [result, setResult] = useState<MetaConnectOutcome | null>(null);
  const outcome = metaSignInOutcomeOf(searchParams);

  const clearUrl = () => {
    const query = withoutMetaOutcome(searchParams.toString());
    router.replace(query ? `?${query}` : window.location.pathname, {
      scroll: false,
    });
  };

  if (result) {
    return <ConnectResult result={result} onDismiss={() => setResult(null)} />;
  }
  if (!outcome) return null;
  if (outcome.status === "select") {
    return (
      <PageSelection
        organizationId={organizationId}
        selectionId={outcome.selectionId}
        onConnected={(connected) => {
          setResult(connected);
          clearUrl();
        }}
        onClose={clearUrl}
      />
    );
  }
  return <OutcomeAlert status={outcome.status} onDismiss={clearUrl} />;
}

function OutcomeAlert({
  status,
  onDismiss,
}: {
  status: "none" | "failed" | "denied";
  onDismiss: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Alert variant={status === "failed" ? "destructive" : "default"}>
      <Icons.TriangleAlert aria-hidden="true" />
      <AlertTitle>{t(`channels.metaPages.outcome.${status}`)}</AlertTitle>
      <DismissButton onDismiss={onDismiss} />
    </Alert>
  );
}

function DismissButton({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="col-start-2 mt-2">
      <Button type="button" size="xs" variant="outline" onClick={onDismiss}>
        {t("channels.metaPages.outcome.dismiss")}
      </Button>
    </div>
  );
}

/** How connecting the ticked Pages went. */
function ConnectResult({
  result,
  onDismiss,
}: {
  result: MetaConnectOutcome;
  onDismiss: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const ok = result.status === "connected";
  const notes = [
    ["messengerOnly", result.messengerOnly],
    ["taken", result.taken],
    ["failedPages", result.failed],
  ] as const;

  return (
    <Alert variant={ok ? "default" : "destructive"} role="status">
      {ok ? (
        <Icons.BadgeCheck aria-hidden="true" />
      ) : (
        <Icons.TriangleAlert aria-hidden="true" />
      )}
      <AlertTitle>
        {ok
          ? t("channels.metaPages.outcome.connected", {
              count: result.connected + result.refreshed,
            })
          : t("channels.metaPages.outcome.nothing")}
      </AlertTitle>
      {notes.some(([, count]) => count > 0) ? (
        <AlertDescription>
          {notes.map(([key, count]) =>
            count > 0 ? (
              <p key={key}>
                {t(`channels.metaPages.outcome.${key}`, { count })}
              </p>
            ) : null,
          )}
        </AlertDescription>
      ) : null}
      <DismissButton onDismiss={onDismiss} />
    </Alert>
  );
}

/**
 * The Pages Facebook granted, to tick: the ones connected here come ticked,
 * any other one (a Page disconnected here included) waits for a tick.
 */
function PageSelection({
  organizationId,
  selectionId,
  onConnected,
  onClose,
}: {
  organizationId: string;
  selectionId: string;
  onConnected: (outcome: MetaConnectOutcome) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const query = useQuery(
    channels.queries.metaSelection(organizationId, selectionId),
  );

  if (query.isPending) {
    return <Skeleton className="h-24 w-full" aria-hidden="true" />;
  }
  if (query.isError) {
    return (
      <Alert variant="destructive">
        <Icons.TriangleAlert aria-hidden="true" />
        <AlertTitle>{t("channels.metaPages.selection.expired")}</AlertTitle>
        <DismissButton onDismiss={onClose} />
      </Alert>
    );
  }
  return (
    <SelectionForm
      organizationId={organizationId}
      selection={query.data.selection}
      onConnected={(outcome) => {
        void queryClient.invalidateQueries({
          queryKey: channels.queries.metaPages(organizationId).queryKey,
        });
        onConnected(outcome);
      }}
      onClose={onClose}
    />
  );
}

function SelectionForm({
  organizationId,
  selection,
  onConnected,
  onClose,
}: {
  organizationId: string;
  selection: MetaSelection;
  onConnected: (outcome: MetaConnectOutcome) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useChannelsErrorText();
  const id = useId();
  const [ticked, setTicked] = useState<readonly string[]>(() =>
    initiallyTicked(selection.pages),
  );
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const confirm = useMutation(channels.mutations.confirmMetaSelection);
  const discard = useMutation(channels.mutations.discardMetaSelection);

  const toggle = (pageId: string, checked: boolean) => {
    setMissing(false);
    setTicked((current) =>
      checked
        ? [...current.filter((value) => value !== pageId), pageId]
        : current.filter((value) => value !== pageId),
    );
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (ticked.length === 0) {
      setMissing(true);
      return;
    }
    setFailure(null);
    confirm.mutate(
      { organizationId, selectionId: selection.id, pageIds: [...ticked] },
      {
        onSuccess: (data) => onConnected(data.outcome),
        onError: (error) => setFailure(errorText(error)),
      },
    );
  };

  const cancel = () => {
    // Dropped at once (it would expire anyway): no Page is connected.
    discard.mutate({ organizationId, selectionId: selection.id });
    onClose();
  };

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id={`${id}-title`} className="font-semibold">
          {t("channels.metaPages.selection.title")}
        </h3>
        <p id={`${id}-hint`} className="text-muted-foreground text-sm">
          {t("channels.metaPages.selection.hint")}
        </p>
      </div>
      <ul
        aria-label={t("channels.metaPages.selection.listLabel")}
        aria-describedby={`${id}-hint`}
        className="flex flex-col gap-2"
      >
        {selection.pages.map((page) => {
          const boxId = `${id}-${page.pageId}`;
          return (
            <li key={page.pageId} className="flex items-start gap-3">
              <Checkbox
                id={boxId}
                checked={ticked.includes(page.pageId)}
                onCheckedChange={(checked) => toggle(page.pageId, checked)}
                aria-invalid={missing ? true : undefined}
              />
              <label htmlFor={boxId} className="flex flex-col gap-0.5 text-sm">
                <bdi className="font-medium">
                  {page.pageName ?? t("channels.metaPages.unnamed")}
                </bdi>
                <span className="text-muted-foreground flex flex-wrap gap-x-2">
                  {page.instagramUsername ? (
                    <bdi dir="ltr">@{page.instagramUsername}</bdi>
                  ) : null}
                  {page.connected ? (
                    <span>{t("channels.metaPages.selection.connected")}</span>
                  ) : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {missing ? (
        <p role="alert" className="text-destructive text-sm">
          {t("channels.metaPages.selection.noneTicked")}
        </p>
      ) : null}
      {failure ? (
        <p role="alert" className="text-destructive text-sm">
          {failure}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={confirm.isPending}>
          {confirm.isPending ? (
            <Spinner aria-hidden="true" />
          ) : (
            <Icons.Plug aria-hidden="true" />
          )}
          {t("channels.metaPages.selection.confirm")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={confirm.isPending}
          onClick={cancel}
        >
          {t("channels.metaPages.selection.cancel")}
        </Button>
      </div>
    </form>
  );
}

function ConnectForm({
  organizationId,
  agents,
  agentsReady,
  oauthConfigured,
  simulatorEnabled,
  navigate,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  oauthConfigured: boolean;
  simulatorEnabled: boolean;
  navigate: (url: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [agentId, setAgentId] = useState("");
  const [agentMissing, setAgentMissing] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const start = useMutation(channels.mutations.startMetaOAuth);
  const addTestPage = useMutation({
    ...channels.mutations.createMetaTestPage,
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.queries.metaPages(organizationId).queryKey,
      });
    },
  });

  const chosenAgent = (): string | null => {
    if (agentId) return agentId;
    setAgentMissing(true);
    document.getElementById("meta-page-agentId")?.focus();
    return null;
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const agent = chosenAgent();
    if (!agent) return;
    start.mutate(
      { organizationId, agentId: agent },
      {
        // Meta's dialog comes back to the API, which returns to this page.
        onSuccess: (data) => navigate(data.url),
        onError: (error) => setFormError(errorText(error)),
      },
    );
  };

  const createTestPage = () => {
    setFormError(null);
    const agent = chosenAgent();
    if (!agent) return;
    addTestPage.mutate(
      { organizationId, agentId: agent },
      {
        onSuccess: () =>
          toast.add({
            title: t("channels.metaPages.testPageAdded"),
            type: "success",
          }),
        onError: (error) => setFormError(errorText(error)),
      },
    );
  };

  const agentItems = agents.map((agent) => ({
    value: agent.id,
    label: agent.name,
  }));

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-labelledby="meta-page-form-title"
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id="meta-page-form-title" className="font-semibold">
          {t("channels.metaPages.formTitle")}
        </h3>
        <p className="text-muted-foreground text-sm">
          {t("channels.metaPages.formHint")}
        </p>
      </div>
      {formError ? (
        <p role="alert" className="text-destructive text-sm">
          {formError}
        </p>
      ) : null}
      {agentsReady && agents.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("channels.website.empty")}
        </p>
      ) : null}

      <div className="flex flex-col gap-1.5 sm:max-w-sm">
        <Label htmlFor="meta-page-agentId">{t("channels.fields.agent")}</Label>
        <Select
          items={agentItems}
          value={agentId || null}
          onValueChange={(next) => {
            setAgentId(next ?? "");
            setAgentMissing(false);
          }}
        >
          <SelectTrigger
            id="meta-page-agentId"
            aria-invalid={agentMissing ? true : undefined}
            aria-describedby={
              agentMissing ? "meta-page-agentId-error" : undefined
            }
          >
            <SelectValue placeholder={t("channels.fields.agentPlaceholder")} />
          </SelectTrigger>
          <SelectContent align="start">
            {agentItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {agentMissing ? (
          <p
            id="meta-page-agentId-error"
            role="alert"
            className="text-destructive text-xs"
          >
            {t("channels.metaPages.agentRequired")}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={!oauthConfigured || start.isPending}
        >
          {start.isPending ? (
            <Spinner aria-hidden="true" />
          ) : (
            <Icons.Plug aria-hidden="true" />
          )}
          {t("channels.metaPages.connect")}
        </Button>
        {simulatorEnabled ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={addTestPage.isPending}
            onClick={createTestPage}
          >
            {addTestPage.isPending ? (
              <Spinner aria-hidden="true" />
            ) : (
              <Icons.Plus aria-hidden="true" />
            )}
            {t("channels.metaPages.addTestPage")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function PageRow({
  organizationId,
  page,
  agentName,
  agents,
}: {
  organizationId: string;
  page: MetaPage;
  agentName: string | undefined;
  agents: readonly AgentOption[];
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const name = page.pageName ?? t("channels.metaPages.unnamed");
  const links = metaPageLinks(page);
  const reconnect = needsReconnect(page);
  const disconnect = useMutation({
    ...channels.mutations.disconnectMetaPage,
    onSuccess: async (data) => {
      toast.add(
        data.unsubscribed
          ? { title: t("channels.metaPages.disconnected"), type: "success" }
          : { title: t("channels.metaPages.unsubscribeLeft"), type: "warning" },
      );
      await queryClient.invalidateQueries({
        queryKey: channels.queries.metaPages(organizationId).queryKey,
      });
    },
    onError: (error) => {
      toast.add({ title: errorText(error), type: "error" });
    },
  });

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {links.facebook ? (
              <a
                href={links.facebook}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium break-all underline-offset-4 hover:underline"
                aria-label={t("channels.metaPages.openFacebook", { name })}
              >
                <bdi>{name}</bdi>
              </a>
            ) : (
              <bdi className="font-medium">{name}</bdi>
            )}
            {reconnect ? (
              <Badge variant="destructive">
                {t("channels.metaPages.reconnect.badge")}
              </Badge>
            ) : (
              <Badge
                variant={page.status === "connected" ? "success" : "secondary"}
              >
                {page.status === "connected"
                  ? t("channels.status.connected")
                  : t("channels.metaPages.pending")}
              </Badge>
            )}
            {page.sandbox ? (
              <Badge variant="outline">
                {t("channels.metaPages.testPage")}
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="secondary">
              <Icons.MessagesSquare aria-hidden="true" />
              {t("channels.metaPages.messenger")}
            </Badge>
            {page.instagramAccountId ? (
              <Badge variant="secondary">
                <Icons.Camera aria-hidden="true" />
                {t("channels.metaPages.instagram")}
                {page.instagramUsername ? (
                  links.instagram ? (
                    <a
                      href={links.instagram}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline-offset-4 hover:underline"
                      aria-label={t("channels.metaPages.openInstagram", {
                        username: page.instagramUsername,
                      })}
                    >
                      <bdi dir="ltr">@{page.instagramUsername}</bdi>
                    </a>
                  ) : (
                    <bdi dir="ltr">@{page.instagramUsername}</bdi>
                  )
                ) : null}
              </Badge>
            ) : null}
          </div>
          <p className="text-muted-foreground text-sm">
            {t("channels.whatsapp.routedTo")}{" "}
            <bdi>{agentName ?? t("channels.whatsapp.unknownAgent")}</bdi>
          </p>
          <AgentNotLive
            agents={agents}
            agentId={page.agentId}
            kind="messages"
          />
          {reconnect ? (
            <p className="text-destructive text-sm">
              {t("channels.metaPages.reconnect.body")}
            </p>
          ) : null}
        </div>
        <ConfirmAction
          trigger={
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disconnect.isPending}
            >
              {disconnect.isPending ? (
                <Spinner aria-hidden="true" />
              ) : (
                <Icons.Plug aria-hidden="true" />
              )}
              {t("channels.metaPages.disconnect")}
            </Button>
          }
          title={t("channels.metaPages.disconnectTitle", { name })}
          description={
            t("channels.metaPages.disconnectBody") +
            " " +
            t("channels.affected", {
              name:
                "\u2068" +
                (agentName ?? t("channels.whatsapp.unknownAgent")) +
                "\u2069",
            })
          }
          confirmLabel={t("channels.metaPages.disconnect")}
          destructive
          pending={disconnect.isPending}
          onConfirm={() =>
            disconnect.mutate({ organizationId, channelId: page.id })
          }
        />
      </div>
      {page.sandbox && page.status !== "disabled" ? (
        <TestMessageForm
          organizationId={organizationId}
          page={page}
          name={name}
        />
      ) : null}
    </li>
  );
}

/** Simulator only: a customer DM to a test Page, through the real pipeline. */
function TestMessageForm({
  organizationId,
  page,
  name,
}: {
  organizationId: string;
  page: MetaPage;
  name: string;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useChannelsErrorText();
  const id = useId();
  const [platform, setPlatform] = useState<Platform>("messenger");
  const [text, setText] = useState("");
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [reply, setReply] = useState<string | null | undefined>(undefined);
  const simulate = useMutation(channels.mutations.simulateMeta);

  const platforms: Platform[] = page.instagramAccountId
    ? ["messenger", "instagram"]
    : ["messenger"];
  const items = platforms.map((value) => ({
    value,
    label: t(`channels.metaPages.${value}`),
  }));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!text.trim()) {
      setMissing(true);
      document.getElementById(`${id}-text`)?.focus();
      return;
    }
    setFailure(null);
    simulate.mutate(
      { organizationId, channelId: page.id, platform, text },
      {
        onSuccess: (data) => {
          setReply(data.reply?.content ?? null);
          setText("");
        },
        onError: (error) => setFailure(errorText(error)),
      },
    );
  };

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label={t("channels.metaPages.test.formLabel", { name })}
      className="bg-muted/40 flex flex-col gap-3 rounded-md p-3"
    >
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-platform`}>
            {t("channels.metaPages.test.platform")}
          </Label>
          <Select
            items={items}
            value={platform}
            onValueChange={(next) =>
              setPlatform(next === "instagram" ? "instagram" : "messenger")
            }
          >
            <SelectTrigger id={`${id}-platform`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-text`}>
            {t("channels.metaPages.test.text")}
          </Label>
          <Input
            id={`${id}-text`}
            dir="auto"
            autoComplete="off"
            maxLength={2000}
            value={text}
            aria-invalid={missing ? true : undefined}
            aria-describedby={missing ? `${id}-text-error` : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setMissing(false);
            }}
          />
          {missing ? (
            <p
              id={`${id}-text-error`}
              role="alert"
              className="text-destructive text-xs"
            >
              {t("channels.metaPages.test.textRequired")}
            </p>
          ) : null}
        </div>
      </div>
      {failure ? (
        <p role="alert" className="text-destructive text-sm">
          {failure}
        </p>
      ) : null}
      {reply !== undefined ? (
        <div role="status" className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground text-xs">
            {t("channels.metaPages.test.reply")}
          </span>
          <p dir="auto">{reply ?? t("channels.metaPages.test.noReply")}</p>
        </div>
      ) : null}
      <div>
        <Button type="submit" size="sm" disabled={simulate.isPending}>
          {simulate.isPending ? (
            <Spinner aria-hidden="true" />
          ) : (
            <Icons.SendHorizontal
              aria-hidden="true"
              className="rtl:-scale-x-100"
            />
          )}
          {t("channels.metaPages.test.send")}
        </Button>
      </div>
    </form>
  );
}
