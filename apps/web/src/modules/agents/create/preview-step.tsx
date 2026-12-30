"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { StatusRow } from "@workspace/ui-web/status-row";

import { ChatSkeleton } from "../components/agent-page-skeleton";
import { AgentSettingsSheet } from "../components/agent-settings-sheet";
import { PlaygroundView } from "../components/playground-view";
import { summarizeKnowledge } from "../lib/knowledge";
import { BackButton } from "./back-button";
import { LoadProblem } from "./load-problem";
import { StepHeading } from "./step-heading";
import { useStatusFacts } from "./use-status-facts";

import type { AgentLanguage } from "../lib/create-flow";
import type { FlowAgent } from "../lib/flow-agent";
import type { FlowAgentQuery } from "./use-flow-agent";
import type { useSiteReading } from "./use-site-reading";
import type { StatusActions, StatusFact } from "./use-status-facts";

interface PreviewStepProps {
  readonly headingRef: React.Ref<HTMLHeadingElement>;
  readonly orgId: string;
  readonly language: AgentLanguage;
  readonly site: string | null;
  readonly agentQuery: FlowAgentQuery;
  readonly known: ReturnType<typeof useSiteReading>;
  readonly actions: StatusActions;
  readonly onLanguageSaved: (language: AgentLanguage) => void;
  readonly onBack: () => void;
  readonly onNext: () => void;
}

