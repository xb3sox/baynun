"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import * as z from "zod";

import { Flag, isFlagEnabled } from "@workspace/flags";
import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@workspace/ui-web/card";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Modal,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import { RadioGroup, RadioGroupItem } from "@workspace/ui-web/radio-group";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";
import { toast } from "@workspace/ui-web/toast";

import { claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/client";
import { isolate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { AppearanceCard } from "../appearance/appearance-card";
import { agents } from "../lib/api";
import {
  buildEmbedSnippet,
  buildHostedChatUrl,
  DEPLOY_CHANNELS,
  deployChannelFromHash,
  isDomainAllowed,
  isValidDomain,
  normalizeDomainInput,
  siteDomain,
} from "../lib/deploy";
import {
  addAgentDomain,
  agentDomainsKey,
  DomainRequestError,
  fetchAgentDomains,
  removeAgentDomain,
} from "../lib/domains-api";
import { fetchSources, sourcesKey } from "../lib/knowledge-api";
import {
  DEFAULT_PRE_CHAT_SETTING,
  hasEnabledField,
  PRE_CHAT_KEYS,
  preChatSettingSchema,
} from "../lib/pre-chat";
import { embedDomain, widgetActivityQuery } from "../lib/widget-activity";
import { CopyButton } from "./copy-button";
import { CountryAccessCard } from "./country-access-card";
import { DeployChannelsCard } from "./deploy-channels-card";
import { IdentityVerificationCard } from "./identity-verification-card";

import type { DeployChannel } from "../lib/deploy";
import type { AllowedDomains, DomainErrorKey } from "../lib/domains-api";
import type { PreChatKey, PreChatSetting } from "../lib/pre-chat";
import type { ReactNode } from "react";

type AllowedDomain = AllowedDomains["domains"][number];

const GUIDES = [
  "html",
  "wordpress",
  "shopify",
  "salla",
  "zid",
  "webflow",
] as const;
const GENERIC_NOTE_GUIDES = new Set<string>(["salla", "zid"]);
const STEPS = ["step1", "step2", "step3", "step4"] as const;

const subscribeNothing = () => () => undefined;
const readOrigin = () => window.location.origin;
const serverOrigin = () => "";

function ErrorRow({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <LoadErrorRow
      title={message}
      retryLabel={t("agents.retry")}
      onRetry={onRetry}
    />
  );
}

export function CodeBlock({ code, label }: { code: string; label: string }) {
  return (
    <pre
      dir="ltr"
      aria-label={label}
      className="bg-muted text-foreground rounded-lg border p-3 text-start font-mono text-xs leading-relaxed break-all whitespace-pre-wrap"
    >
      <code>{code}</code>
    </pre>
  );
}

const agentDomainsQuery = (orgId: string, agentId: string) => ({
  queryKey: agentDomainsKey(orgId, agentId),
  enabled: !!orgId && !!agentId,
  queryFn: () => fetchAgentDomains(orgId, agentId),
});

/**
 * Without an allowed address the widget is refused on every site (#1051).
 * `site` is the address to add, when the agent has read the owner's website.
 */
function useMissingAddress(orgId: string, agentId: string) {
  const domains = useQuery(agentDomainsQuery(orgId, agentId));
  const isMissing = domains.data?.domains.length === 0;
  const sources = useQuery({
    queryKey: sourcesKey(orgId, agentId),
    enabled: isMissing,
    queryFn: () => fetchSources(orgId, agentId),
  });
  if (!isMissing) return { isMissing, site: null };
  const seedUrl = sources.data?.find(({ type }) => type === "url")?.metadata
    ?.seedUrl;
  return {
    isMissing,
    site: typeof seedUrl === "string" ? siteDomain(seedUrl) : null,
  };
}

function WidgetStatus({ orgId, agentId }: { orgId: string; agentId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const query = useQuery(widgetActivityQuery(orgId, agentId));

  const last = query.data?.lastConversationAt ?? null;
  const embed = query.data?.embed ?? null;
  const { isMissing, site } = useMissingAddress(orgId, agentId);

  return (
    <div className="flex flex-col gap-3">
      {query.isPending ? (
        <Skeleton className="h-10 w-full" />
      ) : query.isError ? (
        <ErrorRow
          message={t("agents.deploy.statusError")}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div>
              {isMissing ? (
                <Badge variant="warning">
                  {site
                    ? t("agents.deploy.statusAddressMissingNamed", {
                        domain: isolate(site),
                      })
                    : t("agents.deploy.statusAddressMissing")}
                </Badge>
              ) : embed ? (
                <Badge variant="success">
                  {t("agents.deploy.statusLive", {
                    domain: embedDomain(embed.origin),
                    time: formatRelativeTime(embed.lastSeenAt, i18n.language),
                  })}
                </Badge>
              ) : last ? (
                <Badge variant="success">
                  {t("agents.deploy.statusDetected", {
                    time: formatRelativeTime(last, i18n.language),
                  })}
                </Badge>
              ) : (
                <Badge variant="secondary">
                  {t("agents.deploy.statusNotDetected")}
                </Badge>
              )}
            </div>
            <p className="text-muted-foreground text-sm">
              {isMissing
                ? t("agents.deploy.statusAddressMissingHint")
                : embed
                  ? t("agents.deploy.statusLiveHint")
                  : last
                    ? t("agents.deploy.statusDetectedHint")
                    : t("agents.deploy.statusNotDetectedHint")}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching && <Spinner />}
            {query.isFetching
              ? t("agents.deploy.checking")
              : t("agents.deploy.checkAgain")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The addresses the widget may open on: the step before the code (#1051). */
function AllowedAddresses({
  orgId,
  agentId,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  // Null until the owner types: the field then offers the site they added.
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<DomainErrorKey | null>(null);
  const [removing, setRemoving] = useState<AllowedDomain | null>(null);
  const { site } = useMissingAddress(orgId, agentId);
  const value = typed ?? site ?? "";
  const queryKey = agentDomainsKey(orgId, agentId);

  const query = useQuery(agentDomainsQuery(orgId, agentId));

  const addMutation = useMutation({
    mutationFn: (domain: string) => addAgentDomain(orgId, agentId, domain),
    onSuccess: async () => {
      setTyped(null);
      setError(null);
      toast.add({ title: t("agents.deploy.domainAdded"), type: "success" });
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (e: Error) => {
      setError(e instanceof DomainRequestError ? e.key : "domainError");
    },
  });

  const removeMutation = useMutation({
    mutationFn: (domainId: string) =>
      removeAgentDomain(orgId, agentId, domainId),
    onSuccess: async () => {
      setRemoving(null);
      toast.add({ title: t("agents.deploy.domainRemoved"), type: "success" });
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (e: Error) => {
      toast.add({
        title: t(
          `agents.deploy.${e instanceof DomainRequestError ? e.key : "domainError"}`,
        ),
        type: "error",
      });
    },
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const domain = normalizeDomainInput(value);
    if (!isValidDomain(domain)) {
      setError("domainInvalid");
      return;
    }
    setError(null);
    addMutation.mutate(domain);
  };

  const errorId = "deploy-domain-error";

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-sm">
        {t("agents.deploy.domainsDescription")}
      </p>
      {query.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : query.isError ? (
        <ErrorRow
          message={t("agents.deploy.loadError")}
          onRetry={() => void query.refetch()}
        />
      ) : query.data.domains.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("agents.deploy.domainsEmpty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {query.data.domains.map((item) => (
            <li
              key={item.id}
              className="bg-muted/60 flex items-center justify-between gap-3 rounded-lg p-2 ps-3"
            >
              <code dir="ltr" className="font-mono text-sm break-all">
                {item.domain}
              </code>
              {canEdit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("agents.deploy.removeDomain", {
                    domain: item.domain,
                  })}
                  onClick={() => setRemoving(item)}
                >
                  <Icons.Trash aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit ? (
        <form onSubmit={submit} noValidate className="flex flex-col gap-2">
          <Label htmlFor="deploy-domain">
            {t("agents.deploy.domainLabel")}
          </Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="deploy-domain"
              dir="ltr"
              inputMode="url"
              autoComplete="off"
              value={value}
              placeholder={t("agents.deploy.domainPlaceholder")}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(e) => {
                setTyped(e.target.value);
                setError(null);
              }}
            />
            <Button type="submit" disabled={addMutation.isPending}>
              {addMutation.isPending
                ? t("agents.deploy.addingDomain")
                : t("agents.deploy.addDomain")}
            </Button>
          </div>
          {error && (
            <p id={errorId} role="alert" className="text-destructive text-sm">
              {t(`agents.deploy.${error}`)}
            </p>
          )}
          <p className="text-muted-foreground text-xs">
            {t("agents.deploy.domainsHint")}
          </p>
        </form>
      ) : (
        <p className="text-muted-foreground text-sm">
          {t("agents.deploy.domainsReadOnly")}
        </p>
      )}
      <RemoveAddressDialog
        address={removing?.domain ?? null}
        others={(query.data?.domains ?? [])
          .filter((item) => item.id !== removing?.id)
          .map((item) => item.domain)}
        pending={removeMutation.isPending}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && removeMutation.mutate(removing.id)}
      />
    </div>
  );
}

/** Says what removing an address does before it is removed. */
function RemoveAddressDialog({
  address,
  others,
  pending,
  onClose,
  onConfirm,
}: {
  /** The address to remove; null while closed. */
  address: string | null;
  /** The addresses that stay in the list. */
  others: readonly string[];
  pending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const handleOpenChange = (open: boolean) => {
    if (!open && !pending) onClose();
  };
  const domain = address ? isolate(address) : "";
  return (
    <Modal
      open={address !== null}
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {t("agents.deploy.removeDomainTitle", { domain })}
          </ModalTitle>
          <ModalDescription>
            {address && isDomainAllowed(others, address)
              ? t("agents.deploy.removeDomainCovered", { domain })
              : t("agents.deploy.removeDomainBody", { domain })}
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <ModalClose
            render={
              <Button type="button" variant="outline" disabled={pending}>
                {t("common:cancel")}
              </Button>
            }
          />
          <Button variant="destructive" disabled={pending} onClick={onConfirm}>
            {pending && <Spinner aria-hidden />}
            {t("agents.deploy.removeDomainConfirm")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

const preChatQuerySchema = z.object({
  agent: z.object({ preChatForm: preChatSettingSchema }),
});

/**
 * Own query key: the shared ["agent", …] cache is filled by other views
 * whose schemas drop `preChatForm`.
 */
function PreChatFormCard({
  orgId,
  agentId,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    queryKey: ["agent-pre-chat", orgId, agentId],
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const res = await api.organizations[":id"].agents[":agentId"].$get({
        param: { id: orgId, agentId },
      });
      if (!res.ok) throw new Error(`Failed to load agent (${res.status})`);
      return (
        preChatQuerySchema.parse(await res.json()).agent.preChatForm ?? null
      );
    },
  });

  if (query.isPending) return <Skeleton className="h-64 w-full" />;
  if (query.isError) {
    return (
      <ErrorRow
        message={t("agents.deploy.loadError")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return (
    <PreChatFormEditor
      key={JSON.stringify(query.data)}
      orgId={orgId}
      agentId={agentId}
      saved={query.data}
      canEdit={canEdit}
    />
  );
}

function PreChatFormEditor({
  orgId,
  agentId,
  saved,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  saved: PreChatSetting | null;
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<PreChatSetting>(
    saved ?? DEFAULT_PRE_CHAT_SETTING,
  );
  const noField = draft.enabled && !hasEnabledField(draft);

  const mutation = useMutation({
    mutationFn: async (preChatForm: PreChatSetting) => {
      const res = await api.organizations[":id"].agents[":agentId"].$patch({
        param: { id: orgId, agentId },
        json: { preChatForm },
      });
      if (!res.ok) throw new Error(`Failed to save (${res.status})`);
    },
    onSuccess: async () => {
      toast.add({ title: t("agents.preChat.saved"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: ["agent-pre-chat", orgId, agentId],
      });
    },
    onError: () => {
      toast.add({ title: t("agents.preChat.saveError"), type: "error" });
    },
  });

  const setField = (
    key: PreChatKey,
    patch: Partial<PreChatSetting["fields"][PreChatKey]>,
  ) =>
    setDraft((prev) => {
      const next = { ...prev.fields[key], ...patch };
      // A field that is not asked for cannot be required.
      if (!next.enabled) next.required = false;
      return { ...prev, fields: { ...prev.fields, [key]: next } };
    });

  return (
    <Card>
      <CardHeader className="gap-1 space-y-0 p-4 sm:p-5">
        <h3 className="font-heading font-semibold">
          {t("agents.preChat.title")}
        </h3>
        <CardDescription>{t("agents.preChat.description")}</CardDescription>
      </CardHeader>
      <CardContent className="px-4 pb-4 sm:px-5 sm:pb-5">
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!noField && !mutation.isPending) mutation.mutate(draft);
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="prechat-enabled">
              {t("agents.preChat.enable")}
            </Label>
            <Switch
              id="prechat-enabled"
              checked={draft.enabled}
              disabled={!canEdit}
              onCheckedChange={(enabled) =>
                setDraft((prev) => ({ ...prev, enabled }))
              }
            />
          </div>
          <fieldset
            disabled={!canEdit || !draft.enabled}
            aria-describedby={noField ? "prechat-no-field" : undefined}
            className="flex flex-col gap-3 disabled:opacity-60"
          >
            <legend className="mb-2 text-sm font-medium">
              {t("agents.preChat.fieldsLegend")}
            </legend>
            {PRE_CHAT_KEYS.map((key) => {
              const field = draft.fields[key];
              return (
                <div
                  key={key}
                  className="bg-muted/60 flex flex-wrap items-center justify-between gap-3 rounded-lg p-3"
                >
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={`prechat-${key}`}
                      checked={field.enabled}
                      disabled={!canEdit || !draft.enabled}
                      onCheckedChange={(checked) =>
                        setField(key, { enabled: checked })
                      }
                    />
                    <Label htmlFor={`prechat-${key}`}>
                      {t(`agents.preChat.fields.${key}`)}
                    </Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={`prechat-${key}-required`}
                      checked={field.required}
                      disabled={!canEdit || !draft.enabled || !field.enabled}
                      onCheckedChange={(checked) =>
                        setField(key, { required: checked })
                      }
                    />
                    <Label
                      htmlFor={`prechat-${key}-required`}
                      className="text-muted-foreground"
                    >
                      {/* Named per field for screen readers ("Email: required"). */}
                      <span className="sr-only">
                        {t("agents.preChat.requiredFor", {
                          field: t(`agents.preChat.fields.${key}`),
                        })}
                      </span>
                      <span aria-hidden="true">
                        {t("agents.preChat.required")}
                      </span>
                    </Label>
                  </div>
                </div>
              );
            })}
          </fieldset>
          {noField && (
            <p
              id="prechat-no-field"
              role="alert"
              className="text-destructive text-sm"
            >
              {t("agents.preChat.noField")}
            </p>
          )}
          <p className="text-muted-foreground text-xs">
            {t("agents.preChat.privacyHint")}
          </p>
          {canEdit && (
            <Button
              type="submit"
              className="w-fit"
              disabled={mutation.isPending || noField}
            >
              {mutation.isPending && <Spinner aria-hidden />}
              {mutation.isPending
                ? t("agents.preChat.saving")
                : t("agents.preChat.save")}
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

/** The embed code with where to paste it, one tab per website builder. */
function PlatformGuides({ snippet }: { snippet: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-sm">
        {t("agents.deploy.snippetDescription")}
      </p>
      <Tabs defaultValue="html">
        <div className="overflow-x-auto overflow-y-hidden">
          <TabsList variant="line" className="w-max">
            {GUIDES.map((id) => (
              <TabsTrigger key={id} value={id}>
                {/* Product names (HTML, WordPress, Salla): not translated. */}
                <span translate="no">
                  {t(`agents.deploy.guides.${id}.name`)}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {GUIDES.map((id) => (
          <TabsContent key={id} value={id} className="flex flex-col gap-3 pt-2">
            {GENERIC_NOTE_GUIDES.has(id) && (
              <Badge variant="secondary" className="w-fit">
                {t("agents.deploy.genericNote")}
              </Badge>
            )}
            <ol className="flex list-decimal flex-col gap-2 ps-5 text-sm">
              {STEPS.map((step) => (
                <li key={step}>{t(`agents.deploy.guides.${id}.${step}`)}</li>
              ))}
            </ol>
            <CodeBlock
              code={snippet}
              label={t("agents.deploy.guideSnippetLabel", {
                platform: t(`agents.deploy.guides.${id}.name`),
              })}
            />
            <div>
              <CopyButton
                text={snippet}
                label={t("agents.deploy.copyGuideSnippet", {
                  platform: t(`agents.deploy.guides.${id}.name`),
                })}
              />
            </div>
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

export function DeployView({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization, activeMember } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";
  // The identity secret API is admins and owners only (#514).
  const isAdmin =
    activeMember?.role === "owner" || activeMember?.role === "admin";
  const origin = useSyncExternalStore(
    subscribeNothing,
    readOrigin,
    serverOrigin,
  );

  const agentQuery = useQuery(agents.queries.detail(orgId, agentId));

  const permission = usePermission({ agent: ["update"] });
  const canEdit = permission.allowed;

  if (agentQuery.isError) {
    return (
      <ErrorRow
        message={t("agents.deploy.loadError")}
        onRetry={() => void agentQuery.refetch()}
      />
    );
  }

  // Wait for the role too: cards must not flash read-only for owners.
  if (agentQuery.isPending || !origin || permission.isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  const found = agentQuery.data.agent;
  const snippet = buildEmbedSnippet(origin, found.id);
  const hostedUrl = buildHostedChatUrl(
    origin,
    i18n.language,
    orgSlug,
    found.slug,
  );

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-1">
        <h2 className="font-heading text-lg font-semibold">
          {t("agents.deploy.title")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t("agents.deploy.description")}
        </p>
        {isAdmin && (
          <Link
            href={pathsConfig.dashboard.organization(orgSlug).channels}
            className="text-primary w-fit text-sm underline underline-offset-4"
          >
            {t("agents.review.channels")}
          </Link>
        )}
      </div>

      {found.status !== "active" && (
        <Alert variant="primary">
          <Icons.Info aria-hidden="true" />
          <AlertTitle>{t("agents.deploy.unpublishedTitle")}</AlertTitle>
          <AlertDescription>
            {t("agents.deploy.unpublishedBody")}
          </AlertDescription>
        </Alert>
      )}

      <DeployStepper
        orgId={orgId}
        agentId={agentId}
        snippet={snippet}
        hostedUrl={hostedUrl}
        canEdit={canEdit}
      />

      <section className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="font-heading text-lg font-semibold">
            {t("agents.deploy.stepper.customize")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t("agents.deploy.stepper.customizeDescription")}
          </p>
        </div>
        <AppearanceCard orgId={orgId} agentId={agentId} canEdit={canEdit} />
        <PreChatFormCard orgId={orgId} agentId={agentId} canEdit={canEdit} />
        <CountryAccessCard orgId={orgId} agentId={agentId} canEdit={canEdit} />
        <IdentityVerificationCard orgId={orgId} canManage={isAdmin} />
      </section>
    </div>
  );
}

/**
 * Choose channel, then copy what it needs, then check it works. A website
 * also needs its address allowed, before the code.
 */
function DeployStepper({
  orgId,
  agentId,
  snippet,
  hostedUrl,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  snippet: string;
  hostedUrl: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  // Rendered only on the client (the view waits for the origin), so the
  // hash is safe to read for the first state.
  const [channel, setChannel] = useState<DeployChannel>(() =>
    deployChannelFromHash(window.location.hash),
  );
  const isWebsite = channel === "website";
  const { isMissing } = useMissingAddress(orgId, agentId);

  return (
    <ol aria-label={t("agents.deploy.stepper.label")} className="flex flex-col">
      <DeployStep number={1} title={t("agents.deploy.stepper.choose")}>
        <ChannelPicker value={channel} onChange={setChannel} />
      </DeployStep>
      {isWebsite && (
        <DeployStep
          number={2}
          title={t("agents.deploy.stepper.allow")}
          isCurrent={isMissing}
        >
          <AllowedAddresses orgId={orgId} agentId={agentId} canEdit={canEdit} />
        </DeployStep>
      )}
      <DeployStep
        number={isWebsite ? 3 : 2}
        title={t("agents.deploy.stepper.copy")}
      >
        {isWebsite ? (
          <>
            {isMissing && (
              <Alert variant="primary">
                <Icons.TriangleAlert aria-hidden="true" />
                <AlertTitle>{t("agents.deploy.copyMissingTitle")}</AlertTitle>
                <AlertDescription>
                  {t("agents.deploy.copyMissingBody")}
                </AlertDescription>
              </Alert>
            )}
            <PlatformGuides snippet={snippet} />
          </>
        ) : channel === "link" ? (
          <div className="flex flex-col gap-3">
            <p className="text-muted-foreground text-sm">
              {t("agents.deploy.hostedDescription")}
            </p>
            <CodeBlock
              code={hostedUrl}
              label={t("agents.deploy.hostedLinkLabel")}
            />
            <div className="flex flex-wrap items-center gap-2">
              <CopyButton
                text={hostedUrl}
                label={t("agents.deploy.copyLink")}
              />
              <a
                href={hostedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <Icons.ArrowUpRight
                  aria-hidden="true"
                  className="rtl:-scale-x-100"
                />
                {t("agents.deploy.openLink")}
              </a>
            </div>
          </div>
        ) : (
          <div
            id="channels"
            tabIndex={-1}
            ref={focusChannelSection}
            className="flex scroll-mt-24 flex-col gap-3"
          >
            {/* Beta (#849): no WhatsApp connect until its flag is on. */}
            {isFlagEnabled(Flag.WHATSAPP_CONNECT) ? (
              <>
                {!claims.whatsappLive && (
                  <p className="text-muted-foreground text-sm">
                    {t("agents.deploy.stepper.whatsappSoon")}
                  </p>
                )}
                <DeployChannelsCard agentId={agentId} />
              </>
            ) : (
              <p className="text-muted-foreground text-sm">
                {t("channels.whatsapp.soonBody")}
              </p>
            )}
          </div>
        )}
      </DeployStep>
      <DeployStep
        number={isWebsite ? 4 : 3}
        title={t("agents.deploy.stepper.verify")}
        last
      >
        {isWebsite ? (
          <WidgetStatus orgId={orgId} agentId={agentId} />
        ) : (
          <p className="text-muted-foreground text-sm">
            {channel === "link"
              ? t("agents.deploy.stepper.linkVerify")
              : isFlagEnabled(Flag.WHATSAPP_CONNECT)
                ? t("agents.deploy.stepper.whatsappVerify")
                : t("channels.whatsapp.soonBody")}
          </p>
        )}
      </DeployStep>
    </ol>
  );
}

function DeployStep({
  number,
  title,
  last = false,
  isCurrent = false,
  children,
}: {
  number: number;
  title: string;
  last?: boolean;
  /** The step still to do before the next ones can work. */
  isCurrent?: boolean;
  children: ReactNode;
}) {
  return (
    <li
      aria-current={isCurrent ? "step" : undefined}
      className="relative flex gap-4"
    >
      <div className="flex flex-col items-center">
        <span
          aria-hidden="true"
          className="bg-primary text-primary-foreground grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold tabular-nums"
        >
          {number}
        </span>
        {!last && <span aria-hidden="true" className="bg-border w-px flex-1" />}
      </div>
      <div
        className={cn("flex min-w-0 flex-1 flex-col gap-3", !last && "pb-8")}
      >
        <h3 className="font-heading flex min-h-8 items-center font-semibold">
          {title}
        </h3>
        {children}
      </div>
    </li>
  );
}

/** One list for every channel; WhatsApp says "coming soon" until it launches. */
function ChannelPicker({
  value,
  onChange,
}: {
  value: DeployChannel;
  onChange: (channel: DeployChannel) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <RadioGroup
      value={value}
      aria-label={t("agents.deploy.stepper.choose")}
      onValueChange={(next) => {
        const match = DEPLOY_CHANNELS.find((channel) => channel === next);
        if (match) onChange(match);
      }}
      className="grid gap-2 sm:grid-cols-3"
    >
      {DEPLOY_CHANNELS.map((channel) => {
        const Icon = CHANNEL_ICONS[channel];
        const nameId = `deploy-channel-${channel}-name`;
        const descriptionId = `deploy-channel-${channel}-description`;
        return (
          <FieldLabel
            key={channel}
            className="has-data-checked:border-primary has-data-checked:bg-accent hover:bg-accent/50 ease-baynun flex w-full cursor-pointer flex-col items-stretch gap-1 rounded-xl border p-4 transition-colors duration-(--duration-micro)"
          >
            <span className="flex items-start justify-between gap-2">
              <Icon aria-hidden="true" className="text-primary size-5" />
              <RadioGroupItem
                value={channel}
                aria-labelledby={nameId}
                aria-describedby={descriptionId}
              />
            </span>
            <span
              id={nameId}
              className="flex flex-wrap items-center gap-2 text-sm font-medium"
            >
              {t(`agents.deploy.stepper.channels.${channel}.name`)}
              {channel === "whatsapp" && !claims.whatsappLive && (
                <Badge variant="secondary">
                  {t("agents.deploy.stepper.comingSoon")}
                </Badge>
              )}
            </span>
            <span
              id={descriptionId}
              className="text-muted-foreground text-xs font-normal"
            >
              {t(`agents.deploy.stepper.channels.${channel}.description`)}
            </span>
          </FieldLabel>
        );
      })}
    </RadioGroup>
  );
}

const CHANNEL_ICONS: Record<DeployChannel, (typeof Icons)[keyof typeof Icons]> =
  {
    website: Icons.Globe2,
    link: Icons.Link2,
    whatsapp: Icons.MessageCircle,
  };

function focusChannelSection(node: HTMLDivElement | null) {
  if (node && window.location.hash === "#channels") {
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "start" });
  }
}
