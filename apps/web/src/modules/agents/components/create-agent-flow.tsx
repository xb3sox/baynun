"use client";

import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useParams,
  usePathname,
  useRouter,
  useSearchParams,
} from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import {
  AGENT_TEMPLATES,
  AGENT_TONES,
  DEFAULT_AGENT_TEMPLATE,
  DEFAULT_AGENT_TONE,
  isAgentTemplateId,
  isAgentTone,
} from "@workspace/shared/constants";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Card, CardContent } from "@workspace/ui-web/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { RadioGroup, RadioGroupItem } from "@workspace/ui-web/radio-group";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import { pathsConfig } from "~/config/paths";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { TurboLink } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { useReasonText } from "../hooks/use-reason-text";
import { ApiError, toApiError } from "../lib/api-error";
import {
  CRAWL_READ_AGAIN_AFTER_MS,
  CRAWL_SLOW_AFTER_MS,
  buildFlowSearch,
  canonicalSeedUrl,
  crawlKey,
  crawlReducer,
  crawlStateFor,
  isAgentLanguage,
  normalizeWebsiteUrl,
  parseFlowParams,
  websiteReadingState,
} from "../lib/create-flow";
import {
  buildEmbedSnippet,
  isSiteDomainAllowed,
  siteDomain,
} from "../lib/deploy";
import {
  addAgentDomain,
  agentDomainsKey,
  DomainRequestError,
  fetchAgentDomains,
} from "../lib/domains-api";
import { flowAgentSchema } from "../lib/flow-agent";
import { summarizeKnowledge } from "../lib/knowledge";
import { crawlWebsite, fetchSources, sourcesKey } from "../lib/knowledge-api";
import { AgentSettingsSheet } from "./agent-settings-sheet";
import { CopyButton } from "./copy-button";
import { CodeBlock } from "./deploy-view";
import { FlowStepNav } from "./flow-step-nav";
import { addTextSourceKey, KnowledgeTextTab } from "./knowledge-text-tab";
import { LanguageField } from "./language-field";
import { PlaygroundView } from "./playground-view";
import { SeasonPackTab } from "./season-pack-tab";
import { WhatsAppHint } from "./whatsapp-hint";

import type {
  AgentLanguage,
  CrawlState,
  FlowParams,
  FlowStep,
} from "../lib/create-flow";
import type { DomainErrorKey } from "../lib/domains-api";
import type { FlowAgent } from "../lib/flow-agent";
import type { UseQueryResult } from "@tanstack/react-query";
import type { AgentTemplateId, AgentTone } from "@workspace/shared/constants";

const createdAgentSchema = z.object({ agent: z.object({ id: z.string() }) });

const flowSourcesSchema = z.object({
  sources: z.array(
    z.object({
      type: z.string(),
      status: z.string(),
      createdAt: z.string(),
      metadata: z.record(z.string(), z.unknown()).nullable(),
      lastError: z.string().nullable().optional(),
      latestJob: z
        .object({ status: z.string(), error: z.string().nullable() })
        .nullable()
        .optional(),
      refreshFailed: z.boolean().optional(),
    }),
  ),
});

const TEMPLATE_ICONS: Record<AgentTemplateId, typeof Icons.Store> = {
  general: Icons.Store,
  clinic: Icons.Stethoscope,
  restaurant: Icons.UtensilsCrossed,
  store: Icons.ShoppingBag,
  "real-estate": Icons.Building2,
  services: Icons.Briefcase,
};

const subscribeNothing = () => () => undefined;
const readOrigin = () => window.location.origin;
const serverOrigin = () => "";

function useFlowParams() {
  const searchParams = useSearchParams();
  const { locale } = useParams<{ locale?: string }>();
  const uiLanguage: AgentLanguage = isAgentLanguage(locale) ? locale : "ar";
  return useMemo(
    () => parseFlowParams(searchParams, uiLanguage),
    [searchParams, uiLanguage],
  );
}

/** The dashboard's own language, for template names and taglines. */
function useUiLanguage(): AgentLanguage {
  const { locale } = useParams<{ locale?: string }>();
  return isAgentLanguage(locale) ? locale : "ar";
}