/** The first answer from their own business, while the rest still loads. */
export function PreviewStep({
  headingRef,
  orgId,
  language,
  site,
  agentQuery,
  known,
  actions,
  onLanguageSaved,
  onBack,
  onNext,
}: PreviewStepProps) {
  const { t } = useTranslation("dashboard");
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const facts = useStatusFacts(site, known, actions);
  const agent = agentQuery.data;
  const [first] = facts;
  const hasAnswers = summarizeKnowledge(known.sources.data ?? []).ready > 0;
  const hasFinishedHere = useFinishedHere(known.isReading);

  const details = agent && (
    <Details
      facts={facts}
      hasAdd={first?.id !== "nothing"}
      onAdd={actions.onAdd}
      settings={
        <AgentSettingsSheet
          key={`${orgId}:${agent.agent.id}`}
          orgId={orgId}
          agent={agent}
          language={agent.language ?? language}
          onLanguageSaved={onLanguageSaved}
          trigger={
            <Button variant="outline">
              <Icons.Settings2 aria-hidden />
              {t("setup.try.edit")}
            </Button>
          }
        />
      }
    />
  );

  return (
    <section
      aria-labelledby="create-step-heading"
      className="mx-auto flex w-full max-w-280 flex-1 flex-col gap-4 max-lg:max-w-180"
    >
      {/* The rows are rebuilt as things change: one line speaks for them. */}
      <p role="status" className="sr-only">
        {first?.title}
      </p>
      <div className="grid min-h-0 flex-1 gap-x-6 gap-y-2 max-lg:grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[22.5rem_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5 lg:pt-4">
          <StepHeading
            ref={headingRef}
            title={t("agents.create.preview.title")}
            description={t("agents.create.preview.description")}
            className="max-lg:sr-only"
          />
          <div className="max-lg:hidden">{details}</div>
          {agent && (
            <PhoneStatus fact={first} onOpen={() => setIsDetailsOpen(true)} />
          )}
        </div>
        <div
          className={cn(
            "flex h-[calc(100dvh-13.5rem)] min-h-96 min-w-0 flex-col gap-3 md:h-[calc(100dvh-14rem)] lg:h-[calc(100dvh-8.5rem)]",
            // The line above has an action under it: Go live stays in view.
            first?.next && "max-lg:h-[calc(100dvh-16.25rem)]",
          )}
        >
          {agentQuery.isPending ? (
            <ChatSkeleton className="min-h-0 flex-1 rounded-xl border" />
          ) : !agent ? (
            <LoadProblem
              error={agentQuery.error}
              onRetry={() => void agentQuery.refetch()}
            />
          ) : (
            <>
              <ModelNotice agent={agent} />
              <PlaygroundView
                key={`${orgId}:${agent.agent.id}`}
                agentId={agent.agent.id}
                variant="setup"
                suggestions={agent.agent.suggestedPrompts ?? []}
                emptyNote={known.isReading ? t("setup.try.early") : undefined}
                chatNote={
                  known.isReading
                    ? t("setup.try.early")
                    : hasFinishedHere
                      ? t("setup.try.askAgain")
                      : undefined
                }
                className="min-h-0 flex-1"
              />
            </>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 pb-4">
        <BackButton onClick={onBack} />
        <Button
          // Never locked: an agent with nothing to say is their decision.
          variant={hasAnswers ? "default" : "outline"}
          disabled={!agent}
          onClick={onNext}
        >
          {t("agents.create.preview.next")}
          <Icons.ArrowRight aria-hidden className="rtl:-scale-x-100" />
        </Button>
      </div>
      <Sheet open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
        <SheetContent side="bottom" className="gap-0 rounded-t-xl pb-6">
          <SheetHeader>
            <SheetTitle>{t("setup.try.details")}</SheetTitle>
          </SheetHeader>
          <div className="px-4">{details}</div>
        </SheetContent>
      </Sheet>
    </section>
  );
}

function Details({
  facts,
  hasAdd,
  onAdd,
  settings,
}: {
  readonly facts: readonly StatusFact[];
  readonly hasAdd: boolean;
  readonly onAdd: () => void;
  readonly settings: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex flex-col gap-4">
      <div className="border-y">
        <StatusRow state="done">
          {t("agents.create.start.createdTitle")}
        </StatusRow>
        {facts.map((fact) => (
          <StatusRow
            key={fact.id}
            state={fact.state}
            description={fact.description}
            actions={fact.actions}
          >
            {fact.title}
          </StatusRow>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {hasAdd && (
          <Button variant="outline" onClick={onAdd}>
            <Icons.Plus aria-hidden />
            {t("setup.try.add")}
          </Button>
        )}
        {settings}
      </div>
    </div>
  );
}

function PhoneStatus({
  fact,
  onOpen,
}: {
  readonly fact: StatusFact | undefined;
  readonly onOpen: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex items-center gap-3 lg:hidden">
      <StatusRow
        state={fact?.state ?? "done"}
        className="min-w-0 flex-1 py-0 not-last:border-b-0 [&_.wrap-anywhere]:line-clamp-2"
        actions={fact?.next}
      >
        {fact?.title ?? t("agents.create.start.createdTitle")}
      </StatusRow>
      <Button variant="ghost" onClick={onOpen}>
        {t("setup.try.details")}
        <Icons.ChevronDown aria-hidden />
      </Button>
    </div>
  );
}

function ModelNotice({ agent }: { readonly agent: FlowAgent }) {
  const { t } = useTranslation("dashboard");
  if (agent.modelMode === "unconfigured") {
    return (
      <Alert variant="destructive">
        <Icons.Info />
        <AlertTitle>{t("agents.create.preview.notConfiguredTitle")}</AlertTitle>
        <AlertDescription>
          {t("agents.create.preview.notConfiguredBody")}
        </AlertDescription>
      </Alert>
    );
  }
  if (agent.modelConfigured !== false) return null;
  return (
    <Alert>
      <Icons.Info />
      <AlertTitle>{t("agents.create.preview.offlineTitle")}</AlertTitle>
      <AlertDescription>
        {t("agents.create.preview.offlineBody")}
      </AlertDescription>
    </Alert>
  );
}

/** A reading that ends while the person is here is worth asking again. */
function useFinishedHere(isReading: boolean): boolean {
  const [last, setLast] = useState({ isReading, hasFinished: false });
  if (last.isReading !== isReading) {
    setLast({ isReading, hasFinished: !isReading });
  }
  return last.hasFinished;
}
