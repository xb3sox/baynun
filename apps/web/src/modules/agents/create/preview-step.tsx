"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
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
import { starterQuestions } from "../lib/flow-agent";
import { summarizeKnowledge } from "../lib/knowledge";
import { BackButton } from "./back-button";
import { HostText } from "./host-text";
import { LoadProblem } from "./load-problem";
import { StepActions } from "./step-actions";
import { StepHeading } from "./step-heading";
import { FACT_LINK, useStatusFacts } from "./use-status-facts";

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
  // What is ready says more than a website that failed: a text just written
  // must not look lost.
  const first =
    (facts[0]?.state === "failed" &&
      facts.find((fact) => fact.id === "sources" && fact.state !== "failed")) ||
    facts[0];
  const hasAnswers = summarizeKnowledge(known.sources.data ?? []).ready > 0;
  const hasFinishedHere = useFinishedHere(known.isReading);

  const details = agent && (
    <Details
      facts={facts}
      onAdd={actions.onAdd}
      settings={
        <AgentSettingsSheet
          key={`${orgId}:${agent.agent.id}`}
          orgId={orgId}
          agent={agent}
          language={agent.language ?? language}
          onLanguageSaved={onLanguageSaved}
          trigger={
            <Button variant="link" className={FACT_LINK}>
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
      // Phones: words, chat, buttons, and the chat takes the height that is
      // left. From `lg` the chat stands beside the other two.
      className="mx-auto grid w-full max-w-280 flex-1 gap-4 pt-6 pb-6 max-lg:max-w-180 max-lg:grid-rows-[auto_minmax(24rem,1fr)_auto] md:pt-[max(3rem,8svh)] lg:grid-cols-[22.5rem_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)] lg:gap-x-12 lg:gap-y-6"
    >
      {/* The rows are rebuilt as things change: one line speaks for them. */}
      <p role="status" className="sr-only">
        {first?.title}
      </p>
      <div className="flex min-w-0 flex-col gap-4 lg:gap-6">
        <StepHeading
          ref={headingRef}
          title={t("agents.create.preview.title")}
          description={
            <>
              {t("agents.create.preview.description")}
              {agent && isOffline(agent) && (
                <span className="mt-1.5 block">
                  {t("agents.create.preview.offline")}
                </span>
              )}
            </>
          }
        />
        <div className="max-lg:hidden">{details}</div>
        {agent && (
          <PhoneStatus fact={first} onOpen={() => setIsDetailsOpen(true)} />
        )}
      </div>
      <div className="relative min-h-96 min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {/* A long talk scrolls in its own box: it never makes the page grow. */}
        <div className="absolute inset-0 flex flex-col gap-3">
          {agentQuery.isPending ? (
            <ChatSkeleton className="min-h-0 flex-1 rounded-xl border" />
          ) : !agent ? (
            <LoadProblem
              error={agentQuery.error}
              onRetry={() => agentQuery.refetch()}
            />
          ) : (
            <>
              {agent.modelMode === "unconfigured" && <NotConnected />}
              <PlaygroundView
                key={`${orgId}:${agent.agent.id}`}
                agentId={agent.agent.id}
                variant="setup"
                suggestions={starterQuestions(
                  agent.agent.suggestedPrompts,
                  agent.language ?? language,
                )}
                chatNote={hasFinishedHere ? t("setup.try.askAgain") : undefined}
                className="min-h-0 flex-1"
              />
            </>
          )}
        </div>
      </div>
      <StepActions className="lg:self-start">
        <Button
          // Never locked: an agent with nothing to say is their decision.
          variant={hasAnswers ? "default" : "outline"}
          disabled={!agent}
          onClick={onNext}
        >
          {t("agents.create.preview.next")}
          <Icons.ArrowRight aria-hidden className="size-4 rtl:-scale-x-100" />
        </Button>
        <BackButton onClick={onBack} />
      </StepActions>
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
  onAdd,
  settings,
}: {
  readonly facts: readonly StatusFact[];
  readonly onAdd: () => void;
  readonly settings: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const last = facts.at(-1);
  const add = !facts.some((fact) => fact.offersText) && (
    <Button variant="link" className={FACT_LINK} onClick={onAdd}>
      {t("setup.try.add")}
    </Button>
  );
  return (
    <div className="border-y">
      <StatusRow state="done" actions={settings}>
        {t("agents.create.start.createdTitle")}
      </StatusRow>
      {facts.map((fact) => (
        <StatusRow
          key={fact.id}
          state={fact.state}
          description={fact.description}
          actions={
            fact === last ? (
              <>
                {fact.actions}
                {add}
              </>
            ) : (
              fact.actions
            )
          }
        >
          <HostText>{fact.title}</HostText>
        </StatusRow>
      ))}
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
        <HostText>
          {fact?.title ?? t("agents.create.start.createdTitle")}
        </HostText>
      </StatusRow>
      <Button variant="ghost" className="-me-3.5" onClick={onOpen}>
        {t("setup.try.details")}
        <Icons.ChevronDown aria-hidden />
      </Button>
    </div>
  );
}

function NotConnected() {
  const { t } = useTranslation("dashboard");
  return (
    <Alert variant="destructive">
      <Icons.Info />
      <AlertTitle className="line-clamp-none">
        {t("agents.create.preview.notConfiguredTitle")}
      </AlertTitle>
      <AlertDescription>
        {t("agents.create.preview.notConfiguredBody")}
      </AlertDescription>
    </Alert>
  );
}

/** Replies are passages of their own text, not written by a model. */
const isOffline = (agent: FlowAgent) =>
  agent.modelMode !== "unconfigured" && agent.modelConfigured === false;

/** A reading that ends while the person is here is worth asking again. */
function useFinishedHere(isReading: boolean): boolean {
  const [last, setLast] = useState({ isReading, hasFinished: false });
  if (last.isReading !== isReading) {
    setLast({ isReading, hasFinished: !isReading });
  }
  return last.hasFinished;
}
