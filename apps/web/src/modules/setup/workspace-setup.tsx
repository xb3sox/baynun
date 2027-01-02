"use client";

import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";

import { addTextSourceKey } from "../agents/components/knowledge-text-tab";
import { CreatedNotice } from "../agents/create/created-notice";
import { KnowledgeStep } from "../agents/create/knowledge-step";
import { LiveStep } from "../agents/create/live-step";
import { PreviewStep } from "../agents/create/preview-step";
import { useFlowAgent } from "../agents/create/use-flow-agent";
import { useSiteReading } from "../agents/create/use-site-reading";
import { useKnowledgeUploads } from "../agents/hooks/use-knowledge-uploads";
import { ApiError } from "../agents/lib/api-error";
import { buildFlowSearch, parseFlowParams } from "../agents/lib/create-flow";
import { summarizeKnowledge } from "../agents/lib/knowledge";
import { clearDraft, readDraft } from "./draft";
import { FirstRun } from "./first-run";
import { SetupFrame } from "./setup-frame";
import { SetupStage } from "./setup-stage";

import type { KnowledgeTab } from "../agents/create/knowledge-step";
import type { FlowParams } from "../agents/lib/create-flow";
import type { Workspace } from "./create-workspace";
import type { SetupUser } from "./setup-menu";

interface WorkspaceSetupProps {
  readonly user: SetupUser;
  readonly workspace: Workspace;
  readonly isOwner: boolean;
}

/** The step and the agent are in the address: it reloads and goes back. */
export function WorkspaceSetup({
  user,
  workspace,
  isOwner,
}: WorkspaceSetupProps) {
  const { i18n } = useTranslation("dashboard");
  const params = parseFlowParams(
    useSearchParams(),
    i18n.language === "ar" ? "ar" : "en",
  );
  if (!params.agentId) {
    const { settings } = pathsConfig.dashboard.organization(workspace.slug);
    return (
      <FirstRun
        user={user}
        workspace={workspace}
        hasAcceptedAgreement
        plansHref={isOwner ? settings.billing : undefined}
      />
    );
  }
  return (
    <AgentSetup
      key={params.agentId}
      user={user}
      workspace={workspace}
      params={params}
      agentId={params.agentId}
    />
  );
}

