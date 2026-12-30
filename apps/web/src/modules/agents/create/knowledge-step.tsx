"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import { TurboLink } from "~/modules/common/turbo-link";

import { KnowledgeTextTab } from "../components/knowledge-text-tab";
import { SeasonPackTab } from "../components/season-pack-tab";
import { summarizeKnowledge } from "../lib/knowledge";
import { siteHost } from "./site-host";
import { StepHeading } from "./step-heading";
import { WebsiteForm } from "./website-form";

import type { AgentLanguage } from "../lib/create-flow";
import type { useSiteReading } from "./use-site-reading";

export type KnowledgeTab = "text" | "website";

interface KnowledgeStepProps {
  readonly headingRef: React.Ref<HTMLHeadingElement>;
  readonly orgId: string;
  readonly agentId: string;
  /** The agent's language (the season pack is added in it). */
  readonly language: AgentLanguage;
  readonly site: string | null;
  readonly known: ReturnType<typeof useSiteReading>;
  readonly tab: KnowledgeTab;
  /** A text is still being added: leaving now would lose it. */
  readonly isBusy: boolean;
  readonly knowledgeHref: string;
  readonly onRead: (url: string) => void;
  readonly onNext: () => void;
}

/** A few facts by hand, for a business without a readable website. */
export function KnowledgeStep({
  headingRef,
  orgId,
  agentId,
  language,
  site,
  known,
  tab,
  isBusy,
  knowledgeHref,
  onRead,
  onNext,
}: KnowledgeStepProps) {
  const { t, i18n } = useTranslation("dashboard");
  const { ready, processing } = summarizeKnowledge(known.sources.data ?? []);
  const hasKnowledge = ready + processing > 0;

  return (
    <section
      aria-labelledby="create-step-heading"
      className="flex flex-col gap-6"
    >
      <StepHeading
        ref={headingRef}
        title={t("agents.create.knowledge.title")}
        description={t("agents.create.knowledge.description")}
      />

      <Tabs defaultValue={tab} className="gap-5">
        <TabsList aria-label={t("agents.create.knowledge.tabsLabel")}>
          <TabsTrigger value="text">
            {t("agents.create.knowledge.textTab")}
          </TabsTrigger>
          <TabsTrigger value="website">
            {t("agents.create.knowledge.websiteTab")}
          </TabsTrigger>
          <TabsTrigger value="pack">
            {t("agents.create.knowledge.packTab")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="text" keepMounted>
          <KnowledgeTextTab
            orgId={orgId}
            agentId={agentId}
            firstRun={{
              name: t("setup.basics.name"),
              placeholder: t("setup.basics.placeholder"),
              submit: t("setup.basics.save"),
            }}
            onAdded={onNext}
          />
        </TabsContent>
        <TabsContent value="website" keepMounted>
          <WebsiteForm
            initial={site ? siteHost(site) + pathOf(site) : ""}
            isReading={known.isReading}
            onSubmit={onRead}
          />
        </TabsContent>
        <TabsContent value="pack" keepMounted>
          <SeasonPackTab
            orgId={orgId}
            agentId={agentId}
            language={language}
            uiLanguage={i18n.language === "ar" ? "ar" : "en"}
            sources={known.sources.data}
          />
        </TabsContent>
      </Tabs>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
        <TurboLink
          href={knowledgeHref}
          className={cn(buttonVariants({ variant: "link" }), "px-0")}
        >
          {t("setup.basics.files")}
        </TurboLink>
        <Button
          variant={hasKnowledge ? "outline" : "ghost"}
          disabled={isBusy}
          onClick={onNext}
        >
          {hasKnowledge
            ? t("agents.create.knowledge.next")
            : t("agents.create.knowledge.skip")}
        </Button>
      </div>
    </section>
  );
}

/** The rest of the address, as nobody types the bare slash. */
function pathOf(site: string): string {
  const { pathname, search } = new URL(site);
  return pathname === "/" ? search : pathname + search;
}