export function CreateAgentFlow() {
  const { t } = useTranslation("dashboard");
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";
  const params = useFlowParams();
  const [crawlState, dispatch] = useReducer(crawlReducer, { status: "idle" });
  const currentCrawlKey =
    params.agentId && params.site
      ? crawlKey(params.agentId, params.site)
      : null;
  // Only the reading for the agent and site in the URL counts (history can
  // bring back another agent's preview).
  const crawl = crawlStateFor(crawlState, currentCrawlKey);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef<FlowStep>(params.step);
  const errorText = useApiErrorText();
  const reasonText = useReasonText();

  // One flag for "this step must not be left yet": a pasted text still being
  // added would be dropped with its error. It disables every way out (step
  // links, Back, Next/Skip) and guards the step change itself.
  const addingText =
    useIsMutating({
      mutationKey: addTextSourceKey(orgId, params.agentId ?? ""),
    }) > 0;
  const busy = params.step === "knowledge" && addingText;

  const goTo = useCallback(
    (next: Partial<FlowParams>, mode: "push" | "replace" = "push") => {
      if (busy && next.step && next.step !== params.step) return;
      const url = `${pathname}${buildFlowSearch({ ...params, ...next })}`;
      if (mode === "replace") router.replace(url, { scroll: false });
      else router.push(url, { scroll: false });
    },
    [busy, params, pathname, router],
  );

  // Move focus to the new step's heading so keyboard and screen-reader users
  // land on what changed (not on first render: the page heading comes first).
  useEffect(() => {
    if (previousStep.current !== params.step) {
      previousStep.current = params.step;
      headingRef.current?.focus();
    }
  }, [params.step]);

  const agentQuery = useQuery({
    queryKey: ["agent", orgId, params.agentId, "create-flow"],
    enabled: !!orgId && !!params.agentId,
    queryFn: async () => {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${params.agentId}`,
        { credentials: "include" },
      );
      if (!res.ok) throw await toApiError(res);
      return flowAgentSchema.parse(await res.json());
    },
    retry: (count, error) =>
      !(error instanceof ApiError && error.status < 500) && count < 2,
  });

  const invalidateAgent = useCallback(
    async (agentId: string) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
        queryClient.invalidateQueries({
          queryKey: ["sources", orgId, agentId],
        }),
        queryClient.invalidateQueries({ queryKey: ["agents", orgId] }),
      ]);
    },
    [orgId, queryClient],
  );

  // The worker reads the site; this page only waits. Leaving the page stops
  // the waiting (a refresh rebuilds the state from the stored source).
  const waiting = useRef<AbortController | null>(null);
  useEffect(() => () => waiting.current?.abort(), []);

  const readWebsite = useCallback(
    async (agentId: string, url: string) => {
      const key = crawlKey(agentId, url);
      dispatch({ type: "queue", key });
      dispatch({ type: "start", key });
      waiting.current?.abort();
      const run = new AbortController();
      waiting.current = run;
      try {
        // The API queues the reading; this waits until the worker is done.
        const result = await crawlWebsite(orgId, agentId, url, run.signal);
        if (result.superseded) {
          // A newer reading of this site took over: no counts of its own.
          // Back to idle, so the status is rebuilt from the stored source
          // (as after a refresh).
          dispatch({ type: "reset" });
          await invalidateAgent(agentId);
          return;
        }
        dispatch({
          type: "succeed",
          key,
          pagesCount: result.pagesCount,
          skippedCount: result.skippedCount,
        });
      } catch (error) {
        if (run.signal.aborted) return;
        // A 422 without a code is the worker's reason for a failed reading;
        // coded failures (blocked address, quota) are mapped.
        const reason =
          error instanceof ApiError && error.status === 422 && !error.code
            ? reasonText(error.message)
            : errorText(error);
        dispatch({ type: "fail", key, reason });
      }
      await invalidateAgent(agentId);
    },
    [errorText, invalidateAgent, orgId, reasonText],
  );

  const slowTimerKey =
    crawl.status === "reading" && !crawl.slow ? crawl.key : null;
  useEffect(() => {
    if (!slowTimerKey) return;
    const timer = window.setTimeout(
      () => dispatch({ type: "slow", key: slowTimerKey }),
      CRAWL_SLOW_AFTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [slowTimerKey]);

  // After a refresh the in-flight request is gone: rebuild the status from
  // the agent's website source for this site, and keep checking until it
  // reaches a final state.
  const needsRestore =
    !!params.site &&
    !!params.agentId &&
    (crawl.status === "idle" ||
      crawl.status === "unknown" ||
      (crawl.status === "reading" && crawl.restored === true));
  const sourcesQuery = useQuery({
    queryKey: ["sources", orgId, params.agentId, "create-flow"],
    enabled: needsRestore && !!orgId,
    refetchInterval:
      crawl.status === "unknown" || crawl.status === "reading" ? 5_000 : false,
    queryFn: async () => {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${params.agentId}/sources`,
        { credentials: "include" },
      );
      if (!res.ok) throw await toApiError(res);
      return flowSourcesSchema.parse(await res.json());
    },
  });
  useEffect(() => {
    if (!needsRestore || !params.site || !currentCrawlKey) return;
    if (!sourcesQuery.data) return;
    const seed = canonicalSeedUrl(params.site);
    const website = sourcesQuery.data.sources.find(
      (s) => s.type === "url" && s.metadata?.seedUrl === seed,
    );
    const pagesCount = website?.metadata?.pagesCount;
    const reading = website ? websiteReadingState(website) : null;
    dispatch({
      type: "restore",
      key: currentCrawlKey,
      source: reading
        ? {
            status: reading.status,
            pagesCount: typeof pagesCount === "number" ? pagesCount : null,
            errorMessage: reading.error ? reasonText(reading.error) : null,
          }
        : null,
    });
  }, [
    currentCrawlKey,
    needsRestore,
    params.site,
    reasonText,
    sourcesQuery.data,
  ]);

  if (!orgId) {
    return <FlowSkeleton />;
  }

  const routes = pathsConfig.dashboard.organization(orgSlug).agents;
  const agent = agentQuery.data;
  const agentId = params.agentId ?? "";
  const steps: { id: FlowStep; label: string }[] = [
    { id: "start", label: t("agents.create.steps.start") },
    { id: "knowledge", label: t("agents.create.steps.knowledge") },
    { id: "preview", label: t("agents.create.steps.preview") },
    { id: "live", label: t("agents.create.steps.live") },
  ];

  const agentMissing =
    !!params.agentId &&
    agentQuery.isError &&
    agentQuery.error instanceof ApiError &&
    agentQuery.error.status === 404;

  const websiteStatus = params.site ? (
    <WebsiteStatus
      site={params.site}
      crawl={crawl}
      knowledgeHref={routes.knowledge(agentId)}
      onRetry={() => {
        if (params.agentId && params.site) {
          void readWebsite(params.agentId, params.site);
        }
      }}
      onCheckAgain={() => void sourcesQuery.refetch()}
      checkFailed={needsRestore && sourcesQuery.isError}
    />
  ) : null;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <PageHeader
        title={t("agents.create.title")}
        description={t("agents.create.subtitle")}
      />

      <FlowStepNav
        label={t("agents.create.steps.label")}
        steps={steps}
        current={params.step}
        hasAgent={!!params.agentId}
        busy={busy}
        goToLabel={(index) => t("agents.create.steps.goTo", { index })}
        numberLabel={(index) => t("agents.create.steps.number", { index })}
        onGoTo={(step) => goTo({ step })}
      />

      {agentMissing ? (
        <Alert variant="destructive">
          <Icons.TriangleAlert />
          <AlertTitle>{t("agents.create.missing.title")}</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            <p>{t("agents.create.missing.body")}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                dispatch({ type: "reset" });
                router.push(pathname);
              }}
            >
              {t("agents.create.missing.restart")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : params.step === "start" ? (
        <StartStep
          headingRef={headingRef}
          orgId={orgId}
          params={params}
          agent={agent}
          onCreated={(createdId, language) =>
            goTo({
              step: "knowledge",
              agentId: createdId,
              language,
              site: null,
            })
          }
          onContinue={() => goTo({ step: "knowledge" })}
          onRestart={() => {
            dispatch({ type: "reset" });
            router.push(pathname);
          }}
        />
      ) : params.step === "knowledge" ? (
        <KnowledgeStep
          headingRef={headingRef}
          orgId={orgId}
          agentId={agentId}
          language={agent?.language ?? params.language}
          site={params.site}
          reading={crawl.status === "queued" || crawl.status === "reading"}
          busy={busy}
          websiteStatus={websiteStatus}
          knowledgeHref={routes.knowledge(agentId)}
          onReadWebsite={(url) => {
            goTo({ site: url }, "replace");
            void readWebsite(agentId, url);
          }}
          onBack={() => goTo({ step: "start" })}
          onNext={() => goTo({ step: "preview" })}
        />
      ) : params.step === "preview" ? (
        <PreviewStep
          headingRef={headingRef}
          orgId={orgId}
          params={params}
          agentQuery={agentQuery}
          // Once the site is read the knowledge summary covers it; until then
          // (including the check after a refresh) its own status and retry show.
          websiteStatus={crawl.status === "done" ? null : websiteStatus}
          knowledgeHref={routes.knowledge(agentId)}
          onLanguageSaved={(language) => goTo({ language }, "replace")}
          onBack={() => goTo({ step: "knowledge" })}
          onNext={() => goTo({ step: "live" })}
        />
      ) : (
        <LiveStep
          headingRef={headingRef}
          orgId={orgId}
          site={params.site}
          agentQuery={agentQuery}
          deployHref={routes.deploy(agentId)}
          channelsHref={routes.channels(agentId)}
          overviewHref={routes.behaviour(agentId)}
          onPublished={() => invalidateAgent(agentId)}
          onBack={() => goTo({ step: "preview" })}
        />
      )}
    </div>
  );
}

function FlowSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <Skeleton className="h-14 w-2/3" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

interface StepHeadingProps {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  title: string;
  description: string;
}

function StepHeading({ headingRef, title, description }: StepHeadingProps) {
  return (
    <div className="flex flex-col gap-1">
      <h2
        id="create-step-heading"
        ref={headingRef}
        tabIndex={-1}
        className="text-lg font-semibold outline-none"
      >
        {title}
      </h2>
      <p className="text-muted-foreground text-sm">{description}</p>
    </div>
  );
}

type AgentQuery = UseQueryResult<FlowAgent>;

/* -------------------------------------------------------------------------- */
/* Step 1: your business                                                      */
/* -------------------------------------------------------------------------- */

function StartStep({
  headingRef,
  orgId,
  params,
  agent,
  onCreated,
  onContinue,
  onRestart,
}: {
  headingRef: StepHeadingProps["headingRef"];
  orgId: string;
  params: FlowParams;
  agent: FlowAgent | undefined;
  onCreated: (agentId: string, language: AgentLanguage) => void;
  onContinue: () => void;
  onRestart: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const uiLanguage = useUiLanguage();
  const errorText = useApiErrorText();
  const [template, setTemplate] = useState<AgentTemplateId>(
    DEFAULT_AGENT_TEMPLATE,
  );
  const [tone, setTone] = useState<AgentTone>(DEFAULT_AGENT_TONE);
  const [name, setName] = useState("");
  const [language, setLanguage] = useState<AgentLanguage>(params.language);
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  if (params.agentId) {
    return (
      <section
        aria-labelledby="create-step-heading"
        className="flex flex-col gap-4"
      >
        <StepHeading
          headingRef={headingRef}
          title={t("agents.create.start.createdTitle")}
          description={t("agents.create.start.createdBody", {
            name: agent?.agent.name ?? t("agents.defaultName"),
          })}
        />
        <div className="flex flex-wrap gap-2">
          <Button onClick={onContinue}>
            {t("agents.create.start.continue")}
            <Icons.ArrowRight className="rtl:-scale-x-100" />
          </Button>
          <Button variant="outline" onClick={onRestart}>
            {t("agents.create.start.another")}
          </Button>
        </div>
      </section>
    );
  }

  const selected =
    AGENT_TEMPLATES.find((item) => item.id === template) ?? AGENT_TEMPLATES[0];

  const submit = async () => {
    setSubmitError(null);
    const agentName = name.trim();
    if (!agentName) {
      setNameError(t("agents.create.start.nameError"));
      nameRef.current?.focus();
      return;
    }
    setNameError(null);
    setPending(true);
    try {
      const res = await fetch(`/api/organizations/${orgId}/agents`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: agentName, language, template, tone }),
      });
      if (!res.ok) throw await toApiError(res);
      const created = createdAgentSchema.parse(await res.json());
      onCreated(created.agent.id, language);
    } catch (error) {
      setSubmitError(errorText(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <section
      aria-labelledby="create-step-heading"
      className="flex flex-col gap-4"
    >
      <StepHeading
        headingRef={headingRef}
        title={t("agents.create.start.title")}
        description={t("agents.create.start.description")}
      />
      <Card>
        <CardContent className="pt-6">
          <form
            noValidate
            className="flex flex-col gap-6"
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending) void submit();
            }}
          >
            <div className="flex flex-col gap-2">
              <span id="create-template-label" className="text-sm font-medium">
                {t("agents.create.start.templateLabel")}
              </span>
              <RadioGroup
                aria-labelledby="create-template-label"
                value={template}
                onValueChange={(next) => {
                  if (isAgentTemplateId(next)) setTemplate(next);
                }}
                className="grid grid-cols-2 gap-2 sm:grid-cols-3"
              >
                {AGENT_TEMPLATES.map((item) => {
                  const Icon = TEMPLATE_ICONS[item.id];
                  return (
                    // The wrapping label forwards clicks to the radio (as in
                    // LanguageField); aria-labelledby names it.
                    <FieldLabel
                      key={item.id}
                      className="has-data-checked:border-primary has-data-checked:bg-primary/5 flex min-h-24 w-full cursor-pointer flex-col items-stretch gap-1 rounded-lg border p-3"
                    >
                      <span className="flex items-start justify-between gap-2">
                        <Icon
                          aria-hidden="true"
                          className="text-muted-foreground size-5"
                        />
                        <RadioGroupItem
                          value={item.id}
                          aria-labelledby={`create-template-${item.id}-name`}
                          aria-describedby={`create-template-${item.id}-tagline`}
                        />
                      </span>
                      <span
                        id={`create-template-${item.id}-name`}
                        className="text-sm font-medium"
                      >
                        {item.name[uiLanguage]}
                      </span>
                      <span
                        id={`create-template-${item.id}-tagline`}
                        className="text-muted-foreground text-xs font-normal"
                      >
                        {item.tagline[uiLanguage]}
                      </span>
                    </FieldLabel>
                  );
                })}
              </RadioGroup>
              <div className="bg-muted/50 flex flex-col gap-2 rounded-lg p-3">
                <p
                  id="create-template-questions"
                  className="text-muted-foreground text-xs font-medium"
                >
                  {t("agents.create.start.questionsLabel")}
                </p>
                <ul
                  aria-labelledby="create-template-questions"
                  lang={language}
                  dir={language === "ar" ? "rtl" : "ltr"}
                  className="flex flex-wrap gap-2"
                >
                  {selected.questions[language].map((question) => (
                    <li
                      key={question}
                      className="bg-background rounded-full border px-3 py-1 text-xs"
                    >
                      {question}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <Field data-invalid={!!nameError}>
              <FieldLabel htmlFor="agent-name">
                {t("agents.nameLabel")}
              </FieldLabel>
              <Input
                ref={nameRef}
                id="agent-name"
                name="name"
                dir="auto"
                maxLength={100}
                autoComplete="off"
                placeholder={t("agents.create.start.namePlaceholder")}
                value={name}
                aria-invalid={!!nameError}
                aria-describedby={
                  nameError
                    ? "agent-name-hint agent-name-error"
                    : "agent-name-hint"
                }
                onChange={(event) => {
                  setName(event.target.value);
                  if (nameError) setNameError(null);
                }}
              />
              <FieldDescription id="agent-name-hint">
                {t("agents.create.start.nameHint")}
              </FieldDescription>
              {nameError && (
                <FieldError id="agent-name-error">{nameError}</FieldError>
              )}
            </Field>

            <LanguageField
              idPrefix="create"
              value={language}
              onChange={setLanguage}
            />

            <ToneField value={tone} onChange={setTone} />

            {submitError && (
              <Alert variant="destructive">
                <Icons.TriangleAlert />
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            )}

            <Button
              type="submit"
              disabled={pending}
              className="w-full sm:w-fit"
            >
              {pending && <Spinner aria-hidden />}
              {pending
                ? t("agents.create.start.creating")
                : t("agents.create.start.submit")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </section>
  );
}

function ToneField({
  value,
  onChange,
}: {
  value: AgentTone;
  onChange: (value: AgentTone) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex flex-col gap-2">
      <span id="create-tone-label" className="text-sm font-medium">
        {t("agents.create.start.toneLabel")}
      </span>
      <RadioGroup
        aria-labelledby="create-tone-label"
        aria-describedby="create-tone-hint"
        value={value}
        onValueChange={(next) => {
          if (isAgentTone(next)) onChange(next);
        }}
        className="grid gap-2 sm:grid-cols-2"
      >
        {AGENT_TONES.map((tone) => (
          <FieldLabel
            key={tone}
            className="has-data-checked:border-primary has-data-checked:bg-primary/5 flex min-h-10 w-full cursor-pointer items-start gap-2 rounded-md border px-3 py-2"
          >
            <RadioGroupItem
              value={tone}
              className="mt-0.5"
              aria-labelledby={`create-tone-${tone}-name`}
              aria-describedby={`create-tone-${tone}-hint`}
            />
            <span className="flex flex-col gap-0.5">
              <span id={`create-tone-${tone}-name`}>
                {t(`agents.create.start.tone.${tone}`)}
              </span>
              <span
                id={`create-tone-${tone}-hint`}
                className="text-muted-foreground text-xs font-normal"
              >
                {t(`agents.create.start.tone.${tone}Hint`)}
              </span>
            </span>
          </FieldLabel>
        ))}
      </RadioGroup>
      <FieldDescription id="create-tone-hint">
        {t("agents.create.start.toneHint")}
      </FieldDescription>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 2: knowledge                                                          */
/* -------------------------------------------------------------------------- */

function KnowledgeStep({
  headingRef,
  orgId,
  agentId,
  language,
  site,
  reading,
  busy,
  websiteStatus,
  knowledgeHref,
  onReadWebsite,
  onBack,
  onNext,
}: {
  headingRef: StepHeadingProps["headingRef"];
  orgId: string;
  agentId: string;
  /** The agent's language (the season pack is added in it). */
  language: AgentLanguage;
  site: string | null;
  /** A reading started from this tab is still running. */
  reading: boolean;
  /** The step must not be left yet (a pasted text is being added). */
  busy: boolean;
  websiteStatus: React.ReactNode;
  knowledgeHref: string;
  onReadWebsite: (url: string) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const uiLanguage = useUiLanguage();
  const sources = useAgentSources(orgId, agentId);
  const summary = summarizeKnowledge(sources.data ?? []);
  const hasKnowledge = summary.ready + summary.processing > 0;

  return (
    <section
      aria-labelledby="create-step-heading"
      className="flex flex-col gap-4"
    >
      <StepHeading
        headingRef={headingRef}
        title={t("agents.create.knowledge.title")}
        description={t("agents.create.knowledge.description")}
      />

      <KnowledgeSummaryStatus sources={sources} knowledgeHref={knowledgeHref} />

      <Card>
        <CardContent className="pt-6">
          <Tabs defaultValue="website">
            <TabsList
              aria-label={t("agents.create.knowledge.tabsLabel")}
              className="h-auto w-full"
            >
              <TabsTrigger value="website">
                <Icons.Globe2 aria-hidden />
                {t("agents.create.knowledge.websiteTab")}
              </TabsTrigger>
              <TabsTrigger value="text">
                <Icons.StickyNote aria-hidden />
                {t("agents.create.knowledge.textTab")}
              </TabsTrigger>
              <TabsTrigger value="pack">
                <Icons.Moon aria-hidden />
                {t("agents.create.knowledge.packTab")}
              </TabsTrigger>
            </TabsList>
            <TabsContent
              value="website"
              keepMounted
              className="flex flex-col gap-4 pt-3"
            >
              <WebsiteForm
                initial={site ?? ""}
                reading={reading}
                onSubmit={onReadWebsite}
              />
              {websiteStatus}
            </TabsContent>
            <TabsContent value="text" keepMounted className="pt-3">
              <KnowledgeTextTab
                orgId={orgId}
                agentId={agentId}
                onAdded={() => undefined}
              />
            </TabsContent>
            <TabsContent value="pack" keepMounted className="pt-3">
              <SeasonPackTab
                orgId={orgId}
                agentId={agentId}
                language={language}
                uiLanguage={uiLanguage}
                sources={sources.data}
              />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <Button variant="outline" disabled={busy} onClick={onBack}>
          <Icons.ArrowLeft className="rtl:-scale-x-100" />
          {t("agents.create.back")}
        </Button>
        <Button
          variant={hasKnowledge ? "default" : "outline"}
          disabled={busy}
          onClick={onNext}
        >
          {hasKnowledge
            ? t("agents.create.knowledge.next")
            : t("agents.create.knowledge.skip")}
          <Icons.ArrowRight className="rtl:-scale-x-100" />
        </Button>
      </div>
    </section>
  );
}

function WebsiteForm({
  initial,
  reading,
  onSubmit,
}: {
  initial: string;
  reading: boolean;
  onSubmit: (url: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const [website, setWebsite] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (reading) return;
        const check = normalizeWebsiteUrl(website);
        if (!check.ok) {
          setError(t(`agents.create.knowledge.urlError.${check.reason}`));
          inputRef.current?.focus();
          return;
        }
        setError(null);
        setWebsite(check.url);
        onSubmit(check.url);
      }}
    >
      <Field data-invalid={!!error}>
        <FieldLabel htmlFor="agent-website">
          {t("agents.create.knowledge.urlLabel")}
        </FieldLabel>
        <Input
          ref={inputRef}
          id="agent-website"
          name="website"
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          dir="ltr"
          placeholder={t("agents.create.knowledge.urlPlaceholder")}
          value={website}
          aria-invalid={!!error}
          aria-describedby={
            error
              ? "agent-website-hint agent-website-error"
              : "agent-website-hint"
          }
          onChange={(event) => {
            setWebsite(event.target.value);
            if (error) setError(null);
          }}
        />
        <FieldDescription id="agent-website-hint">
          {t("agents.create.knowledge.urlHint")}
        </FieldDescription>
        {error && <FieldError id="agent-website-error">{error}</FieldError>}
      </Field>
      <Button type="submit" disabled={reading} className="w-full sm:w-fit">
        {reading ? <Spinner aria-hidden /> : <Icons.Globe2 aria-hidden />}
        {reading
          ? t("agents.create.knowledge.reading")
          : t("agents.create.knowledge.read")}
      </Button>
    </form>
  );
}

/** Every source of the agent, polled while any is still being read. */
function useAgentSources(orgId: string, agentId: string) {
  return useQuery({
    queryKey: sourcesKey(orgId, agentId),
    enabled: !!orgId && !!agentId,
    queryFn: () => fetchSources(orgId, agentId),
    refetchInterval: (query) =>
      summarizeKnowledge(query.state.data ?? []).processing > 0 ? 5_000 : false,
  });
}

/** What the agent can answer from right now, from any kind of source. */
function KnowledgeSummaryStatus({
  sources,
  knowledgeHref,
}: {
  sources: ReturnType<typeof useAgentSources>;
  knowledgeHref: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const number = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });

  if (sources.isPending) {
    return <Skeleton className="h-16 w-full" />;
  }

  let icon: React.ReactNode;
  let title: string;
  let body: string | null = null;
  let action: React.ReactNode = null;

  if (sources.isError) {
    icon = <Icons.TriangleAlert className="text-destructive size-4" />;
    title = t("agents.create.knowledge.summary.loadError");
    // What went wrong and what to do; the button retries.
    body = errorText(sources.error);
    action = (
      <Button
        size="sm"
        variant="outline"
        onClick={() => void sources.refetch()}
      >
        {t("agents.create.knowledge.summary.retry")}
      </Button>
    );
  } else {
    const summary = summarizeKnowledge(sources.data);
    if (summary.ready + summary.processing + summary.failed === 0) {
      icon = <Icons.BookOpen className="text-muted-foreground size-4" />;
      title = t("agents.create.knowledge.summary.noneTitle");
      body = t("agents.create.knowledge.summary.noneBody");
    } else {
      icon =
        summary.processing > 0 ? (
          <Spinner aria-hidden className="text-primary size-4" />
        ) : summary.ready > 0 ? (
          <Icons.CircleCheck className="text-success size-4" />
        ) : (
          <Icons.TriangleAlert className="text-destructive size-4" />
        );
      title = t("agents.create.knowledge.summary.ready", {
        count: number.format(summary.ready),
      });
      body =
        [
          summary.processing > 0
            ? t("agents.create.knowledge.summary.processing", {
                count: number.format(summary.processing),
              })
            : null,
          summary.failed > 0
            ? t("agents.create.knowledge.summary.failed", {
                count: number.format(summary.failed),
              })
            : null,
        ]
          .filter(Boolean)
          .join(" · ") || null;
    }
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-card flex flex-col gap-2 rounded-lg border px-4 py-3 text-sm sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium">{title}</p>
          {body && <p className="text-muted-foreground">{body}</p>}
          <TurboLink
            href={knowledgeHref}
            className="text-primary w-fit underline-offset-4 hover:underline"
          >
            {t("agents.create.website.manageSources")}
          </TurboLink>
        </div>
      </div>
      {action && <div className="flex shrink-0 gap-2">{action}</div>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 3: test                                                               */
/* -------------------------------------------------------------------------- */

function PreviewStep({
  headingRef,
  orgId,
  params,
  agentQuery,
  websiteStatus,
  knowledgeHref,
  onLanguageSaved,
  onBack,
  onNext,
}: {
  headingRef: StepHeadingProps["headingRef"];
  orgId: string;
  params: FlowParams;
  agentQuery: AgentQuery;
  /** The website reading, while it is not finished. */
  websiteStatus: React.ReactNode;
  knowledgeHref: string;
  onLanguageSaved: (language: AgentLanguage) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const agent = agentQuery.data;
  const sources = useAgentSources(orgId, params.agentId ?? "");

  return (
    <section
      aria-labelledby="create-step-heading"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <StepHeading
          headingRef={headingRef}
          title={t("agents.create.preview.title")}
          description={t("agents.create.preview.description")}
        />
        {agent && (
          <AgentSettingsSheet
            key={`${orgId}:${agent.agent.id}`}
            orgId={orgId}
            agent={agent}
            language={agent.language ?? params.language}
            onLanguageSaved={onLanguageSaved}
          />
        )}
      </div>

      {websiteStatus ?? (
        <KnowledgeSummaryStatus
          sources={sources}
          knowledgeHref={knowledgeHref}
        />
      )}

      {agentQuery.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : agentQuery.isError || !agent ? (
        <Alert variant="destructive">
          <Icons.TriangleAlert />
          <AlertTitle>{t("agents.create.preview.loadError")}</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            <p>{errorText(agentQuery.error)}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void agentQuery.refetch()}
            >
              {t("agents.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          {agent.modelMode === "unconfigured" ? (
            <Alert variant="destructive">
              <Icons.Info />
              <AlertTitle>
                {t("agents.create.preview.notConfiguredTitle")}
              </AlertTitle>
              <AlertDescription>
                {t("agents.create.preview.notConfiguredBody")}
              </AlertDescription>
            </Alert>
          ) : (
            agent.modelConfigured === false && (
              <Alert>
                <Icons.Info />
                <AlertTitle>
                  {t("agents.create.preview.offlineTitle")}
                </AlertTitle>
                <AlertDescription>
                  {t("agents.create.preview.offlineBody")}
                </AlertDescription>
              </Alert>
            )
          )}
          <PlaygroundView
            key={`${orgId}:${agent.agent.id}`}
            agentId={agent.agent.id}
            suggestions={agent.agent.suggestedPrompts ?? []}
            className="h-[34rem] max-h-[75svh]"
          />
        </>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <Button variant="outline" onClick={onBack}>
          <Icons.ArrowLeft className="rtl:-scale-x-100" />
          {t("agents.create.back")}
        </Button>
        <Button onClick={onNext} disabled={!agent}>
          {t("agents.create.preview.next")}
          <Icons.ArrowRight className="rtl:-scale-x-100" />
        </Button>
      </div>
    </section>
  );
}

function WebsiteStatus({
  site,
  crawl,
  knowledgeHref,
  onRetry,
  onCheckAgain,
  checkFailed,
}: {
  site: string;
  crawl: CrawlState;
  knowledgeHref: string;
  onRetry: () => void;
  onCheckAgain: () => void;
  /** The source list could not be loaded while rebuilding the status. */
  checkFailed: boolean;
}) {
  const { t } = useTranslation("dashboard");
  // Bidi-isolate the Latin hostname so Arabic sentences around it (and the
  // page count after it) keep their order.
  const host = `⁨${new URL(site).hostname}⁩`;

  // After a refresh the original request may still be running on the
  // server (the source only appears once it finishes), so a second read is
  // offered only after it has had time to finish, to avoid duplicates.
  const unknownKey = crawl.status === "unknown" ? crawl.key : null;
  const [readAgainKey, setReadAgainKey] = useState<string | null>(null);
  useEffect(() => {
    if (!unknownKey) return;
    const timer = window.setTimeout(
      () => setReadAgainKey(unknownKey),
      CRAWL_READ_AGAIN_AFTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [unknownKey]);
  const canReadAgain = unknownKey !== null && readAgainKey === unknownKey;

  let icon: React.ReactNode;
  let title: string;
  let body: string | null = null;
  let actions: React.ReactNode = null;

  if (crawl.status === "done") {
    icon = <Icons.CircleCheck className="text-success size-4" />;
    title = t("agents.create.website.doneTitle", {
      pages: crawl.pagesCount,
      host,
    });
    body = t("agents.create.website.doneBody");
  } else if (crawl.status === "failed") {
    icon = <Icons.TriangleAlert className="text-destructive size-4" />;
    title = t("agents.create.website.failedTitle", { host });
    body = crawl.reason || t("agents.create.errors.server");
    actions = (
      <Button size="sm" variant="outline" onClick={onRetry}>
        {t("agents.create.website.retry")}
      </Button>
    );
  } else if (crawl.status === "idle" && checkFailed) {
    icon = <Icons.TriangleAlert className="text-destructive size-4" />;
    title = t("agents.create.website.checkFailedTitle", { host });
    body = t("agents.create.errors.network");
    actions = (
      <Button size="sm" variant="outline" onClick={onCheckAgain}>
        {t("agents.create.website.checkAgain")}
      </Button>
    );
  } else if (crawl.status === "unknown") {
    icon = <Icons.Info className="text-muted-foreground size-4" />;
    title = t("agents.create.website.unknownTitle", { host });
    body = t("agents.create.website.unknownBody");
    actions = (
      <>
        <Button size="sm" variant="outline" onClick={onCheckAgain}>
          {t("agents.create.website.checkAgain")}
        </Button>
        {canReadAgain && (
          <Button size="sm" variant="ghost" onClick={onRetry}>
            {t("agents.create.website.readAgain")}
          </Button>
        )}
      </>
    );
  } else {
    // idle (status being restored after a refresh), queued or reading
    icon = <Spinner aria-hidden className="text-primary size-4" />;
    title =
      crawl.status === "reading"
        ? t("agents.create.website.readingTitle", { host })
        : crawl.status === "queued"
          ? t("agents.create.website.queuedTitle", { host })
          : t("agents.create.website.checkingTitle", { host });
    body =
      crawl.status === "reading" && crawl.slow
        ? t("agents.create.website.slowBody")
        : t("agents.create.website.readingBody");
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-card flex min-h-24 flex-col gap-2 rounded-lg border px-4 py-3 text-sm sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium break-words">{title}</p>
          {body && <p className="text-muted-foreground">{body}</p>}
          <TurboLink
            href={knowledgeHref}
            className="text-primary w-fit underline-offset-4 hover:underline"
          >
            {t("agents.create.website.manageSources")}
          </TurboLink>
        </div>
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Step 4: go live                                                            */
/* -------------------------------------------------------------------------- */

function LiveStep({
  headingRef,
  orgId,
  site,
  agentQuery,
  deployHref,
  channelsHref,
  overviewHref,
  onPublished,
  onBack,
}: {
  headingRef: StepHeadingProps["headingRef"];
  orgId: string;
  /** The website read on the knowledge step, if any. */
  site: string | null;
  agentQuery: AgentQuery;
  deployHref: string;
  channelsHref: string;
  overviewHref: string;
  onPublished: () => Promise<void>;
  onBack: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agent = agentQuery.data;
  const published = !!agent?.agent.currentReleaseId;
  const permission = usePermission({ agent: ["publish"] });

  const publish = async () => {
    if (!agent?.latestVersion || !permission.allowed || pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agent.agent.id}/releases`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedVersionId: agent.latestVersion.id,
            expectedReleaseId: agent.agent.currentReleaseId,
          }),
        },
      );
      if (!res.ok) throw await toApiError(res);
      await onPublished();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409)
        void agentQuery.refetch();
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <section
      aria-labelledby="create-step-heading"
      className="flex flex-col gap-4"
    >
      <StepHeading
        headingRef={headingRef}
        title={t("agents.create.live.title")}
        description={t("agents.create.live.description")}
      />

      {agentQuery.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : !agent ? (
        <Alert variant="destructive">
          <Icons.TriangleAlert />
          <AlertTitle>{t("agents.create.preview.loadError")}</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            <p>{errorText(agentQuery.error)}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void agentQuery.refetch()}
            >
              {t("agents.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-col gap-4 pt-6">
              <div role="status" aria-live="polite" className="min-h-6">
                {published ? (
                  <p className="text-success flex items-center gap-2 text-sm font-medium">
                    <Icons.CircleCheck className="size-4" />
                    {t("agents.create.live.published", {
                      name: agent.agent.name,
                    })}
                  </p>
                ) : (
                  <p className="text-muted-foreground text-sm">
                    {t("agents.create.live.draft", { name: agent.agent.name })}
                  </p>
                )}
              </div>

              {error && (
                <Alert variant="destructive">
                  <Icons.TriangleAlert />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              {agent.latestVersion && (
                <details>
                  <summary className="cursor-pointer py-2 text-sm">
                    {t("agents.review.version", {
                      number: agent.latestVersion.versionNumber,
                    })}{" "}
                    · {t("agents.review.instructions")}
                  </summary>
                  <p
                    dir="auto"
                    className="text-sm wrap-anywhere whitespace-pre-wrap"
                  >
                    {agent.latestVersion.systemPrompt}
                  </p>
                </details>
              )}
              {permission.isLoading ? (
                <Skeleton className="h-10 w-40" />
              ) : !permission.allowed ? (
                <p className="text-muted-foreground text-sm">
                  {t("agents.review.owner")}
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant={published ? "outline" : "default"}
                    disabled={
                      pending ||
                      !agent.latestVersion ||
                      agentQuery.isFetching ||
                      agentQuery.isError
                    }
                    onClick={() => void publish()}
                  >
                    {pending && <Spinner aria-hidden />}
                    {pending
                      ? t("agents.publishing")
                      : published
                        ? t("agents.create.live.publishAgain")
                        : t("agents.create.live.publish")}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          {published && (
            <EmbedCard
              orgId={orgId}
              agentId={agent.agent.id}
              domain={siteDomain(site)}
              deployHref={deployHref}
              channelsHref={channelsHref}
            />
          )}
        </>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <Button variant="outline" onClick={onBack}>
          <Icons.ArrowLeft className="rtl:-scale-x-100" />
          {t("agents.create.back")}
        </Button>
        <Button
          variant="ghost"
          nativeButton={false}
          render={<TurboLink href={overviewHref} />}
        >
          {t("agents.create.live.openOverview")}
        </Button>
      </div>
    </section>
  );
}

/** The embed code right where the owner publishes, plus what it still needs. */
export function EmbedCard({
  orgId,
  agentId,
  domain,
  deployHref,
  channelsHref,
}: {
  orgId: string;
  agentId: string;
  /** The added website's host, offered as a one-click allowed domain. */
  domain: string | null;
  deployHref: string;
  channelsHref: string;
}) {
  const { t } = useTranslation("dashboard");
  // Known only in the browser; the server render shows a placeholder.
  const origin = useSyncExternalStore(
    subscribeNothing,
    readOrigin,
    serverOrigin,
  );
  const snippet = origin ? buildEmbedSnippet(origin, agentId) : "";

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 pt-6">
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold">
            {t("agents.create.live.snippetTitle")}
          </h3>
          <p className="text-muted-foreground text-sm">
            {t("agents.create.live.snippetBody")}
          </p>
        </div>
        {snippet ? (
          <CodeBlock
            code={snippet}
            label={t("agents.deploy.snippetCodeLabel")}
          />
        ) : (
          <Skeleton className="h-24 w-full" />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton text={snippet} label={t("agents.deploy.copySnippet")} />
        </div>

        {domain ? (
          <AllowSiteDomain
            orgId={orgId}
            agentId={agentId}
            domain={domain}
            deployHref={deployHref}
          />
        ) : (
          <AllowDomainsReminder
            orgId={orgId}
            agentId={agentId}
            deployHref={deployHref}
          />
        )}

        <WhatsAppHint channelsHref={channelsHref} />
      </CardContent>
    </Card>
  );
}

/** Without a website to offer: asks for an address until one is allowed. */
function AllowDomainsReminder({
  orgId,
  agentId,
  deployHref,
}: {
  orgId: string;
  agentId: string;
  deployHref: string;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    queryKey: agentDomainsKey(orgId, agentId),
    enabled: !!orgId && !!agentId,
    queryFn: () => fetchAgentDomains(orgId, agentId),
  });
  if (query.data?.domains.length) return null;

  return (
    <Alert>
      <Icons.Info />
      <AlertTitle>{t("agents.create.live.domainsTitle")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p>{t("agents.create.live.domainsBody")}</p>
        <Button
          size="sm"
          variant="outline"
          nativeButton={false}
          render={<TurboLink href={deployHref} />}
        >
          {t("agents.create.live.domainsAction")}
          <Icons.ArrowRight className="rtl:-scale-x-100" />
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/**
 * One click adds the website the agent read to its allowed domains (the
 * widget and the hosted chat frame only load there). Same API and checks as
 * the Deploy page; only members who can edit agents see the button.
 */
function AllowSiteDomain({
  orgId,
  agentId,
  domain,
  deployHref,
}: {
  orgId: string;
  agentId: string;
  domain: string;
  deployHref: string;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const permission = usePermission({ agent: ["update"] });
  const [error, setError] = useState<DomainErrorKey | null>(null);
  // Saved by this page: shown as allowed until a newer list says otherwise.
  const [saved, setSaved] = useState<{ domain: string; at: number } | null>(
    null,
  );
  const resultRef = useRef<HTMLDivElement>(null);
  const queryKey = agentDomainsKey(orgId, agentId);
  const canEdit = permission.allowed;

  const query = useQuery({
    queryKey,
    enabled: !!orgId && !!agentId,
    queryFn: () => fetchAgentDomains(orgId, agentId),
  });

  const allow = useMutation({
    mutationFn: async () => {
      try {
        await addAgentDomain(orgId, agentId, domain);
      } catch (e) {
        // Already in the list (another tab, a teammate): that is the goal.
        if (e instanceof DomainRequestError && e.key === "domainExists") return;
        throw e;
      }
    },
    onSuccess: async () => {
      setError(null);
      setSaved({ domain, at: Date.now() });
      await queryClient.invalidateQueries({ queryKey });
      // The pressed button is gone now: keep keyboard focus on the result.
      resultRef.current?.focus();
    },
    onError: (e: Error) => {
      setError(e instanceof DomainRequestError ? e.key : "domainError");
    },
  });

  const allowed = isSiteDomainAllowed({
    domain,
    saved,
    allowed: query.data?.domains.map((entry) => entry.domain),
    allowedAt: query.dataUpdatedAt,
  });

  return (
    <Alert data-testid="allow-site-domain">
      {allowed ? <Icons.CircleCheck /> : <Icons.Info />}
      <AlertTitle>
        {allowed
          ? t("agents.create.live.domainsAllowedTitle")
          : t("agents.create.live.domainsTitle")}
      </AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        {!allowed && <p>{t("agents.create.live.domainsSiteBody")}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <span
            dir="ltr"
            className="bg-muted text-foreground rounded-md border px-2 py-1 font-mono text-xs break-all"
          >
            {domain}
          </span>
          <div
            ref={resultRef}
            tabIndex={-1}
            role="status"
            aria-live="polite"
            className="focus-visible:ring-ring rounded-sm outline-none focus-visible:ring-2"
          >
            {allowed && (
              <span className="text-success flex items-center gap-1 text-sm font-medium">
                <Icons.CircleCheck className="size-4" aria-hidden />
                {t("agents.create.live.domainAllowed")}
              </span>
            )}
          </div>
          {!allowed && canEdit && (
            <Button
              size="sm"
              disabled={allow.isPending || query.isPending}
              onClick={() => allow.mutate()}
            >
              {allow.isPending && <Spinner aria-hidden />}
              {allow.isPending
                ? t("agents.create.live.allowingDomain")
                : t("agents.create.live.domainsAction")}
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {t(`agents.deploy.${error}`)}
          </p>
        )}
        {!allowed && !canEdit && !permission.isLoading && (
          <p className="text-sm">{t("agents.deploy.domainsReadOnly")}</p>
        )}
        <p className="text-xs">{t("agents.create.live.domainsExactHint")}</p>
        <Button
          size="sm"
          variant="outline"
          nativeButton={false}
          render={<TurboLink href={deployHref} />}
        >
          {t("agents.create.live.domainsManage")}
          <Icons.ArrowRight className="rtl:-scale-x-100" />
        </Button>
      </AlertDescription>
    </Alert>
  );
}