function AgentSetup({
  user,
  workspace,
  params,
  agentId,
}: Omit<WorkspaceSetupProps, "isOwner"> & {
  readonly params: FlowParams;
  readonly agentId: string;
}) {
  const { t } = useTranslation("dashboard");
  const { step, site } = params;
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const headingRef = useStepFocus(step);
  const [tab, setTab] = useState<KnowledgeTab>("text");
  const agentQuery = useFlowAgent(workspace.id, agentId);
  const known = useSiteReading(workspace.id, agentId, site);
  const isAddingText =
    useIsMutating({ mutationKey: addTextSourceKey(workspace.id, agentId) }) > 0;
  // Kept here, so that going to another step does not stop a file.
  const uploads = useKnowledgeUploads(workspace.id, agentId);
  const isSendingFile = uploads.items.some(
    ({ stage }) => stage === "queued" || stage === "uploading",
  );

  // The answers did their work once there is an agent. Whoever just gave them
  // was on another screen a moment ago; a reload has none.
  useEffect(() => {
    if (readDraft(user.id).site !== undefined) headingRef.current?.focus();
    clearDraft(user.id);
  }, [user.id, headingRef]);

  // Every step is here already: no wait for the server in between.
  const goTo = (
    next: Partial<FlowParams>,
    mode: "pushState" | "replaceState" = "pushState",
  ) =>
    window.history[mode](
      null,
      "",
      `${pathname}${buildFlowSearch({ ...params, ...next })}`,
    );
  const restart = () => router.push(pathname);
  const add = (next: KnowledgeTab) => {
    setTab(next);
    goTo({ step: "knowledge" });
  };

  const paths = pathsConfig.dashboard.organization(workspace.slug);
  const language = agentQuery.data?.language ?? params.language;
  const { data: sources } = known.sources;
  const { ready, processing } = summarizeKnowledge(sources ?? []);
  const isMissing =
    agentQuery.error instanceof ApiError && agentQuery.error.status === 404;

  const content = isMissing ? (
    <AgentMissing onRestart={restart} />
  ) : step === "start" ? (
    <CreatedNotice
      headingRef={headingRef}
      name={agentQuery.data?.agent.name}
      onContinue={() => goTo({ step: site ? "preview" : "knowledge" })}
      onRestart={restart}
    />
  ) : step === "knowledge" ? (
    <KnowledgeStep
      headingRef={headingRef}
      orgId={workspace.id}
      agentId={agentId}
      site={site}
      known={known}
      uploads={uploads}
      tab={tab}
      onTab={setTab}
      isBusy={isAddingText}
      onRead={(url) => {
        known.read(url);
        goTo({ step: "preview", site: url });
      }}
      onNext={() => goTo({ step: "preview" })}
    />
  ) : step === "preview" ? (
    <PreviewStep
      headingRef={headingRef}
      orgId={workspace.id}
      language={language}
      site={site}
      agentQuery={agentQuery}
      known={known}
      actions={{
        knowledgeHref: paths.agents.knowledge(agentId),
        onRead: known.read,
        onAdd: () => add("text"),
        onChangeAddress: () => add("website"),
      }}
      onLanguageSaved={(saved) => goTo({ language: saved }, "replaceState")}
      onBack={() => goTo({ step: "knowledge" })}
      onNext={() => goTo({ step: "live" })}
    />
  ) : (
    <LiveStep
      headingRef={headingRef}
      orgId={workspace.id}
      workspaceSlug={workspace.slug}
      businessName={workspace.name}
      site={site}
      agentQuery={agentQuery}
      hasNothingToAnswer={
        !!sources && !known.isReading && ready + processing === 0
      }
      homeHref={paths.index}
      deployHref={paths.agents.deploy(agentId)}
      channelsHref={paths.agents.channels(agentId)}
      onAddKnowledge={() => add("text")}
      onPublished={async () => {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: ["agent", workspace.id, agentId],
          }),
          queryClient.invalidateQueries({ queryKey: ["agents", workspace.id] }),
        ]);
      }}
      onBack={() => goTo({ step: "preview" })}
    />
  );

  return (
    <SetupFrame
      user={user}
      steps={{
        current: step,
        hasAgent: !isMissing,
        isBusy: isAddingText,
        onGoTo: (next) => goTo({ step: next }),
      }}
      // Once it is live there is nothing left for later, and a file on its way
      // would be lost.
      laterHref={
        isSendingFile ||
        (step === "live" && agentQuery.data?.agent.currentReleaseId)
          ? undefined
          : paths.index
      }
    >
      {step === "preview" && !isMissing ? (
        content
      ) : (
        <SetupStage
          preview={{
            address: site,
            businessName: workspace.name,
            agentName:
              agentQuery.data?.agent.name ??
              t("agents.create.start.namePlaceholder"),
            language,
            questions: agentQuery.data?.agent.suggestedPrompts ?? [],
          }}
        >
          {content}
        </SetupStage>
      )}
    </SetupFrame>
  );
}

function AgentMissing({ onRestart }: { readonly onRestart: () => void }) {
  const { t } = useTranslation("dashboard");
  return (
    <Alert variant="destructive">
      <Icons.TriangleAlert />
      <AlertTitle>{t("agents.create.missing.title")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p>{t("agents.create.missing.body")}</p>
        <Button variant="outline" size="sm" onClick={onRestart}>
          {t("agents.create.missing.restart")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** A new step moves the focus to its heading; the first one does not. */
function useStepFocus(step: string) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previous = useRef(step);
  useEffect(() => {
    if (previous.current === step) return;
    previous.current = step;
    headingRef.current?.focus();
  }, [step]);
  return headingRef;
}
